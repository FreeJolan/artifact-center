import { randomBytes } from 'node:crypto';
import { AppError, isAppError, isLocale, type Locale, localeFromAcceptLanguage } from '@artifact-center/core';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';

export type Env = { Variables: { requestId: string; locale: Locale } };

export const requestContext: MiddlewareHandler<Env> = async (c, next) => {
  const requestId = randomBytes(8).toString('hex');
  c.set('requestId', requestId);
  // The web app stores the chosen language in a cookie so that server-rendered pages follow it.
  const chosen = /(?:^|;\s*)artc_lang=(en|zh)(?:;|$)/.exec(c.req.header('cookie') ?? '')?.[1];
  c.set('locale', isLocale(chosen) ? chosen : localeFromAcceptLanguage(c.req.header('accept-language')));
  await next();
  c.header('X-Request-Id', requestId);
};

export function errorBody(c: Context<Env>, error: AppError) {
  return {
    ok: false as const,
    error: {
      code: error.code,
      message: error.messages[c.get('locale') ?? 'en'],
      ...(error.details ? { details: error.details } : {}),
      requestId: c.get('requestId'),
    },
  };
}

/** Converts thrown errors into the JSON error format. Unknown errors are logged and reported as INTERNAL_ERROR. */
export function handleError(error: Error, c: Context<Env>): Response {
  if (isAppError(error)) {
    return c.json(errorBody(c, error), error.status as 400);
  }
  if (error instanceof HTTPException && error.status < 500) {
    const app = new AppError(error.status, 'BAD_REQUEST', { en: error.message || 'Bad request.', zh: '请求不合法。' });
    return c.json(errorBody(c, app), error.status);
  }
  console.error(`[${c.get('requestId')}]`, error);
  const internal = new AppError(500, 'INTERNAL_ERROR', {
    en: 'Something went wrong on the server. Try again; if it keeps happening, report the request ID.',
    zh: '服务端出错了。请重试；如果一直出错，请带上请求编号反馈。',
  });
  return c.json(errorBody(c, internal), 500);
}

export async function readJson(c: Context): Promise<Record<string, unknown>> {
  const type = c.req.header('content-type') ?? '';
  if (!type.includes('application/json')) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', {
      en: 'Send the request body as application/json.',
      zh: '请求体要用 application/json。',
    });
  }
  try {
    const body = await c.req.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // handled below
  }
  throw new AppError(400, 'INVALID_JSON', {
    en: 'The request body is not a JSON object.',
    zh: '请求体不是 JSON 对象。',
  });
}

export const notFoundError = () => new AppError(404, 'NOT_FOUND', { en: 'Not found.', zh: '找不到。' });

/** The request host. Proxies and Vercel pass the original host in `Host`; tests may omit it. */
export function hostOf(request: Request): string {
  return request.headers.get('host') ?? new URL(request.url).host;
}

/**
 * The client address (shown on the CLI sign-in confirmation page, hashed for anonymous views). On Vercel the platform sets X-Real-IP. Behind a
 * reverse proxy, the last X-Forwarded-For entry is the one the proxy added; earlier entries come from the client.
 */
export function clientIp(headers: Headers, onVercel = Boolean(process.env.VERCEL)): string | null {
  if (onVercel) return headers.get('x-real-ip');
  const forwarded = headers.get('x-forwarded-for');
  return forwarded ? (forwarded.split(',').pop()?.trim() ?? null) : null;
}

/** The client address: from the proxy headers (see {@link clientIp}), else the connection's own address on Node.js. */
export function requestIp(c: Context): string | null {
  const forwarded = clientIp(c.req.raw.headers);
  if (forwarded) return forwarded;
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
}
