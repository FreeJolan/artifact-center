import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError, isArtifactId, MiB, normalizeLang } from '@artifact-center/core';
import {
  apikey,
  artifacts,
  blobs,
  cliLogins,
  contentBootstraps,
  deviceCode as deviceCodeTable,
  quotaOverrides,
  session as sessionTable,
  signupRules,
  teamMembers,
  teams,
  uploads,
  user as userTable,
  verification,
} from '@artifact-center/db';
import { APIError } from 'better-auth/api';
import { and, count, desc, eq, ilike, inArray, isNull, lt, or, sql, sum } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { CLI_CLIENT_ID } from '../auth/auth';
import {
  checkSameOrigin,
  getPrincipal,
  loginRequired,
  type Principal,
  requireAdmin,
  requirePrincipal,
  requirePublisher,
} from '../auth/principal';
import { normalizeEmail, roleForEmail } from '../auth/roles';
import type { AppContext } from '../context';
import { clientIp, type Env, notFoundError, readJson, requestIp } from '../lib/http';
import {
  deleteArtifact,
  getArtifactDetail,
  listArtifacts,
  purgeArtifact,
  restoreArtifact,
  rollback,
  updateArtifact,
  updateShares,
} from '../services/artifacts';
import { assignTeamBucket, bucketStore, createBucket, deleteBucket, listBuckets } from '../services/buckets';
import { getPolicy, runCleanupPolicies, setPolicy } from '../services/cleanup';
import { serveImage, sweepImages, uploadImage } from '../services/comment-images';
import {
  createThread,
  deleteComment,
  listOpenThreads,
  listThreads,
  replyAndNotify,
  updateComment,
} from '../services/comments';
import {
  addDomain,
  adminRemoveDomain,
  checkDomain,
  isAllowedDomain,
  listDomains,
  maintainDomains,
  removeDomain,
} from '../services/domains';
import { listLikes, setLike } from '../services/likes';
import { createLink, deleteOldLinks, listLinks, revokeLink } from '../services/links';
import {
  getSettings,
  getWebhook,
  listNotifications,
  markRead,
  notify,
  runNotificationDigest,
  setWebhook,
  testWebhook,
  threadWatchers,
  unreadCount,
  updateSettings,
} from '../services/notifications';
import { preview } from '../services/preview';
import { abandonUpload, completeUpload, createUpload, hashToken, putBlob } from '../services/publish';
import { getInstanceSettings, setInstanceSettings, setOverride, storageOf } from '../services/quotas';
import { reclaimStorage } from '../services/reclaim';
import { instanceStats } from '../services/stats';
import { editTagsBulk, removeTag, renameTag, tagsInUse } from '../services/tags';
import {
  changeRole,
  createTeam,
  deleteTeam,
  getTeam,
  inviteMembers,
  listMyTeams,
  moveArtifact,
  removeMember,
  renameTeam,
  revokeInvite,
  teamBySlug,
} from '../services/teams';
import { setOwnTheme, themeSettings } from '../services/theme';
import { getPreferences, latestVersions, relatedByTag, setPreferences } from '../services/viewer';
import { pruneAccessLog, viewedInViewer, viewsOf } from '../services/views';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export { clientIp };

function safeEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}

function webOnly(principal: Principal): void {
  if (principal.via !== 'web') {
    throw new AppError(403, 'WEB_ONLY', { en: 'Do this in the web app.', zh: '请在网页上操作。' });
  }
}

function authErrorCode(error: unknown): string | undefined {
  if (!(error instanceof APIError)) return undefined;
  const body = error.body as { error?: string; code?: string } | undefined;
  return body?.error ?? body?.code;
}

/** True when version `a` is older than `b` (major.minor.patch; pre-release suffixes ignored). */
export function isOlder(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0);
  return false;
}

export function createApi(ctx: AppContext) {
  const api = new Hono<Env>();

  api.use('*', async (c, next) => {
    checkSameOrigin(ctx, c);
    c.header('Cache-Control', 'no-store');
    // Tell older CLIs that the server ships a newer one (the skill installed from this server).
    const cli = /^artifact-center-cli\/(\d+\.\d+\.\d+)/.exec(c.req.header('user-agent') ?? '')?.[1];
    if (cli && isOlder(cli, ctx.version)) c.header('X-Artifact-Center-CLI-Latest', ctx.version);
    await next();
  });

  // ---------- Public configuration for the sign-in page ----------
  api.get('/config', (c) =>
    c.json({
      ok: true,
      signIn: {
        github: Boolean(ctx.config.github),
        google: Boolean(ctx.config.google),
        oidc: ctx.config.oidc ? { name: ctx.config.oidc.name } : null,
        email: Boolean(ctx.config.email),
      },
      contentDomain: ctx.config.filesDomain,
      customDomains: ctx.config.customDomains ? { target: ctx.config.customDomains.target } : null,
      version: ctx.version,
    }),
  );

  // ---------- CLI sign-in (device authorization) ----------
  api.post('/cli/login', async (c) => {
    const body = await readJson(c);
    const hostname =
      typeof body.hostname === 'string' && body.hostname.trim() ? body.hostname.trim().slice(0, 100) : 'unknown';
    const clientVersion =
      typeof body.clientVersion === 'string' && body.clientVersion.trim()
        ? body.clientVersion.trim().slice(0, 40)
        : 'unknown';
    const started = await ctx.auth.api.deviceCode({ body: { client_id: CLI_CLIENT_ID }, headers: c.req.raw.headers });
    await ctx.db.insert(cliLogins).values({
      id: hashToken(started.device_code),
      hostname,
      clientVersion,
      ip: clientIp(c.req.raw.headers),
      userAgent: c.req.header('user-agent')?.slice(0, 200) ?? null,
      expiresAt: new Date(ctx.now().getTime() + started.expires_in * 1000),
    });
    return c.json({
      ok: true,
      deviceCode: started.device_code,
      userCode: started.user_code,
      url: started.verification_uri_complete,
      interval: started.interval,
      expiresIn: started.expires_in,
    });
  });

  api.post('/cli/login/poll', async (c) => {
    const body = await readJson(c);
    const deviceCode = typeof body.deviceCode === 'string' ? body.deviceCode : '';
    let token: string;
    try {
      const result = await ctx.auth.api.deviceToken({
        body: { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: CLI_CLIENT_ID },
        headers: c.req.raw.headers,
      });
      token = result.access_token;
    } catch (error) {
      const code = authErrorCode(error);
      if (code === 'authorization_pending' || code === 'slow_down') {
        return c.json({ ok: true, status: 'pending', slowDown: code === 'slow_down' }, 202);
      }
      if (code === 'access_denied') {
        throw new AppError(403, 'LOGIN_DENIED', {
          en: 'The sign-in was denied in the browser.',
          zh: '这次登录在浏览器里被拒绝了。',
        });
      }
      if (code === 'expired_token' || code === 'invalid_grant') {
        throw new AppError(410, 'LOGIN_EXPIRED', {
          en: 'This sign-in request has expired. Run login again.',
          zh: '这次登录请求已过期，请重新运行 login。',
        });
      }
      if (error instanceof APIError && error.statusCode === 403) {
        throw new AppError(403, 'SIGN_IN_NOT_ALLOWED', {
          en: 'This instance is open to invited people only. Ask an administrator to add your email.',
          zh: '这个实例只对受邀的人开放。请联系管理员添加你的邮箱。',
        });
      }
      throw error;
    }
    const [session] = await ctx.db
      .select({ id: sessionTable.id, userId: sessionTable.userId })
      .from(sessionTable)
      .where(eq(sessionTable.token, token))
      .limit(1);
    if (session) {
      await ctx.db
        .update(cliLogins)
        .set({ userId: session.userId, sessionId: session.id })
        .where(eq(cliLogins.id, hashToken(deviceCode)));
    }
    const principal = await getPrincipal(ctx, new Headers({ authorization: `Bearer ${token}` }));
    return c.json({ ok: true, status: 'approved', token, user: principal?.user ?? null });
  });

  /** Details of a pending CLI sign-in, for the confirmation page. */
  api.get('/cli/logins/:userCode', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    const userCode = c.req
      .param('userCode')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const [row] = await ctx.db
      .select({
        deviceCode: deviceCodeTable.deviceCode,
        expiresAt: deviceCodeTable.expiresAt,
        status: deviceCodeTable.status,
      })
      .from(deviceCodeTable)
      .where(eq(deviceCodeTable.userCode, userCode))
      .limit(1);
    if (!row || row.expiresAt < ctx.now()) throw notFoundError();
    const [login] = await ctx.db
      .select()
      .from(cliLogins)
      .where(eq(cliLogins.id, hashToken(row.deviceCode)))
      .limit(1);
    return c.json({
      ok: true,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
      hostname: login?.hostname ?? null,
      clientVersion: login?.clientVersion ?? null,
      ip: login?.ip ?? null,
      createdAt: login?.createdAt.toISOString() ?? null,
    });
  });

  api.post('/cli/logout', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    await ctx.db.delete(sessionTable).where(eq(sessionTable.id, principal.sessionId));
    return c.json({ ok: true });
  });

  // ---------- Current user ----------
  api.get('/me', async (c) => {
    const principal = await getPrincipal(ctx, c.req.raw.headers);
    if (!principal) return c.json({ ok: true, user: null, version: ctx.version });
    return c.json({
      ok: true,
      user: principal.user,
      via: principal.via,
      canPublish: principal.user.role !== 'viewer',
      storage: await storageOf(ctx, { kind: 'user', id: principal.user.id }),
      preferences: await getPreferences(ctx, principal.user.id),
      version: ctx.version,
    });
  });

  // Reading preferences: heading navigation for one's own artifacts, and the language version to read.
  api.get('/settings/preferences', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, preferences: await getPreferences(ctx, principal.user.id) });
  });

  api.put('/settings/preferences', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await setPreferences(ctx, principal.user.id, await readJson(c)));
  });

  // ---------- Publishing ----------
  api.post('/uploads', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await createUpload(ctx, principal, await readJson(c)));
  });

  api.delete('/uploads/:id', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await abandonUpload(ctx, principal, c.req.param('id')));
  });

  api.put('/uploads/:id/blobs/:sha256', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    await putBlob(ctx, principal, c.req.param('id'), c.req.param('sha256'), c.req.raw.body);
    return c.json({ ok: true });
  });

  api.post('/uploads/:id/complete', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await completeUpload(ctx, principal, c.req.param('id')));
  });

  // ---------- Artifacts ----------
  /** The list a request asks for: `team=<slug>`, `scope=shared`, or the personal space; `deleted=1` for the trash. */
  const listOf = (c: Context) => {
    const team = c.req.query('team');
    return {
      scope: team ? ('team' as const) : c.req.query('scope') === 'shared' ? ('shared' as const) : ('mine' as const),
      team,
      deleted: c.req.query('deleted') === '1',
      // Repeated `tag=`: artifacts with all of them.
      tags: (c.req.queries('tag') ?? []).filter(Boolean).slice(0, 10),
      q: c.req.query('q') || undefined,
    };
  };

  api.get('/artifacts', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    const result = await listArtifacts(ctx, principal, {
      ...listOf(c),
      cursor: c.req.query('cursor'),
      untagged: c.req.query('untagged') === '1',
    });
    return c.json({ ok: true, ...result });
  });

  // Adds and removes tags on many artifacts at once; each one is checked and reported on its own.
  api.post('/artifacts/tags', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await editTagsBulk(ctx, principal, await readJson(c), c.get('locale')));
  });

  // ---------- Tags ----------
  // The tags in use in a list, with counts; `per=<n>` adds each tag's latest artifacts (the list grouped by tag).
  api.get('/tags', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    const per = Number(c.req.query('per') ?? 0);
    return c.json({ ok: true, ...(await tagsInUse(ctx, principal, { ...listOf(c), per })) });
  });

  // Renaming or removing a tag changes every artifact that has it in the spaces the person manages.
  api.post('/tags/rename', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await renameTag(ctx, principal, await readJson(c)));
  });

  api.post('/tags/remove', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await removeTag(ctx, principal, await readJson(c)));
  });

  api.get('/artifacts/:id', async (c) => {
    const principal = await getPrincipal(ctx, c.req.raw.headers);
    return c.json({ ok: true, artifact: await getArtifactDetail(ctx, principal, c.req.param('id')) });
  });

  api.get('/artifacts/:id/preview', async (c) => {
    const principal = await getPrincipal(ctx, c.req.raw.headers);
    const v = c.req.query('v');
    const version = v && /^[1-9][0-9]{0,8}$/.test(v) ? Number(v) : null;
    return c.json(
      await preview(ctx, principal, c.req.param('id'), {
        version,
        mode: c.req.query('mode') ?? 'text',
        lang: normalizeLang(c.req.query('lang')),
      }),
    );
  });

  // The viewer asks for the latest version numbers while it shows a latest version, to say when a newer one is out.
  api.get('/artifacts/:id/latest', async (c) => {
    const principal = await getPrincipal(ctx, c.req.raw.headers);
    return c.json(await latestVersions(ctx, principal, c.req.param('id')));
  });

  api.get('/artifacts/:id/related', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await relatedByTag(ctx, principal, c.req.param('id')));
  });

  // ---------- Likes ----------
  api.post('/artifacts/:id/like', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await setLike(ctx, principal, c.req.param('id'), await readJson(c)));
  });

  api.get('/artifacts/:id/likes', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await listLikes(ctx, principal, c.req.param('id')));
  });

  api.patch('/artifacts/:id', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, artifact: await updateArtifact(ctx, principal, c.req.param('id'), await readJson(c)) });
  });

  api.post('/artifacts/:id/shares', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, artifact: await updateShares(ctx, principal, c.req.param('id'), await readJson(c)) });
  });

  // Temporary links. Creating one widens access, so only the web app may do it; anyone who manages may list and revoke.
  api.get('/artifacts/:id/links', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, links: await listLinks(ctx, principal, c.req.param('id')) });
  });

  api.post('/artifacts/:id/links', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json({ ok: true, ...(await createLink(ctx, principal, c.req.param('id'), await readJson(c))) });
  });

  api.delete('/artifacts/:id/links/:linkId', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await revokeLink(ctx, principal, c.req.param('id'), c.req.param('linkId')));
  });

  // Moving into a team widens who can read the artifact, so it happens in the web app.
  api.post('/artifacts/:id/move', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await moveArtifact(ctx, principal, c.req.param('id'), await readJson(c)));
  });

  // ---------- Comments ----------
  // ---------- Custom domains ----------
  api.get('/artifacts/:id/domains', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await listDomains(ctx, principal, c.req.param('id')));
  });

  // Connecting a domain publishes the artifact somewhere new: web sessions only.
  api.post('/artifacts/:id/domains', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await addDomain(ctx, principal, c.req.param('id'), (await readJson(c)).domain));
  });

  api.post('/artifacts/:id/domains/:domain/check', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await checkDomain(ctx, principal, c.req.param('id'), c.req.param('domain')));
  });

  api.delete('/artifacts/:id/domains/:domain', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await removeDomain(ctx, principal, c.req.param('id'), c.req.param('domain')));
  });

  // For reverse proxies that issue certificates on demand (Caddy: on_demand_tls { ask … }).
  api.get('/domains/allowed', async (c) =>
    (await isAllowedDomain(ctx, c.req.query('domain'))) ? c.text('ok') : c.text('unknown domain', 404),
  );

  // ---------- Views ----------
  api.post('/artifacts/:id/viewed', async (c) => {
    const principal = await getPrincipal(ctx, c.req.raw.headers);
    const headers = c.req.raw.headers;
    return c.json(
      await viewedInViewer(ctx, principal, c.req.param('id'), await readJson(c), {
        ip: requestIp(c),
        userAgent: headers.get('user-agent'),
      }),
    );
  });

  api.get('/artifacts/:id/views', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await viewsOf(ctx, principal, c.req.param('id'), c.req.query('days')));
  });

  api.get('/artifacts/:id/comments', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    const status = c.req.query('status') === 'all' ? 'all' : 'open';
    return c.json({ ok: true, threads: await listThreads(ctx, principal, c.req.param('id'), status) });
  });

  api.post('/artifacts/:id/comments', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    const { artifact, comment } = await createThread(ctx, principal, c.req.param('id'), await readJson(c));
    await notify(ctx, {
      kind: 'comment.created',
      actor: principal.user,
      artifact,
      comment: { id: comment.id, body: comment.body, quote: comment.anchor?.exact },
      userIds: await threadWatchers(ctx, artifact),
    });
    return c.json({ ok: true, id: comment.id });
  });

  // Images in comments: the request body is the image itself.
  api.post('/artifacts/:id/comment-images', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await uploadImage(ctx, principal, c.req.param('id'), c.req.header('content-type'), c.req.raw.body));
  });

  api.get('/comment-images/:id', async (c) => {
    const principal = await getPrincipal(ctx, c.req.raw.headers);
    const response = await serveImage(ctx, principal, c.req.param('id'), c.req.header('if-none-match'));
    // Set through the context, so that the API's own `no-store` does not replace them.
    for (const [name, value] of response.headers) c.header(name, value);
    return response.status === 304 ? c.body(null, 304) : c.body(response.body!, 200);
  });

  api.get('/comments', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, artifacts: await listOpenThreads(ctx, principal) });
  });

  api.post('/comments/:id/replies', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    const { comment } = await replyAndNotify(ctx, principal, c.req.param('id'), await readJson(c));
    return c.json({ ok: true, id: comment.id });
  });

  api.patch('/comments/:id', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await updateComment(ctx, principal, c.req.param('id'), await readJson(c)));
  });

  api.delete('/comments/:id', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await deleteComment(ctx, principal, c.req.param('id')));
  });

  // ---------- Notifications ----------
  api.get('/notifications', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, ...(await listNotifications(ctx, principal, c.req.query('before'))) });
  });

  api.get('/notifications/unread', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, unread: await unreadCount(ctx, principal) });
  });

  api.post('/notifications/read', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await markRead(ctx, principal, await readJson(c)));
  });

  api.get('/settings/notifications', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json({ ok: true, ...(await getSettings(ctx, principal)) });
  });

  api.put('/settings/notifications', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json({ ok: true, ...(await updateSettings(ctx, principal, await readJson(c))) });
  });

  api.post('/settings/notifications/test', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await testWebhook(ctx, principal, 'user', principal.user.id));
  });

  // A team's webhook: admins set it in the web app.
  const teamAdmin = async (c: Context<Env>) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    const team = (await getTeam(ctx, principal, c.req.param('slug') ?? '')) as { role: string; slug: string };
    if (team.role !== 'admin') {
      throw new AppError(403, 'TEAM_ADMIN_ONLY', {
        en: 'Only team admins can do this.',
        zh: '只有团队管理员能这样做。',
      });
    }
    const row = await teamBySlug(ctx, team.slug);
    return { principal, teamId: row!.id };
  };

  api.get('/teams/:slug/webhook', async (c) => {
    const { teamId } = await teamAdmin(c);
    const hook = await getWebhook(ctx, 'team', teamId);
    return c.json({
      ok: true,
      webhook: hook
        ? {
            url: hook.url,
            format: hook.format,
            hasSecret: Boolean(hook.secret),
            lastStatus: hook.lastStatus,
            lastAt: hook.lastAt,
          }
        : null,
    });
  });

  api.put('/teams/:slug/webhook', async (c) => {
    const { teamId } = await teamAdmin(c);
    const body = await readJson(c);
    return c.json({ ok: true, ...(await setWebhook(ctx, 'team', teamId, body.url === null ? null : body)) });
  });

  api.post('/teams/:slug/webhook/test', async (c) => {
    const { principal, teamId } = await teamAdmin(c);
    return c.json(await testWebhook(ctx, principal, 'team', teamId));
  });

  // ---------- Theme ----------
  api.get('/settings/theme', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await themeSettings(ctx, principal.user.id));
  });

  api.put('/settings/theme', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await setOwnTheme(ctx, principal.user.id, (await readJson(c)).theme));
  });

  // ---------- Cleanup policies (they delete data: web sessions only) ----------
  api.get('/settings/cleanup', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await getPolicy(ctx, { kind: 'user', id: principal.user.id }));
  });

  api.put('/settings/cleanup', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await setPolicy(ctx, principal.user.id, { kind: 'user', id: principal.user.id }, await readJson(c)));
  });

  api.get('/teams/:slug/cleanup', async (c) => {
    const { teamId } = await teamAdmin(c);
    return c.json(await getPolicy(ctx, { kind: 'team', id: teamId }));
  });

  api.put('/teams/:slug/cleanup', async (c) => {
    const { principal, teamId } = await teamAdmin(c);
    return c.json(await setPolicy(ctx, principal.user.id, { kind: 'team', id: teamId }, await readJson(c)));
  });

  // ---------- Teams ----------
  // Anyone signed in lists their teams (the CLI too). Changing teams and membership widens or narrows access, so it
  // is done in the web app; leaving a team is allowed anywhere.
  api.get('/teams', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, teams: await listMyTeams(ctx, principal) });
  });

  api.post('/teams', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json({ ok: true, team: await createTeam(ctx, principal, await readJson(c)) });
  });

  api.get('/teams/:slug', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, team: await getTeam(ctx, principal, c.req.param('slug')) });
  });

  api.patch('/teams/:slug', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json({ ok: true, team: await renameTeam(ctx, principal, c.req.param('slug'), await readJson(c)) });
  });

  api.delete('/teams/:slug', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    return c.json(await deleteTeam(ctx, principal, c.req.param('slug')));
  });

  api.post('/teams/:slug/members', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    const result = await inviteMembers(ctx, principal, c.req.param('slug'), await readJson(c));
    const team = await teamBySlug(ctx, c.req.param('slug'));
    if (team && (result.added.length || result.invited.length)) {
      await notify(ctx, {
        kind: 'team.invited',
        actor: principal.user,
        team: { id: team.id, slug: team.slug, name: team.name },
        emails: [...result.added, ...result.invited],
      });
    }
    return c.json({ ok: true, ...result });
  });

  api.patch('/teams/:slug/members/:userId', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    const team = await changeRole(ctx, principal, c.req.param('slug'), c.req.param('userId'), await readJson(c));
    return c.json({ ok: true, team });
  });

  api.delete('/teams/:slug/members/:userId', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    const userId = c.req.param('userId');
    if (userId !== principal.user.id) webOnly(principal);
    return c.json(await removeMember(ctx, principal, c.req.param('slug'), userId));
  });

  api.delete('/teams/:slug/invites/:email', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    const team = await revokeInvite(ctx, principal, c.req.param('slug'), decodeURIComponent(c.req.param('email')));
    return c.json({ ok: true, team });
  });

  api.post('/artifacts/:id/rollback', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, artifact: await rollback(ctx, principal, c.req.param('id'), await readJson(c)) });
  });

  api.delete('/artifacts/:id', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await deleteArtifact(ctx, principal, c.req.param('id')));
  });

  api.post('/artifacts/:id/restore', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json({ ok: true, artifact: await restoreArtifact(ctx, principal, c.req.param('id')) });
  });

  api.post('/artifacts/:id/purge', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    return c.json(await purgeArtifact(ctx, principal, c.req.param('id'), await readJson(c)));
  });

  // ---------- Access tokens (for CI) ----------
  api.get('/tokens', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    const rows = await ctx.db
      .select({
        id: apikey.id,
        name: apikey.name,
        start: apikey.start,
        createdAt: apikey.createdAt,
        expiresAt: apikey.expiresAt,
        lastRequest: apikey.lastRequest,
        enabled: apikey.enabled,
      })
      .from(apikey)
      .where(eq(apikey.referenceId, principal.user.id))
      .orderBy(desc(apikey.createdAt));
    return c.json({ ok: true, tokens: rows });
  });

  api.post('/tokens', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    requirePublisher(principal);
    const body = await readJson(c);
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
    const days = Number(body.expiresInDays ?? 90);
    if (!name) throw new AppError(400, 'INVALID_NAME', { en: 'Give the token a name.', zh: '给令牌起个名字。' });
    if (!Number.isInteger(days) || days < 7 || days > 365) {
      throw new AppError(400, 'INVALID_EXPIRY', { en: 'Tokens last 7 to 365 days.', zh: '令牌有效期为 7 到 365 天。' });
    }
    const created = await ctx.auth.api.createApiKey({
      body: { name, expiresIn: days * 86400, userId: principal.user.id },
    });
    return c.json({
      ok: true,
      token: { id: created.id, name: created.name, key: created.key, expiresAt: created.expiresAt },
    });
  });

  api.delete('/tokens/:id', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    await ctx.db.delete(apikey).where(and(eq(apikey.id, c.req.param('id')), eq(apikey.referenceId, principal.user.id)));
    return c.json({ ok: true });
  });

  // ---------- Signed-in devices ----------
  api.get('/sessions', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    const rows = await ctx.db
      .select({
        id: sessionTable.id,
        createdAt: sessionTable.createdAt,
        expiresAt: sessionTable.expiresAt,
        userAgent: sessionTable.userAgent,
        ip: sessionTable.ipAddress,
        hostname: cliLogins.hostname,
        clientVersion: cliLogins.clientVersion,
      })
      .from(sessionTable)
      .leftJoin(cliLogins, eq(cliLogins.sessionId, sessionTable.id))
      .where(eq(sessionTable.userId, principal.user.id))
      .orderBy(desc(sessionTable.createdAt));
    return c.json({
      ok: true,
      sessions: rows
        .filter((row) => row.expiresAt > ctx.now())
        .map((row) => ({ ...row, kind: row.hostname ? 'cli' : 'browser', current: row.id === principal.sessionId })),
    });
  });

  api.delete('/sessions/:id', async (c) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    await ctx.db
      .delete(sessionTable)
      .where(and(eq(sessionTable.id, c.req.param('id')), eq(sessionTable.userId, principal.user.id)));
    return c.json({ ok: true });
  });

  // ---------- Administration ----------
  const admin = new Hono<Env>();
  admin.use('*', async (c, next) => {
    const principal = await requirePrincipal(ctx, c);
    webOnly(principal);
    requireAdmin(principal);
    await next();
  });

  admin.get('/signup-rules', async (c) => {
    const rows = await ctx.db.select().from(signupRules).orderBy(signupRules.kind, signupRules.value);
    return c.json({
      ok: true,
      rules: rows,
      fromEnvironment: {
        emails: ctx.config.signupEmails,
        domains: ctx.config.signupDomains,
        admins: ctx.config.adminEmails,
      },
    });
  });

  const parseRule = (body: Record<string, unknown>) => {
    const kind = body.kind === 'domain' ? 'domain' : body.kind === 'email' ? 'email' : null;
    const value = typeof body.value === 'string' ? body.value.trim().toLowerCase().replace(/^@/, '') : '';
    const valid =
      kind === 'email'
        ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
        : kind === 'domain' && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(value);
    if (!kind || !valid) {
      throw new AppError(400, 'INVALID_RULE', {
        en: 'Give an email address or a domain such as example.com.',
        zh: '请填写邮箱，或者 example.com 这样的域名。',
      });
    }
    return { kind, value } as const;
  };

  admin.post('/signup-rules', async (c) => {
    const principal = (await getPrincipal(ctx, c.req.raw.headers))!;
    const rule = parseRule(await readJson(c));
    await ctx.db
      .insert(signupRules)
      .values({ ...rule, createdBy: principal.user.id })
      .onConflictDoNothing();
    return c.json({ ok: true });
  });

  admin.delete('/signup-rules', async (c) => {
    const rule = parseRule(await readJson(c));
    await ctx.db.delete(signupRules).where(and(eq(signupRules.kind, rule.kind), eq(signupRules.value, rule.value)));
    // Apply the change to people already signed in, not only at their next sign-in.
    const affected = await ctx.db
      .select({ id: userTable.id, email: userTable.email, role: userTable.role })
      .from(userTable)
      .where(
        and(
          eq(userTable.roleSource, 'auto'),
          rule.kind === 'email' ? eq(userTable.email, rule.value) : ilike(userTable.email, `%@${rule.value}`),
        ),
      );
    let changed = 0;
    for (const person of affected) {
      const role = await roleForEmail(ctx.db, ctx.config, person.email);
      if (role === person.role) continue;
      changed += 1;
      await ctx.db.transaction(async (tx) => {
        await tx
          .update(userTable)
          .set({ role: role ?? 'viewer' })
          .where(eq(userTable.id, person.id));
        // Without publish rights, CI tokens are useless; without any access, sessions end too.
        if (role !== 'admin' && role !== 'member') await tx.delete(apikey).where(eq(apikey.referenceId, person.id));
        if (!role) await tx.delete(sessionTable).where(eq(sessionTable.userId, person.id));
      });
    }
    return c.json({ ok: true, changed });
  });

  admin.get('/users', async (c) => {
    const q = (c.req.query('q') ?? '')
      .trim()
      .toLowerCase()
      .replace(/[%_\\]/g, '');
    const rows = await ctx.db
      .select({
        id: userTable.id,
        name: userTable.name,
        email: userTable.email,
        image: userTable.image,
        role: userTable.role,
        roleSource: userTable.roleSource,
        disabledAt: userTable.disabledAt,
        createdAt: userTable.createdAt,
      })
      .from(userTable)
      .where(q ? or(ilike(userTable.email, `%${q}%`), ilike(userTable.name, `%${q}%`)) : undefined)
      .orderBy(desc(userTable.createdAt))
      .limit(200);
    // Storage of each person's personal space, and their limit.
    const ids = rows.map((row) => row.id);
    const used = ids.length
      ? await ctx.db
          .select({ id: artifacts.ownerId, total: sum(artifacts.storageBytes) })
          .from(artifacts)
          .where(and(inArray(artifacts.ownerId, ids), isNull(artifacts.teamId)))
          .groupBy(artifacts.ownerId)
      : [];
    const overrides = ids.length
      ? await ctx.db
          .select({ id: quotaOverrides.ownerId, storageMb: quotaOverrides.storageMb })
          .from(quotaOverrides)
          .where(and(eq(quotaOverrides.ownerKind, 'user'), inArray(quotaOverrides.ownerId, ids)))
      : [];
    const settings = await getInstanceSettings(ctx);
    const defaultLimit =
      settings.userStorageMb !== null ? settings.userStorageMb * MiB : ctx.config.userStorageLimitBytes;
    return c.json({
      ok: true,
      users: rows.map((row) => {
        const override = overrides.find((item) => item.id === row.id)?.storageMb ?? null;
        return {
          ...row,
          storage: {
            used: Number(used.find((item) => item.id === row.id)?.total ?? 0),
            limit: override !== null ? override * MiB : defaultLimit,
            override,
          },
        };
      }),
    });
  });

  admin.get('/settings', async (c) => {
    return c.json({
      ok: true,
      settings: await getInstanceSettings(ctx),
      defaults: {
        userStorageMb: Math.round(ctx.config.userStorageLimitBytes / MiB),
        teamStorageMb: Math.round(ctx.config.teamStorageLimitBytes / MiB),
        trashDays: null,
      },
    });
  });

  admin.put('/settings', async (c) => {
    const principal = (await getPrincipal(ctx, c.req.raw.headers))!;
    return c.json({ ok: true, settings: await setInstanceSettings(ctx, principal.user.id, await readJson(c)) });
  });

  admin.delete('/domains/:domain', async (c) => c.json(await adminRemoveDomain(ctx, c.req.param('domain'))));

  admin.get('/stats', async (c) => {
    return c.json(await instanceStats(ctx, c.req.query('fresh') === '1'));
  });

  admin.get('/cleanup', async (c) => {
    return c.json(await getPolicy(ctx, { kind: 'instance' }));
  });

  admin.put('/cleanup', async (c) => {
    const principal = (await getPrincipal(ctx, c.req.raw.headers))!;
    return c.json(await setPolicy(ctx, principal.user.id, { kind: 'instance' }, await readJson(c)));
  });

  // Buckets of one's own: registered here, assigned to teams in the teams list.
  admin.get('/buckets', async (c) => c.json(await listBuckets(ctx)));

  admin.post('/buckets', async (c) => {
    const principal = (await getPrincipal(ctx, c.req.raw.headers))!;
    return c.json(await createBucket(ctx, principal.user.id, await readJson(c)));
  });

  admin.delete('/buckets/:id', async (c) => c.json(await deleteBucket(ctx, c.req.param('id'))));

  admin.get('/teams', async (c) => {
    const rows = await ctx.db
      .select({
        id: teams.id,
        slug: teams.slug,
        name: teams.name,
        createdAt: teams.createdAt,
        bucketId: teams.bucketId,
      })
      .from(teams)
      .where(isNull(teams.deletedAt))
      .orderBy(teams.slug)
      .limit(500);
    const result = [];
    for (const team of rows) {
      const [members] = await ctx.db.select({ n: count() }).from(teamMembers).where(eq(teamMembers.teamId, team.id));
      const [items] = await ctx.db
        .select({ n: count() })
        .from(artifacts)
        .where(and(eq(artifacts.teamId, team.id), isNull(artifacts.deletedAt)));
      result.push({
        slug: team.slug,
        name: team.name,
        createdAt: team.createdAt.toISOString(),
        members: members?.n ?? 0,
        artifacts: items?.n ?? 0,
        bucketId: team.bucketId,
        storage: await storageOf(ctx, { kind: 'team', id: team.id }),
      });
    }
    return c.json({ ok: true, teams: result });
  });

  admin.patch('/teams/:slug', async (c) => {
    const principal = (await getPrincipal(ctx, c.req.raw.headers))!;
    const [team] = await ctx.db
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.slug, c.req.param('slug')), isNull(teams.deletedAt)))
      .limit(1);
    if (!team) throw notFoundError();
    const body = await readJson(c);
    if (body.storageMb !== undefined)
      await setOverride(ctx, principal.user.id, { kind: 'team', id: team.id }, body.storageMb);
    if (body.bucket !== undefined) await assignTeamBucket(ctx, team.id, body.bucket);
    return c.json({ ok: true, storage: await storageOf(ctx, { kind: 'team', id: team.id }) });
  });

  admin.patch('/users/:id', async (c) => {
    const principal = (await getPrincipal(ctx, c.req.raw.headers))!;
    const id = c.req.param('id');
    const body = await readJson(c);
    const [target] = await ctx.db.select().from(userTable).where(eq(userTable.id, id)).limit(1);
    if (!target) throw notFoundError();
    // Storage limits apply to everyone, administrators included.
    if (body.storageMb !== undefined) {
      await setOverride(ctx, principal.user.id, { kind: 'user', id }, body.storageMb);
      if (body.role === undefined && body.disabled === undefined) return c.json({ ok: true });
    }
    if (ctx.config.adminEmails.includes(normalizeEmail(target.email))) {
      throw new AppError(400, 'BUILT_IN_ADMIN', {
        en: 'Administrators listed in ADMIN_EMAILS cannot be changed here.',
        zh: 'ADMIN_EMAILS 里的管理员不能在这里修改。',
      });
    }
    const patch: Partial<typeof userTable.$inferInsert> = {};
    if (body.role !== undefined) {
      if (body.role === 'auto') patch.roleSource = 'auto';
      else if (body.role === 'admin' || body.role === 'member' || body.role === 'viewer') {
        patch.role = body.role;
        patch.roleSource = 'admin';
      } else {
        throw new AppError(400, 'INVALID_ROLE', { en: 'Unknown role.', zh: '不认识的角色。' });
      }
    }
    if (body.disabled !== undefined) {
      if (id === principal.user.id) {
        throw new AppError(400, 'CANNOT_DISABLE_SELF', { en: 'You cannot disable yourself.', zh: '不能停用你自己。' });
      }
      patch.disabledAt = body.disabled === true ? ctx.now() : null;
    }
    await ctx.db.transaction(async (tx) => {
      if (Object.keys(patch).length > 0) await tx.update(userTable).set(patch).where(eq(userTable.id, id));
      if (patch.disabledAt) {
        await tx.delete(sessionTable).where(eq(sessionTable.userId, id));
        await tx.delete(apikey).where(eq(apikey.referenceId, id));
      }
    });
    return c.json({ ok: true });
  });

  admin.post('/artifacts/:id/block', async (c) => {
    const id = c.req.param('id');
    const body = await readJson(c);
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    if (!reason) throw new AppError(400, 'REASON_REQUIRED', { en: 'Give a reason.', zh: '请填写原因。' });
    if (!isArtifactId(id)) throw notFoundError();
    const updated = await ctx.db
      .update(artifacts)
      .set({ blockedAt: ctx.now(), blockedReason: reason })
      .where(eq(artifacts.id, id))
      .returning({ id: artifacts.id });
    if (updated.length === 0) throw notFoundError();
    return c.json({ ok: true });
  });

  admin.post('/artifacts/:id/unblock', async (c) => {
    const id = c.req.param('id');
    if (!isArtifactId(id)) throw notFoundError();
    const updated = await ctx.db
      .update(artifacts)
      .set({ blockedAt: null, blockedReason: null })
      .where(eq(artifacts.id, id))
      .returning({ id: artifacts.id });
    if (updated.length === 0) throw notFoundError();
    return c.json({ ok: true });
  });

  api.route('/admin', admin);

  api.all('*', () => {
    throw notFoundError();
  });

  return api;
}

/** Hourly housekeeping: expired upload sessions (and their unregistered objects), bootstrap tokens, and sign-in records. */
export async function runHourlyCleanup(ctx: AppContext) {
  const now = ctx.now();
  const started = Date.now();
  let objects = 0;
  let removedUploads = 0;
  // Work in batches until done or until the time budget (well under the function timeout) is used.
  while (Date.now() - started < 120_000) {
    // The rows go first: a completion claims only an unexpired open row, so once the row is gone no completion can
    // register these objects while they are deleted.
    const expired = await ctx.db
      .delete(uploads)
      .where(
        inArray(
          uploads.id,
          ctx.db.select({ id: uploads.id }).from(uploads).where(lt(uploads.expiresAt, now)).limit(500),
        ),
      )
      .returning({ id: uploads.id, pending: uploads.pending, status: uploads.status, bucketId: uploads.bucketId });
    if (expired.length === 0) break;
    for (const upload of expired) {
      if (upload.status !== 'open') continue;
      const store = await bucketStore(ctx, upload.bucketId).catch(() => null);
      if (!store) continue;
      for (const target of Object.values(upload.pending)) {
        const [registered] = await ctx.db
          .select({ key: blobs.storageKey })
          .from(blobs)
          .where(and(eq(blobs.bucketId, upload.bucketId), eq(blobs.storageKey, target.key)))
          .limit(1);
        if (!registered) {
          await store.delete(target.key).catch(() => {});
          objects += 1;
        }
      }
    }
    removedUploads += expired.length;
  }
  const bootstraps = await ctx.db
    .delete(contentBootstraps)
    .where(lt(contentBootstraps.expiresAt, now))
    .returning({ id: contentBootstraps.id });
  // Expired sessions go, with the address and user agent they recorded (the privacy policy promises it); then the
  // sign-in context of CLI sessions, which is kept while its session exists. Better Auth judges expiry by the wall
  // clock, so this does too.
  const sessions = await ctx.db
    .delete(sessionTable)
    .where(lt(sessionTable.expiresAt, new Date()))
    .returning({ id: sessionTable.id });
  const logins = await ctx.db
    .delete(cliLogins)
    .where(
      or(
        and(isNull(cliLogins.sessionId), lt(cliLogins.expiresAt, now)),
        sql`${cliLogins.sessionId} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${sessionTable} WHERE ${sessionTable.id} = ${cliLogins.sessionId})`,
      ),
    )
    .returning({ id: cliLogins.id });
  await ctx.db.delete(deviceCodeTable).where(lt(deviceCodeTable.expiresAt, now));
  await ctx.db.delete(verification).where(lt(verification.expiresAt, now));
  const links = await deleteOldLinks(ctx);
  const digest = await runNotificationDigest(ctx);
  const views = await pruneAccessLog(ctx, started + 150_000);
  const cleanup = await runCleanupPolicies(ctx, started + 200_000);
  const reclaimed = await reclaimStorage(ctx, started + 260_000);
  const commentImages = await sweepImages(ctx, started + 270_000);
  const domains = await maintainDomains(ctx);
  return {
    uploads: removedUploads,
    objects,
    bootstraps: bootstraps.length,
    sessions: sessions.length,
    cliLogins: logins.length,
    links,
    digest,
    views,
    cleanup,
    reclaimed,
    commentImages,
    domains,
  };
}

export function cronRoutes(ctx: AppContext) {
  const cron = new Hono<Env>();
  cron.get('/hourly', async (c) => {
    const expected = ctx.config.cronSecret;
    if (!expected || !safeEqual(c.req.header('authorization') ?? '', `Bearer ${expected}`)) throw loginRequired();
    return c.json({ ok: true, ...(await runHourlyCleanup(ctx)) });
  });
  return cron;
}
