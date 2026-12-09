import { randomBytes } from 'node:crypto';

/** Lowercase base32 without the easily confused letters i, l, o and u. */
export const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

const ID_CHARS = '0-9a-hjkmnp-tv-z';

/** Artifact IDs are 12 characters (about 60 bits) and double as DNS labels. */
export const ARTIFACT_ID_LENGTH = 12;
export const ARTIFACT_ID_PATTERN = `[${ID_CHARS}]{${ARTIFACT_ID_LENGTH}}`;
export const ARTIFACT_ID_RE = new RegExp(`^${ARTIFACT_ID_PATTERN}$`);

export const UPLOAD_ID_LENGTH = 20;
export const UPLOAD_ID_RE = new RegExp(`^[${ID_CHARS}]{${UPLOAD_ID_LENGTH}}$`);

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Returns a random string of `length` characters from {@link ID_ALPHABET}. */
export function randomId(length: number): string {
  const bytes = randomBytes(length);
  let out = '';
  for (const byte of bytes) out += ID_ALPHABET[byte & 31];
  return out;
}

export function newArtifactId(): string {
  return randomId(ARTIFACT_ID_LENGTH);
}

export function newUploadId(): string {
  return randomId(UPLOAD_ID_LENGTH);
}

export function isArtifactId(value: unknown): value is string {
  return typeof value === 'string' && ARTIFACT_ID_RE.test(value);
}
