import type { VideoContentType } from '../videos/videos.constants';
import { UnsupportedFormatError } from './video-processing.errors';
import type { MediaMetadata } from './video-processing.types';

interface AcceptedFormat {
  container: string;
  videoCodecs: readonly string[];
  audioCodecs: readonly string[];
}

const ACCEPTED_FORMATS: Record<VideoContentType, AcceptedFormat> = {
  'video/mp4': {
    container: 'mp4',
    videoCodecs: ['h264'],
    audioCodecs: ['aac'],
  },
  'video/webm': {
    container: 'webm',
    videoCodecs: ['vp8', 'vp9'],
    audioCodecs: ['vorbis', 'opus'],
  },
};

const QUICKTIME_BRAND = 'qt';
const EBML_HEADER_ID = 0x1a45dfa3;
const DOC_TYPE_ID = 0x4282;
/** Value the Matroska specification gives to a missing DocType. */
const DEFAULT_DOC_TYPE = 'matroska';

/** `ffprobe` gives MOV and MP4 the same format name. */
export function isIsoMediaFormat(formatName: string): boolean {
  return formatName.split(',').includes('mp4');
}

/** `ffprobe` gives MKV and WebM the same format name. */
export function isMatroskaFormat(formatName: string): boolean {
  return formatName.split(',').includes('matroska');
}

/** Files without a major brand predate MP4, so they count as MOV. */
export function isoMediaContainer(majorBrand: string | undefined): string {
  const brand = majorBrand?.trim();
  return !brand || brand === QUICKTIME_BRAND ? 'mov' : 'mp4';
}

export function assertAcceptedFormat(
  metadata: Pick<MediaMetadata, 'container' | 'videoCodec' | 'audioCodec'>,
  contentType: VideoContentType,
): void {
  const { container, videoCodec, audioCodec } = metadata;
  const accepted = ACCEPTED_FORMATS[contentType];

  if (container !== accepted.container) {
    throw new UnsupportedFormatError(
      `Container "${container}" does not match ${contentType}`,
    );
  }
  if (!accepted.videoCodecs.includes(videoCodec)) {
    throw new UnsupportedFormatError(
      `Video codec "${videoCodec}" is not accepted in ${container}`,
    );
  }
  if (audioCodec !== null && !accepted.audioCodecs.includes(audioCodec)) {
    throw new UnsupportedFormatError(
      `Audio codec "${audioCodec}" is not accepted in ${container}`,
    );
  }
}

/**
 * Reads the DocType from the EBML header that starts every Matroska file.
 * Returns `null` when the data has no EBML header.
 */
export function parseEbmlDocType(data: Uint8Array): string | null {
  const header = readElement(data, 0);
  if (header?.id !== EBML_HEADER_ID) {
    return null;
  }

  const end = Math.min(header.end, data.length);
  let offset = header.start;
  while (offset < end) {
    const element = readElement(data, offset);
    if (!element) {
      break;
    }
    if (element.id === DOC_TYPE_ID) {
      return Buffer.from(data.subarray(element.start, element.end))
        .toString('latin1')
        .replace(/\0+$/, '');
    }
    offset = element.end;
  }
  return DEFAULT_DOC_TYPE;
}

interface EbmlElement {
  id: number;
  start: number;
  end: number;
}

function readElement(data: Uint8Array, offset: number): EbmlElement | null {
  const id = readVint(data, offset, true);
  if (!id) {
    return null;
  }
  const size = readVint(data, offset + id.length, false);
  if (!size) {
    return null;
  }
  const start = offset + id.length + size.length;
  return { id: id.value, start, end: start + size.value };
}

/** The leading zero bits of the first byte give the length of the number. */
function readVint(
  data: Uint8Array,
  offset: number,
  keepMarker: boolean,
): { value: number; length: number } | null {
  const first = data[offset];
  if (!first) {
    return null;
  }
  const length = Math.clz32(first) - 23;
  if (offset + length > data.length) {
    return null;
  }
  let value = keepMarker ? first : first & (0xff >> length);
  for (let i = 1; i < length; i++) {
    // Not a bit shift: sizes can use up to 56 bits
    value = value * 256 + data[offset + i];
  }
  return { value, length };
}
