import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Claims carried by the content cookie that grants read access to one private artifact on one content host.
 * - `a`: artifact ID; `v`: version number, or null for the latest-version host
 * - `u`: user ID of the viewer; `e`: the artifact's access epoch when the token was issued
 * - `x`: expiry, Unix seconds
 */
export interface ContentClaims {
  a: string;
  v: number | null;
  u: string;
  e: number;
  x: number;
}

const SIGNATURE_BYTES = 16;

function mac(secret: string, payload: string): Buffer {
  return createHmac('sha256', secret).update(payload).digest().subarray(0, SIGNATURE_BYTES);
}

export function signContentToken(claims: ContentClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${payload}.${mac(secret, payload).toString('base64url')}`;
}

function isClaims(value: unknown): value is ContentClaims {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.a === 'string' &&
    (c.v === null || (typeof c.v === 'number' && Number.isSafeInteger(c.v) && c.v > 0)) &&
    typeof c.u === 'string' &&
    typeof c.e === 'number' &&
    Number.isSafeInteger(c.e) &&
    typeof c.x === 'number' &&
    Number.isSafeInteger(c.x)
  );
}

/** Returns the claims when the signature is valid and the token has not expired, otherwise null. */
export function verifyContentToken(
  token: string | undefined | null,
  secret: string,
  nowSeconds: number,
): ContentClaims | null {
  if (!token || token.length > 1024) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'base64url');
  const expected = mac(secret, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!isClaims(claims) || claims.x <= nowSeconds) return null;
  return claims;
}
