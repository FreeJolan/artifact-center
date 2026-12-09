import { AppError } from '@artifact-center/core';
import { cliLogins, type UserRole } from '@artifact-center/db';
import { eq } from 'drizzle-orm';
import type { Context } from 'hono';
import type { AppContext } from '../context';

/**
 * How the caller authenticated. Only `web` (the session cookie, used by the web app) may widen access to an artifact;
 * the CLI and CI tokens can only narrow it.
 */
export type Via = 'web' | 'cli' | 'token';

export interface Principal {
  via: Via;
  sessionId: string;
  user: {
    id: string;
    email: string;
    name: string;
    image: string | null;
    role: UserRole;
  };
}

function viaOf(headers: Headers): Via {
  if (headers.get('x-api-key')) return 'token';
  if (/^bearer\s/i.test(headers.get('authorization') ?? '')) return 'cli';
  return 'web';
}

export async function getPrincipal(ctx: AppContext, headers: Headers): Promise<Principal | null> {
  const result = await ctx.auth.api.getSession({ headers }).catch(() => null);
  if (!result) return null;
  const user = result.user as typeof result.user & { role?: string; disabledAt?: Date | null };
  if (user.disabledAt) return null;
  const role = user.role === 'admin' || user.role === 'member' ? user.role : 'viewer';
  let via = viaOf(headers);
  if (via === 'web') {
    // A session created by the CLI sign-in stays a CLI session even if it is ever presented as a cookie.
    const [cli] = await ctx.db
      .select({ id: cliLogins.id })
      .from(cliLogins)
      .where(eq(cliLogins.sessionId, result.session.id))
      .limit(1);
    if (cli) via = 'cli';
  }
  return {
    via,
    sessionId: result.session.id,
    user: { id: user.id, email: user.email.toLowerCase(), name: user.name, image: user.image ?? null, role },
  };
}

export function loginRequired(): AppError {
  return new AppError(401, 'LOGIN_REQUIRED', { en: 'Sign in first.', zh: '请先登录。' });
}

export async function requirePrincipal(ctx: AppContext, c: Context): Promise<Principal> {
  const principal = await getPrincipal(ctx, c.req.raw.headers);
  if (!principal) throw loginRequired();
  return principal;
}

export function requirePublisher(principal: Principal): void {
  if (principal.user.role === 'viewer') {
    throw new AppError(403, 'PUBLISH_NOT_ALLOWED', {
      en: 'Your account can view artifacts shared with you but cannot publish. Ask an administrator for access.',
      zh: '你的账号只能查看分享给你的产物，不能发布。请联系管理员开通。',
    });
  }
}

export function requireAdmin(principal: Principal): void {
  if (principal.user.role !== 'admin') {
    throw new AppError(403, 'ADMIN_ONLY', { en: 'Only administrators can do this.', zh: '只有管理员能做这件事。' });
  }
}

/**
 * Cookie-authenticated writes must come from the web app itself. Bearer and API-key requests carry no ambient
 * credentials, so they are exempt.
 */
export function checkSameOrigin(ctx: AppContext, c: Context): void {
  if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return;
  if (viaOf(c.req.raw.headers) !== 'web' || !c.req.header('cookie')) return;
  const origin = c.req.header('origin');
  const site = c.req.header('sec-fetch-site');
  if (origin !== ctx.config.appUrl || (site !== undefined && site !== 'same-origin')) {
    throw new AppError(403, 'CROSS_ORIGIN_REQUEST', {
      en: 'This request did not come from the Artifact Center web app.',
      zh: '这个请求不是从 Artifact Center 网页发出的。',
    });
  }
}
