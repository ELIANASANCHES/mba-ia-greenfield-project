export const S3_INTERNAL_CLIENT = Symbol('S3_INTERNAL_CLIENT');
export const S3_PUBLIC_CLIENT = Symbol('S3_PUBLIC_CLIENT');

/** Lifetimes in seconds. The SDK default is only 15 minutes. */
export const PRESIGNED_URL_TTL = {
  UPLOAD_PART: 60 * 60,
  GET_OBJECT: 6 * 60 * 60,
} as const;
