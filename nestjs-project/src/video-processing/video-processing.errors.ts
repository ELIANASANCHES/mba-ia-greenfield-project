import { VIDEO_FAILURE_CODES } from '../videos/videos.constants';

type PermanentFailureCode =
  | typeof VIDEO_FAILURE_CODES.INVALID_MEDIA
  | typeof VIDEO_FAILURE_CODES.UNSUPPORTED_FORMAT;

/** Presigned URLs give access to the file, so they must not reach logs. */
export function redactUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, '[url]');
}

abstract class VideoProcessingError extends Error {
  constructor(message: string) {
    super(redactUrls(message));
    this.name = this.constructor.name;
  }
}

/** The file itself is the problem, so trying again cannot help. */
export abstract class PermanentProcessingError extends VideoProcessingError {
  abstract readonly failureCode: PermanentFailureCode;
}

export class InvalidMediaError extends PermanentProcessingError {
  readonly failureCode = VIDEO_FAILURE_CODES.INVALID_MEDIA;
}

export class UnsupportedFormatError extends PermanentProcessingError {
  readonly failureCode = VIDEO_FAILURE_CODES.UNSUPPORTED_FORMAT;
}

/** Storage, network or process failure that may not happen again. */
export class TransientProcessingError extends VideoProcessingError {}
