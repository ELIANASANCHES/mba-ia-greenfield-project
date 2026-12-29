/** Limits for each FFmpeg call, in milliseconds. */
export const FFMPEG_TIMEOUT_MS = {
  PROBE: 60_000,
  THUMBNAIL: 120_000,
} as const;

export const THUMBNAIL_MAX_WIDTH = 1280;

/** Point of the video the thumbnail is taken from. */
export const THUMBNAIL_POSITION = 0.1;

/** Bytes read from the start of the file to find the EBML DocType. */
export const EBML_HEADER_READ_BYTES = 4096;

export const MAX_FFMPEG_OUTPUT_BYTES = 32 * 1024 * 1024;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';
