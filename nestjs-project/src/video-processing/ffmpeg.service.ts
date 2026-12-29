import { execFile } from 'node:child_process';
import { Injectable } from '@nestjs/common';
import {
  isIsoMediaFormat,
  isMatroskaFormat,
  isoMediaContainer,
  parseEbmlDocType,
} from './media-format.util';
import {
  EBML_HEADER_READ_BYTES,
  FFMPEG_TIMEOUT_MS,
  MAX_FFMPEG_OUTPUT_BYTES,
  THUMBNAIL_MAX_WIDTH,
  THUMBNAIL_POSITION,
} from './video-processing.constants';
import {
  InvalidMediaError,
  TransientProcessingError,
  UnsupportedFormatError,
} from './video-processing.errors';
import type { MediaMetadata } from './video-processing.types';

/**
 * Uploaded files are not trusted. Playlist formats can make FFmpeg open other
 * addresses, so only the two needed demuxers and HTTP are allowed.
 */
const INPUT_RESTRICTIONS = [
  '-protocol_whitelist',
  'http,https,tcp,tls',
  '-format_whitelist',
  'mov,matroska',
];

const PROBE_ENTRIES = [
  'format=format_name,duration,bit_rate',
  'format_tags=major_brand',
  'stream=codec_type,codec_name,width,height,sample_aspect_ratio',
  'stream_disposition=attached_pic',
  'stream_side_data=rotation',
].join(':');

/** Makes pixels square, then limits the width without ever upscaling. */
const THUMBNAIL_FILTER = [
  'scale=iw*sar:ih',
  'setsar=1',
  `scale='min(${THUMBNAIL_MAX_WIDTH},iw)':-1`,
].join(',');

const FORMAT_REFUSED = /Format not on whitelist/;
const INVALID_DATA = /Invalid data found when processing input/;
/** A dropped connection also makes FFmpeg report invalid data. */
const NETWORK_FAILURE =
  /^\[(https?|tcp|tls) @|Input\/output error|Server returned/m;

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    bit_rate?: string;
    tags?: { major_brand?: string };
  };
}

interface CommandResult {
  failure: Error | null;
  stdout: Buffer;
  stderr: string;
}

@Injectable()
export class FfmpegService {
  async probe(url: string): Promise<MediaMetadata> {
    const args = [
      ...['-v', 'error', ...INPUT_RESTRICTIONS],
      ...['-of', 'json', '-show_entries', PROBE_ENTRIES, url],
    ];
    const result = await this.run('ffprobe', args, FFMPEG_TIMEOUT_MS.PROBE);
    if (result.failure) {
      throw this.classifyFailure('ffprobe', result);
    }

    const { streams = [], format = {} } = JSON.parse(
      result.stdout.toString('utf8'),
    ) as ProbeOutput;
    // Cover art is stored as a video stream
    const video = streams.find(
      (stream) =>
        stream.codec_type === 'video' && !stream.disposition?.attached_pic,
    );
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    const durationSeconds = Number(format.duration);

    if (!video?.width || !video.height) {
      throw new InvalidMediaError('The file has no video stream');
    }
    if (!(durationSeconds > 0)) {
      throw new InvalidMediaError('The file has no duration');
    }

    return {
      container: await this.resolveContainer(url, format),
      durationSeconds,
      ...this.displayedSize(video.width, video.height, video),
      videoCodec: video.codec_name ?? 'unknown',
      audioCodec: audio ? (audio.codec_name ?? 'unknown') : null,
      bitrate: Number(format.bit_rate) || null,
    };
  }

  /**
   * Returns a JPEG. Uses the first frame when the video track ends before the
   * thumbnail position, as in one image with a long audio track.
   */
  async extractThumbnail(
    url: string,
    durationSeconds: number,
  ): Promise<Buffer> {
    const position = (durationSeconds * THUMBNAIL_POSITION).toFixed(3);
    // Before -i, so FFmpeg seeks instead of reading everything up to there
    let result = await this.extractFrame(url, ['-ss', position]);
    if (this.hasNoFrame(result)) {
      result = await this.extractFrame(url);
    }

    // FFmpeg can succeed without having decoded any frame
    if (result.failure || result.stdout.length === 0) {
      throw this.classifyFailure('ffmpeg', result);
    }
    return result.stdout;
  }

  private async extractFrame(
    url: string,
    seekArgs: string[] = [],
  ): Promise<CommandResult> {
    const args = [
      ...['-v', 'error', '-nostdin', ...INPUT_RESTRICTIONS],
      ...[...seekArgs, '-i', url],
      ...['-map', '0:V:0', '-frames:v', '1', '-vf', THUMBNAIL_FILTER],
      ...['-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe', 'pipe:1'],
    ];
    return this.run('ffmpeg', args, FFMPEG_TIMEOUT_MS.THUMBNAIL);
  }

  /** A dropped connection can look the same, but it must be retried instead. */
  private hasNoFrame({ failure, stdout, stderr }: CommandResult): boolean {
    return !failure && stdout.length === 0 && !NETWORK_FAILURE.test(stderr);
  }

  private async run(
    command: string,
    args: string[],
    timeout: number,
  ): Promise<CommandResult> {
    return new Promise((resolve) => {
      execFile(
        command,
        args,
        {
          encoding: 'buffer',
          timeout,
          killSignal: 'SIGKILL',
          maxBuffer: MAX_FFMPEG_OUTPUT_BYTES,
        },
        (failure, stdout, stderr) =>
          resolve({ failure, stdout, stderr: stderr.toString('utf8') }),
      );
    });
  }

  private classifyFailure(
    command: string,
    { failure, stderr }: CommandResult,
  ): Error {
    // `failure.message` is left out: it holds the whole command, URL included
    const message = `${command} failed: ${stderr.trim() || 'no error output'}`;
    const wasKilled = failure !== null && 'killed' in failure && failure.killed;

    if (!wasKilled && !NETWORK_FAILURE.test(stderr)) {
      if (FORMAT_REFUSED.test(stderr)) {
        return new UnsupportedFormatError(message);
      }
      if (INVALID_DATA.test(stderr)) {
        return new InvalidMediaError(message);
      }
    }
    return new TransientProcessingError(
      wasKilled ? `${command} was stopped before it finished` : message,
    );
  }

  private async resolveContainer(
    url: string,
    format: NonNullable<ProbeOutput['format']>,
  ): Promise<string> {
    const formatName = format.format_name ?? 'unknown';
    if (isIsoMediaFormat(formatName)) {
      return isoMediaContainer(format.tags?.major_brand);
    }
    if (isMatroskaFormat(formatName)) {
      const docType = parseEbmlDocType(await this.readFileStart(url));
      if (docType === null) {
        throw new InvalidMediaError('The file has no EBML header');
      }
      return docType;
    }
    return formatName;
  }

  private async readFileStart(url: string): Promise<Uint8Array> {
    try {
      const response = await fetch(url, {
        headers: { Range: `bytes=0-${EBML_HEADER_READ_BYTES - 1}` },
        signal: AbortSignal.timeout(FFMPEG_TIMEOUT_MS.PROBE),
      });
      // Without 206 the body would be the whole file, up to 10 GiB
      if (response.status !== 206) {
        await response.body?.cancel();
        throw new Error(`storage answered ${response.status}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      throw new TransientProcessingError(
        `Reading the start of the file failed: ${(error as Error).message}`,
      );
    }
  }

  private displayedSize(
    codedWidth: number,
    codedHeight: number,
    stream: ProbeStream,
  ): Pick<MediaMetadata, 'width' | 'height'> {
    const [num, den] = (stream.sample_aspect_ratio ?? '')
      .split(':')
      .map(Number);
    const width =
      num && den ? Math.round((codedWidth * num) / den) : codedWidth;
    const rotation =
      stream.side_data_list?.find((data) => data.rotation !== undefined)
        ?.rotation ?? 0;

    return Math.abs(rotation) % 180 === 90
      ? { width: codedHeight, height: width }
      : { width, height: codedHeight };
  }
}
