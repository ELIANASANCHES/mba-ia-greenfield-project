import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { S3_INTERNAL_CLIENT } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { removeTestBucket } from '../test/storage-bucket';
import { FfmpegService } from './ffmpeg.service';
import { assertAcceptedFormat } from './media-format.util';
import {
  InvalidMediaError,
  TransientProcessingError,
  UnsupportedFormatError,
} from './video-processing.errors';
import { VideoProcessingModule } from './video-processing.module';

const run = promisify(execFile);

const video = (size: string) => [
  ...['-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10:duration=2`],
];
const AUDIO = ['-f', 'lavfi', '-i', 'sine=duration=2'];
const H264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
const VP9 = ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8'];
const OPUS = ['-c:a', 'libopus'];
const AAC = ['-c:a', 'aac'];

describe('FfmpegService (integration)', () => {
  const bucket = `ffmpeg-test-${randomUUID()}`;

  let module: TestingModule;
  let service: FfmpegService;
  let storage: StorageService;
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ffmpeg-test-'));
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
        VideoProcessingModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue({ ...storageConfig(), bucket })
      .compile();
    await module.init();
    service = module.get(FfmpegService);
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await removeTestBucket(module.get<S3Client>(S3_INTERNAL_CLIENT), bucket);
    await module.close();
    await rm(directory, { recursive: true });
  });

  /** Creates a file with FFmpeg and returns its path. */
  async function sample(name: string, args: string[]): Promise<string> {
    const path = join(directory, name);
    await run('ffmpeg', ['-v', 'error', '-y', ...args, path]);
    return path;
  }

  /** Stores the content and returns the URL the worker would receive. */
  async function store(content: Buffer): Promise<string> {
    const key = `videos/${randomUUID()}/original.mp4`;
    await storage.putObject(key, content, 'video/mp4');
    return storage.presignInternalGetObject(key);
  }

  async function storeSample(name: string, args: string[]): Promise<string> {
    return store(await readFile(await sample(name, args)));
  }

  async function imageInfo(image: Buffer) {
    const path = join(directory, `${randomUUID()}.jpg`);
    await writeFile(path, image);
    const { stdout } = await run('ffprobe', [
      ...['-v', 'error', '-of', 'csv=p=0'],
      ...['-show_entries', 'stream=codec_name,width,height', path],
    ]);
    return stdout.trim();
  }

  describe('accepted videos', () => {
    it('should read an MP4 and reduce its thumbnail to 1280x720', async () => {
      const url = await storeSample('full-hd.mp4', [
        ...[...video('1920x1080'), ...AUDIO, ...H264, ...AAC],
      ]);

      const metadata = await service.probe(url);
      const thumbnail = await service.extractThumbnail(
        url,
        metadata.durationSeconds,
      );

      expect(metadata).toEqual({
        container: 'mp4',
        durationSeconds: expect.closeTo(2, 1) as number,
        width: 1920,
        height: 1080,
        videoCodec: 'h264',
        audioCodec: 'aac',
        bitrate: expect.any(Number) as number,
      });
      expect(metadata.bitrate).toBeGreaterThan(0);
      expect(() => assertAcceptedFormat(metadata, 'video/mp4')).not.toThrow();
      expect(await imageInfo(thumbnail)).toBe('mjpeg,1280,720');
    });

    it('should read a WebM and not upscale its thumbnail', async () => {
      const url = await storeSample('small.webm', [
        ...[...video('640x360'), ...AUDIO, ...VP9, ...OPUS],
      ]);

      const metadata = await service.probe(url);
      const thumbnail = await service.extractThumbnail(
        url,
        metadata.durationSeconds,
      );

      expect(metadata).toMatchObject({
        container: 'webm',
        width: 640,
        height: 360,
        videoCodec: 'vp9',
        audioCodec: 'opus',
      });
      expect(() => assertAcceptedFormat(metadata, 'video/webm')).not.toThrow();
      expect(await imageInfo(thumbnail)).toBe('mjpeg,640,360');
    });

    it('should return no audio codec for a video without audio', async () => {
      const url = await storeSample('silent.mp4', [
        ...[...video('640x360'), ...H264],
      ]);

      const metadata = await service.probe(url);

      expect(metadata.audioCodec).toBeNull();
      expect(() => assertAcceptedFormat(metadata, 'video/mp4')).not.toThrow();
    });

    it('should use the displayed size of a rotated video', async () => {
      const source = await sample('landscape.mp4', [
        ...[...video('640x360'), ...H264],
      ]);
      const url = await storeSample('rotated.mp4', [
        ...['-i', source, '-c', 'copy', '-metadata:s:v', 'rotate=90'],
      ]);

      const { width, height, durationSeconds } = await service.probe(url);
      const thumbnail = await service.extractThumbnail(url, durationSeconds);

      expect({ width, height }).toEqual({ width: 360, height: 640 });
      expect(await imageInfo(thumbnail)).toBe('mjpeg,360,640');
    });

    it('should use the displayed size of a video with non-square pixels', async () => {
      const url = await storeSample('anamorphic.mp4', [
        ...[...video('720x576'), '-vf', 'setsar=16/15', ...H264],
      ]);

      const { width, height, durationSeconds } = await service.probe(url);
      const thumbnail = await service.extractThumbnail(url, durationSeconds);

      expect({ width, height }).toEqual({ width: 768, height: 576 });
      expect(await imageInfo(thumbnail)).toBe('mjpeg,768,576');
    });

    it.each([
      ['MP4', 'one-frame.mp4', [...H264, ...AAC]],
      ['WebM', 'one-frame.webm', [...VP9, ...OPUS]],
    ])(
      'should use the first frame when the %s has none at 10%% of the duration',
      async (_name, file, codecs) => {
        const url = await storeSample(file, [
          ...['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10:duration=0.1'],
          ...[...['-f', 'lavfi', '-i', 'sine=duration=5'], ...codecs],
        ]);

        const { durationSeconds } = await service.probe(url);
        const thumbnail = await service.extractThumbnail(url, durationSeconds);

        expect(durationSeconds).toBeCloseTo(5, 0);
        expect(await imageInfo(thumbnail)).toBe('mjpeg,640,360');
      },
    );
  });

  describe('permanent errors', () => {
    it('should identify an MKV with VP9 and Opus as unsupported', async () => {
      const url = await storeSample('webm-codecs.mkv', [
        ...[...video('640x360'), ...AUDIO, ...VP9, ...OPUS],
      ]);

      const metadata = await service.probe(url);

      expect(metadata).toMatchObject({
        container: 'matroska',
        videoCodec: 'vp9',
        audioCodec: 'opus',
      });
      expect(() => assertAcceptedFormat(metadata, 'video/webm')).toThrow(
        UnsupportedFormatError,
      );
    });

    it.each([
      ['a MOV', 'quicktime.mov', H264, 'mov'],
      [
        'an MP4 with HEVC',
        'hevc.mp4',
        [
          '-c:v',
          'libx265',
          '-preset',
          'ultrafast',
          '-x265-params',
          'log-level=none',
        ],
        'mp4',
      ],
    ])(
      'should identify %s as unsupported',
      async (_name, file, codec, container) => {
        const url = await storeSample(file, [...video('640x360'), ...codec]);

        const metadata = await service.probe(url);

        expect(metadata.container).toBe(container);
        expect(() => assertAcceptedFormat(metadata, 'video/mp4')).toThrow(
          UnsupportedFormatError,
        );
      },
    );

    it('should refuse other containers, such as playlists, without opening them', async () => {
      const playlist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:1',
        '#EXTINF:1,',
        'http://storage:9000/other',
        '#EXT-X-ENDLIST',
      ].join('\n');

      await expect(
        service.probe(await store(Buffer.from(playlist))),
      ).rejects.toBeInstanceOf(UnsupportedFormatError);
    });

    it('should classify a text file as invalid media', async () => {
      const url = await store(Buffer.from('this is not a video\n'));

      await expect(service.probe(url)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });

    it('should classify a file without video as invalid media', async () => {
      const url = await storeSample('audio.mp4', [...AUDIO, ...AAC]);

      await expect(service.probe(url)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });

    it('should classify a file whose frames cannot be decoded as invalid media', async () => {
      const path = await sample('cut.mp4', [
        ...[...video('1280x720'), ...H264, '-movflags', '+faststart'],
      ]);
      const content = await readFile(path);
      const url = await store(content.subarray(0, 5000));

      await expect(service.extractThumbnail(url, 2)).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });
  });

  describe('transient errors', () => {
    it.each(['http://unreachable.invalid/video', 'http://storage:9/video'])(
      'should classify the unreachable %s as transient, without the URL',
      async (address) => {
        const url = `${address}?X-Amz-Signature=secret`;

        for (const call of [
          () => service.probe(url),
          () => service.extractThumbnail(url, 2),
        ]) {
          const error = await call().catch(
            (reason: unknown) => reason as Error,
          );
          expect(error).toBeInstanceOf(TransientProcessingError);
          expect((error as Error).message).not.toContain('secret');
        }
      },
    );

    it('should classify a missing object as transient', async () => {
      const url = await storage.presignInternalGetObject('videos/none.mp4');

      await expect(service.probe(url)).rejects.toBeInstanceOf(
        TransientProcessingError,
      );
    });

    it('should classify a connection dropped during the read as transient', async () => {
      const path = await sample('dropped.webm', [
        ...[...video('640x360'), ...VP9],
      ]);
      const content = await readFile(path);
      const server: Server = createServer((_request, response) => {
        response.writeHead(200, { 'Content-Length': content.length });
        response.write(content.subarray(0, 200), () => response.destroy());
      });
      await new Promise<void>((resolve) => server.listen(0, resolve));
      const { port } = server.address() as AddressInfo;

      await expect(
        service.probe(`http://127.0.0.1:${port}/video`),
      ).rejects.toBeInstanceOf(TransientProcessingError);

      await new Promise((resolve) => server.close(resolve));
    });
  });
});
