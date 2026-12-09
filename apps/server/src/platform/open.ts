import { randomBytes } from 'node:crypto';
import { contentOrigin, normalizeLang, sameOriginPath } from '@artifact-center/core';
import { contentBootstraps, user as userTable } from '@artifact-center/db';
import { eq } from 'drizzle-orm';
import type { Context } from 'hono';
import { getPrincipal } from '../auth/principal';
import type { AppContext } from '../context';
import { platformPage } from '../gateway/pages';
import type { Env } from '../lib/http';
import { canRead, loadArtifact } from '../services/access';
import { hashToken } from '../services/publish';

const BOOTSTRAP_SECONDS = 60;

function parseVersion(value: string | undefined): number | null {
  if (!value) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * `/open/:id` (top-level) and `/embed/:id` (inside the viewer's iframe) check access on the platform, then hand the
 * content host a one-time token that it exchanges for its own cookie.
 */
export async function openArtifact(ctx: AppContext, c: Context<Env>, mode: 'open' | 'embed'): Promise<Response> {
  const locale = c.get('locale');
  const id = c.req.param('id') ?? '';
  const version = parseVersion(c.req.query('v'));
  // A language line opens on its own host (only for the latest; a version host shows that version whatever its language).
  const lang = version === null ? normalizeLang(c.req.query('lang')) : null;
  const path = sameOriginPath(c.req.query('path'));
  const html = (status: number, body: string) =>
    c.html(body, status as 200, {
      'Cache-Control': 'no-store',
      // These pages are static: no script, inline styles only. Only /embed may be framed, and only by the platform.
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors ${mode === 'embed' ? "'self'" : "'none'"}`,
    });

  if (c.req.query('cookies') === 'blocked') {
    return html(
      200,
      platformPage(
        locale,
        { en: 'Open in a new tab', zh: '在新标签页打开' },
        {
          en: 'This browser blocked the cookie that private artifacts need inside the page. Open the artifact in its own tab instead.',
          zh: '这个浏览器拦截了在页面里查看私密产物所需的 Cookie。请在单独的标签页里打开产物。',
        },
        mode === 'embed'
          ? {
              label: { en: 'Open in new tab', zh: '新标签页打开' },
              href: `${ctx.config.appUrl}/open/${encodeURIComponent(id)}?path=${encodeURIComponent(path)}${version ? `&v=${version}` : ''}${lang ? `&lang=${lang}` : ''}`,
              newTab: true,
            }
          : undefined,
      ),
    );
  }

  const principal = await getPrincipal(ctx, c.req.raw.headers);
  if (principal?.via !== 'web') {
    const next = `/${mode}/${encodeURIComponent(id)}?${new URLSearchParams({ path, ...(version ? { v: String(version) } : {}), ...(lang ? { lang } : {}) })}`;
    if (mode === 'open') return c.redirect(`/login?next=${encodeURIComponent(next)}`, 302);
    return html(
      401,
      platformPage(
        locale,
        { en: 'Sign in to view', zh: '登录后查看' },
        {
          en: 'This artifact is private. Sign in to see whether it was shared with you.',
          zh: '这是一个私密产物。登录后查看它是否分享给了你。',
        },
        { label: { en: 'Sign in', zh: '登录' }, href: `/login?next=${encodeURIComponent(`/v/${id}`)}`, newTab: true },
      ),
    );
  }

  const artifact = await loadArtifact(ctx, id);
  const viewer = { id: principal.user.id, email: principal.user.email };
  if (artifact && artifact.ownerId === principal.user.id && artifact.deletedAt) {
    return html(
      410,
      platformPage(
        locale,
        { en: 'Deleted', zh: '已删除' },
        { en: 'You deleted this artifact. Restore it to open it again.', zh: '你删除了这个产物。恢复后才能再次打开。' },
        { label: { en: 'Manage', zh: '管理' }, href: `${ctx.config.appUrl}/#${id}`, newTab: mode === 'embed' },
      ),
    );
  }
  if (!artifact || !(await canRead(ctx, artifact, viewer, version))) {
    let owner = '';
    if (artifact && !artifact.blockedAt) {
      const [row] = await ctx.db
        .select({ name: userTable.name, email: userTable.email })
        .from(userTable)
        .where(eq(userTable.id, artifact.ownerId));
      owner = row ? `${row.name} <${row.email}>` : '';
    }
    return html(
      403,
      platformPage(
        locale,
        { en: 'No access', zh: '没有权限' },
        owner
          ? {
              en: `You (${principal.user.email}) cannot open this artifact. Ask its owner, ${owner}, to share it with you.`,
              zh: `你（${principal.user.email}）不能打开这个产物。请联系所有者 ${owner} 分享给你。`,
            }
          : { en: 'This artifact does not exist, or you cannot open it.', zh: '这个产物不存在，或者你不能打开它。' },
        mode === 'embed' ? undefined : { label: { en: 'My artifacts', zh: '我的产物' }, href: '/' },
      ),
    );
  }

  const token = randomBytes(32).toString('base64url');
  await ctx.db.insert(contentBootstraps).values({
    id: hashToken(token),
    artifactId: artifact.id,
    version,
    userId: principal.user.id,
    path,
    accessEpoch: artifact.accessEpoch,
    expiresAt: new Date(ctx.now().getTime() + BOOTSTRAP_SECONDS * 1000),
  });
  const origin = contentOrigin(ctx.config.scheme, ctx.config.filesDomain, artifact.id, version, lang);
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.redirect(`${origin}/_artc/auth?t=${token}&mode=${mode}`, 302);
}
