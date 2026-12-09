import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { CliError } from './args';

// Node tries each address of a host (IPv6, then IPv4) for only 250 ms before moving to the next, and fails after the
// last one. On high-latency networks every attempt times out and requests fail with "fetch failed", so give each
// address more time.
setDefaultAutoSelectFamilyAttemptTimeout(2500);

/** The most specific description of a failed fetch: the cause's code and message when there is one. */
export function describeFetchError(error: unknown): string {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  const message = cause?.message ?? (error as Error)?.message ?? String(error);
  return cause?.code && !message.includes(cause.code) ? `${message} [${cause.code}]` : message;
}

declare const __CLI_VERSION__: string;
export const CLI_VERSION = typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : '0.0.0-dev';
export const USER_AGENT = `artifact-center-cli/${CLI_VERSION}`;

export type Auth = { kind: 'bearer'; token: string } | { kind: 'api-key'; token: string } | null;

export interface CallOptions {
  json?: unknown;
  body?: Uint8Array;
  timeoutMs?: number;
  attempts?: number;
}

/** The newest CLI version the server knows about, when it is newer than this one. */
export let latestCli: string | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function authHeaders(auth: Auth): Record<string, string> {
  if (!auth) return {};
  return auth.kind === 'api-key' ? { 'x-api-key': auth.token } : { authorization: `Bearer ${auth.token}` };
}

/** Turns an error response into a CliError. Non-JSON responses come from something in front of the server. */
export function responseError(status: number, data: unknown, text: string): CliError {
  const error = (data as { error?: { code?: unknown; message?: unknown; details?: unknown } } | null)?.error;
  if (error && typeof error.code === 'string') {
    const message =
      typeof error.message === 'string' && error.message ? error.message : `The server reported ${error.code}.`;
    const details =
      error.details && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : undefined;
    return new CliError(error.code, message, details);
  }
  const plain = text
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return new CliError(
    `HTTP_${status}`,
    `The server returned HTTP ${status}${plain ? `: ${plain.slice(0, 200)}` : '.'}`,
  );
}

/** One API call with retries for network errors and temporary failures (429, 502, 503, 504). */
export async function call<T = Record<string, unknown>>(
  server: string,
  auth: Auth,
  method: string,
  route: string,
  options: CallOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'user-agent': USER_AGENT,
    accept: 'application/json',
    'accept-language': 'en',
    ...authHeaders(auth),
  };
  let payload: string | Uint8Array | undefined;
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(options.json);
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/octet-stream';
    payload = options.body;
  }
  const attempts = options.attempts ?? 3;
  let lastError: CliError | null = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(`${server}${route}`, {
        method,
        headers,
        body: payload as RequestInit['body'],
        signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
      });
    } catch (error) {
      const cause = describeFetchError(error);
      lastError = new CliError('NETWORK_ERROR', `Could not reach ${server}: ${cause}`);
      if (attempt < attempts) {
        await sleep(attempt * 1000);
        continue;
      }
      throw new CliError(
        'SERVER_UNREACHABLE',
        `Could not reach ${server} after ${attempts} attempts (${cause}). Check the network from this machine; do not keep retrying.`,
      );
    }
    const latest = response.headers.get('x-artifact-center-cli-latest');
    if (latest) latestCli = latest;
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (response.ok && (data as { ok?: unknown } | null)?.ok !== false) return (data ?? {}) as T;
    lastError = responseError(response.status, data, text);
    if (![429, 502, 503, 504].includes(response.status) || attempt >= attempts) throw lastError;
    await sleep(attempt * 1500);
  }
  throw lastError ?? new CliError('NETWORK_ERROR', `Request to ${server} failed.`);
}
