const MIB = 1024 * 1024;

export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 * MIB;

/** Every part has this size, except the last one. */
export const UPLOAD_PART_SIZE_BYTES = 64 * MIB;

export const MAX_UPLOAD_PARTS = Math.ceil(
  MAX_VIDEO_SIZE_BYTES / UPLOAD_PART_SIZE_BYTES,
);

export const MAX_PART_URLS_PER_REQUEST = 100;

export const UPLOAD_WINDOW_MS = 24 * 60 * 60 * 1000;

export const VIDEO_EXTENSIONS = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
} as const;

export type VideoContentType = keyof typeof VIDEO_EXTENSIONS;

export const VIDEO_CONTENT_TYPES = Object.keys(
  VIDEO_EXTENSIONS,
) as VideoContentType[];

/** Values of `videos.failure_code`. */
export const VIDEO_FAILURE_CODES = {
  VIDEO_TOO_LARGE: 'VIDEO_TOO_LARGE',
  INVALID_MEDIA: 'INVALID_MEDIA',
  UNSUPPORTED_FORMAT: 'UNSUPPORTED_FORMAT',
  PROCESSING_FAILED: 'PROCESSING_FAILED',
  UPLOAD_EXPIRED: 'UPLOAD_EXPIRED',
} as const;

/** Replaces the global limit, which is meant for the auth endpoints. */
export const VIDEOS_THROTTLE = {
  default: { limit: 100, ttl: 60_000 },
} as const;
