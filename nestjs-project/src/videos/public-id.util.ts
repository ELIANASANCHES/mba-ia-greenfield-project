import { randomBytes } from 'node:crypto';

const PUBLIC_ID_BYTES = 8;

/** Random short ID for public URLs: 11 URL-safe characters. */
export function generatePublicId(): string {
  return randomBytes(PUBLIC_ID_BYTES).toString('base64url');
}
