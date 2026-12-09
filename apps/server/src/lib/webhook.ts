// Outgoing webhooks: checked so that a webhook cannot reach the server's own network (SSRF).
// - https only, on the default port, to a host name (not an IP address);
// - every address the name resolves to must be public, and the request goes to the address that was checked, so a
//   DNS answer that changes between the check and the request (rebinding) cannot redirect it;
// - no redirects, a 5-second timeout and at most 64 KiB of response read.
// `allowPrivate` (WEBHOOK_ALLOW_PRIVATE_NETWORKS) lifts these limits for instances that post to internal services.
import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

const TIMEOUT_MS = 5000;
const MAX_RESPONSE = 64 * 1024;

export class WebhookError extends Error {}

function v4Private(address: string): boolean {
  const [a, b] = address.split('.').map(Number) as [number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** The eight 16-bit words of an IPv6 address (with an optional dotted IPv4 tail), or null if it is not one. */
function v6Words(address: string): number[] | null {
  let text = address
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]!;
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((part) => part > 255)) return null;
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(':') : []);
  const left = parse(halves[0]!);
  const right = halves.length === 2 ? parse(halves[1]!) : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => Number.parseInt(group, 16));
}

/**
 * Whether an address belongs to a private, loopback, link-local, multicast or reserved range. IPv6 forms that carry an
 * IPv4 address (mapped, compatible, NAT64, 6to4) are judged by that address; addresses that cannot be parsed count as
 * private.
 */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) return v4Private(address);
  const w = v6Words(address);
  if (!w) return true;
  const zero = (from: number, to: number) => w.slice(from, to).every((word) => word === 0);
  const v4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  if (zero(0, 5) && (w[5] === 0xffff || w[5] === 0)) {
    // ::, ::1, ::ffff:a.b.c.d (mapped) and ::a.b.c.d (compatible).
    if (w[5] === 0 && w[6] === 0 && w[7]! <= 1) return true;
    return v4Private(v4(w[6]!, w[7]!));
  }
  if (w[0] === 0x64 && w[1] === 0xff9b) return zero(2, 6) ? v4Private(v4(w[6]!, w[7]!)) : true; // NAT64
  if (w[0] === 0x2002) return v4Private(v4(w[1]!, w[2]!)); // 6to4
  if (w[0] === 0x2001 && (w[1] === 0 || w[1] === 0xdb8)) return true; // Teredo, documentation
  if (w[0] === 0x100 && zero(1, 4)) return true; // discard-only
  const first = w[0]!;
  return (
    (first & 0xfe00) === 0xfc00 || // unique local
    (first & 0xffc0) === 0xfe80 || // link-local
    (first & 0xffc0) === 0xfec0 || // site-local
    (first & 0xff00) === 0xff00 // multicast
  );
}

/** Checks a webhook URL as it is saved. Returns the normalized URL. */
export function checkWebhookUrl(raw: unknown, allowPrivate: boolean): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new WebhookError('Not a valid URL.');
  }
  if (url.username || url.password) throw new WebhookError('The URL must not contain a user name or password.');
  if (!allowPrivate) {
    if (url.protocol !== 'https:') throw new WebhookError('Webhook URLs must use https.');
    if (url.port && url.port !== '443') throw new WebhookError('Webhook URLs must use the default port.');
    if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) throw new WebhookError('Use a host name, not an IP address.');
  } else if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new WebhookError('Webhook URLs must use https or http.');
  }
  if (url.href.length > 2048) throw new WebhookError('The URL is too long.');
  return url.href;
}

async function resolvePublic(
  host: string,
  allowPrivate: boolean,
  signal: AbortSignal,
): Promise<{ address: string; family: number }> {
  const literal = isIP(host.replace(/^\[|\]$/g, ''));
  if (literal) return { address: host.replace(/^\[|\]$/g, ''), family: literal };
  const aborted = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(timedOut()), { once: true }),
  );
  const addresses = await Promise.race([lookup(host, { all: true }), aborted]);
  if (addresses.length === 0) throw new WebhookError(`${host} does not resolve.`);
  if (!allowPrivate && addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new WebhookError(`${host} resolves to a private address.`);
  }
  return addresses[0]!;
}

function timedOut(): WebhookError {
  return new WebhookError(`The webhook did not answer within ${TIMEOUT_MS / 1000} seconds.`);
}

/**
 * Posts a JSON body. Returns the HTTP status once the response starts; throws on network errors, refused destinations
 * and when looking up, connecting and answering take more than 5 seconds in all.
 */
export async function postWebhook(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  allowPrivate: boolean,
): Promise<number> {
  const url = new URL(checkWebhookUrl(rawUrl, allowPrivate));
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const target = await resolvePublic(url.hostname, allowPrivate, signal);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method: 'POST',
        protocol: url.protocol,
        hostname: url.hostname,
        servername: isIP(url.hostname) ? undefined : url.hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        // Connect to the address that was checked. Node asks for every address (`all`) when it tries both families.
        lookup: (_host, options, callback) => {
          if ((options as { all?: boolean }).all) {
            (callback as (error: Error | null, addresses: { address: string; family: number }[]) => void)(null, [
              target,
            ]);
          } else {
            (callback as (error: Error | null, address: string, family: number) => void)(
              null,
              target.address,
              target.family,
            );
          }
        },
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
          'user-agent': 'Artifact-Center-Webhook',
          ...headers,
        },
        signal,
      },
      (response) => {
        resolve(response.statusCode ?? 0);
        // Drain at most 64 KiB so the connection can close; the deadline above ends a response that drips.
        let read = 0;
        response.on('data', (chunk: Buffer) => {
          read += chunk.length;
          if (read > MAX_RESPONSE) response.destroy();
        });
        response.on('error', () => {});
      },
    );
    req.on('error', (error) => reject(signal.aborted ? timedOut() : error));
    req.end(body);
  });
}

/** `X-Artifact-Center-Signature: sha256=<hex HMAC of "<timestamp>.<body>">`. */
export function signature(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/** Feishu/Lark custom bots: base64 HMAC-SHA256 keyed with "<timestamp>\\n<secret>" over an empty message. */
export function feishuSign(secret: string, timestamp: string): string {
  return createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
}
