import {
  INJECT_SCAN_BYTES,
  injectionPoint,
  isStorageSafe,
  looksLikeRoute,
  parseContentHost,
  parseRange,
  previewKind,
  resolvePath,
  sameOriginPath,
  signContentToken,
  verifyContentToken,
} from '@artifact-center/core';
import { blobs, contentBootstraps, user as userTable, versionFiles, versions } from '@artifact-center/db';
import { and, eq, gt } from 'drizzle-orm';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppContext } from '../context';
import { hostOf, requestIp } from '../lib/http';
import type { ArtifactRow } from '../services/access';
import { loadArtifact } from '../services/access';
import { bucketStore } from '../services/buckets';
import { artifactForDomain } from '../services/domains';
import { LINK_PRINCIPAL, linkValidUntil, openLink } from '../services/links';
import { hashToken, languageLine } from '../services/publish';
import { recordView } from '../services/views';
import { gatewayPage } from './pages';

export const CONTENT_COOKIE = '__Host-ac_content';
export const ENTRY_SCRIPT_VERSION = 'e1';
const STORAGE_REDIRECT_MIN_BYTES = 8 * 1024 * 1024;
const PRESIGNED_GET_SECONDS = 600;
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';
const INLINE_KINDS = new Set(['pdf', 'image', 'audio', 'video']);

interface FileEntry {
  path: string;
  size: number;
  sha256: string;
  contentType: string;
  storageKey: string;
  /** The bucket holding the bytes (empty for the instance's storage). */
  bucketId: string;
}

/** Version file lists never change, so each instance keeps the most recent ones in memory. */
const versionCache = new Map<string, Map<string, FileEntry>>();
const VERSION_CACHE_SIZE = 128;

async function versionFilesOf(
  ctx: AppContext,
  artifactId: string,
  version: number,
): Promise<Map<string, FileEntry> | null> {
  const key = `${artifactId}@${version}`;
  const cached = versionCache.get(key);
  if (cached) {
    versionCache.delete(key);
    versionCache.set(key, cached);
    return cached;
  }
  const [exists] = await ctx.db
    .select({ number: versions.number })
    .from(versions)
    .where(and(eq(versions.artifactId, artifactId), eq(versions.number, version)))
    .limit(1);
  if (!exists) return null;
  const rows = await ctx.db
    .select({
      path: versionFiles.path,
      // The verified size of the stored bytes, never the size a manifest declared.
      size: blobs.size,
      sha256: versionFiles.sha256,
      contentType: versionFiles.contentType,
      storageKey: blobs.storageKey,
      bucketId: versionFiles.bucketId,
    })
    .from(versionFiles)
    .innerJoin(blobs, and(eq(blobs.sha256, versionFiles.sha256), eq(blobs.bucketId, versionFiles.bucketId)))
    .where(and(eq(versionFiles.artifactId, artifactId), eq(versionFiles.version, version)));
  const files = new Map(rows.map((row) => [row.path, row]));
  versionCache.set(key, files);
  if (versionCache.size > VERSION_CACHE_SIZE) versionCache.delete(versionCache.keys().next().value!);
  return files;
}

function contentDisposition(kind: 'attachment' | 'inline', path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function isNavigation(headers: Headers, pathname: string): boolean {
  const mode = headers.get('sec-fetch-mode');
  if (mode) return mode === 'navigate';
  return (headers.get('accept') ?? '').includes('text/html') && looksLikeRoute(pathname);
}

/** Inserts the entry script into a streamed HTML page by looking only at its first bytes. */
function injectStream(body: ReadableStream<Uint8Array>, snippet: string): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const extra = new TextEncoder().encode(snippet);
  let started = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        const chunks: Uint8Array[] = [];
        let size = 0;
        let done = false;
        while (size < INJECT_SCAN_BYTES) {
          const next = await reader.read();
          if (next.done) {
            done = true;
            break;
          }
          chunks.push(next.value);
          size += next.value.byteLength;
        }
        const head = Buffer.concat(chunks);
        const at = injectionPoint(head);
        controller.enqueue(at < 0 ? head : Buffer.concat([head.subarray(0, at), extra, head.subarray(at)]));
        if (done) controller.close();
        return;
      }
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

function baseHeaders(): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
}

/** Error pages on content hosts are sandboxed: they have no capabilities worth keeping. */
function errorPage(status: number, title: { en: string; zh: string }, body: { en: string; zh: string }): Response {
  return new Response(gatewayPage(title, body), {
    status,
    headers: {
      ...baseHeaders(),
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

const NOT_FOUND = () =>
  errorPage(
    404,
    { en: 'Not found', zh: '找不到' },
    { en: 'There is nothing at this address.', zh: '这个地址上没有内容。' },
  );

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, {
    status: 302,
    headers: {
      ...baseHeaders(),
      Location: location,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      ...extra,
    },
  });
}

function cookieHeader(value: string, maxAge: number): string {
  return `${CONTENT_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age=${maxAge}`;
}

/** The tag added to HTML pages. The entry script only talks to this platform origin. */
export function entrySnippet(appUrl: string): string {
  return `<script src="/_artc/${ENTRY_SCRIPT_VERSION}.js" data-app="${appUrl}" async></script>`;
}

export function createGateway(ctx: AppContext) {
  const app = new Hono();
  const { config } = ctx;

  app.all('*', async (c) => {
    let target = parseContentHost(hostOf(c.req.raw), config.filesDomain);
    if (target === 'apex') return redirect(`${config.appUrl}/`);
    // A custom domain serves its public artifact's latest version, as a site of its own: no entry script, no access
    // cookies, nothing under /_artc.
    let custom = false;
    if (!target && config.customDomains) {
      const artifact = await artifactForDomain(ctx, hostOf(c.req.raw) ?? '');
      if (artifact && !new URL(c.req.url).pathname.startsWith('/_artc/')) {
        target = { artifactId: artifact.id, version: null, lang: null };
        custom = true;
      }
    }
    if (!target) return NOT_FOUND();
    const url = new URL(c.req.url);
    const headers = c.req.raw.headers;
    const now = ctx.now();
    const nowSeconds = Math.floor(now.getTime() / 1000);

    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { ...baseHeaders(), Allow: 'GET, HEAD' } });
    }

    // One-time bootstrap from the platform: exchange the token for the content cookie.
    // A temporary link: anyone holding it may open this artifact (and version) until it expires or is revoked.
    if (url.pathname.startsWith('/_artc/t/')) {
      const found = await openLink(ctx, url.pathname.slice('/_artc/t/'.length));
      if (!found || found.artifact.id !== target.artifactId || found.link.version !== target.version) return linkGone();
      const expires = Math.min(nowSeconds + config.contentCookieTtl, Math.floor(found.link.expiresAt.getTime() / 1000));
      const value = signContentToken(
        {
          a: found.artifact.id,
          v: found.link.version,
          u: `${LINK_PRINCIPAL}${found.link.id}`,
          e: found.artifact.accessEpoch,
          x: expires,
        },
        config.contentTokenSecret,
      );
      return redirect('/', {
        'Set-Cookie': cookieHeader(value, expires - nowSeconds),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
    }

    if (url.pathname === '/_artc/auth') {
      const token = url.searchParams.get('t') ?? '';
      const mode = url.searchParams.get('mode') === 'embed' ? 'embed' : 'open';
      const [row] = await ctx.db
        .delete(contentBootstraps)
        .where(and(eq(contentBootstraps.id, hashToken(token)), gt(contentBootstraps.expiresAt, now)))
        .returning();
      if (!row || row.artifactId !== target.artifactId || row.version !== target.version) {
        return errorPage(
          403,
          { en: 'Link expired', zh: '链接已失效' },
          {
            en: 'This sign-in link has expired or was already used. Open the artifact again.',
            zh: '这个登录链接已过期或已使用。请重新打开产物。',
          },
        );
      }
      const artifact = await loadArtifact(ctx, row.artifactId);
      // Access narrowed (a share removed, visibility made private) after the token was issued: start over.
      if (!artifact || artifact.deletedAt || artifact.blockedAt || artifact.accessEpoch !== row.accessEpoch) {
        return errorPage(
          403,
          { en: 'Link expired', zh: '链接已失效' },
          { en: 'Access to this artifact changed. Open it again.', zh: '这个产物的访问权限有变化，请重新打开。' },
        );
      }
      const expires = nowSeconds + config.contentCookieTtl;
      const value = signContentToken(
        { a: row.artifactId, v: row.version, u: row.userId, e: artifact.accessEpoch, x: expires },
        config.contentTokenSecret,
      );
      return redirect(`/_artc/check?mode=${mode}&next=${encodeURIComponent(sameOriginPath(row.path))}`, {
        'Set-Cookie': cookieHeader(value, expires - nowSeconds),
      });
    }

    // After setting the cookie: did the browser keep it? Partitioned cookies may be refused in some browsers.
    if (url.pathname === '/_artc/check') {
      const next = sameOriginPath(url.searchParams.get('next'));
      if (getCookie(c, CONTENT_COOKIE)) return redirect(next);
      const query = new URLSearchParams({ path: next, cookies: 'blocked' });
      if (target.version !== null) query.set('v', String(target.version));
      if (target.lang) query.set('lang', target.lang);
      const page = url.searchParams.get('mode') === 'embed' ? 'embed' : 'open';
      return redirect(`${config.appUrl}/${page}/${target.artifactId}?${query}`);
    }

    if (url.pathname.startsWith('/_artc/')) return NOT_FOUND();

    // Service workers would keep serving old or revoked content from this origin.
    if (headers.get('service-worker') === 'script') {
      return new Response('Service workers are not allowed on artifact hosts.', {
        status: 403,
        headers: baseHeaders(),
      });
    }

    const artifact = await loadArtifact(ctx, target.artifactId);
    if (!artifact) return NOT_FOUND();
    if (artifact.blockedAt) {
      return errorPage(
        451,
        { en: 'Unavailable', zh: '无法访问' },
        { en: 'An administrator has taken this artifact down.', zh: '这个产物已被管理员下架。' },
      );
    }
    if (artifact.deletedAt) {
      return errorPage(
        410,
        { en: 'Deleted', zh: '已删除' },
        { en: 'This artifact was deleted.', zh: '这个产物已被删除。' },
      );
    }
    // Version numbers are shared by every language line, so any number up to the sequence may exist.
    let version = target.version ?? artifact.latestVersion;
    if (version > artifact.versionSeq) return NOT_FOUND();
    if (target.lang && target.lang !== artifact.lang) {
      const line = await languageLine(ctx, artifact.id, target.lang);
      if (!line) return NOT_FOUND();
      version = line.latestVersion;
    }

    const navigation = isNavigation(headers, url.pathname);
    const isPublic = artifact.visibility === 'link' && target.version === null;
    let principal: string | null = null;
    if (!isPublic) {
      const access = await checkPrivateAccess(
        ctx,
        c.req.raw,
        artifact,
        target.version,
        nowSeconds,
        navigation,
        url,
        target.lang,
      );
      if (access instanceof Response) return access;
      principal = access.principal;
    }

    const files = await versionFilesOf(ctx, artifact.id, version);
    if (!files) return NOT_FOUND();
    const fileName = artifact.kind === 'file' ? files.keys().next().value : undefined;
    const resolution = resolvePath({
      kind: artifact.kind,
      routing: artifact.routing,
      pathname: url.pathname,
      has: (path) => files.has(path),
      fileName,
      isNavigation: navigation,
    });
    if (resolution.type === 'bad-request') {
      return errorPage(
        400,
        { en: 'Bad request', zh: '请求不合法' },
        { en: 'This path is not valid.', zh: '这个路径不合法。' },
      );
    }
    if (resolution.type === 'not-found') return NOT_FOUND();
    if (resolution.type === 'redirect') return redirect(`${resolution.location}${url.search}`);

    const file = files.get(resolution.path)!;
    // Opening the artifact directly is a view, and so is a script (no browser fetch metadata) fetching a single file or
    // a page. Frames (the viewer page reports its own), embeds in other sites and subresources are not.
    const dest = headers.get('sec-fetch-dest');
    const scripted =
      !dest &&
      !headers.get('range') &&
      (navigation || artifact.kind === 'file' || file.contentType.startsWith('text/html'));
    if (c.req.method === 'GET' && resolution.status === 200 && (dest === 'document' || scripted)) {
      recordView(
        ctx,
        artifact,
        target.version,
        principal?.startsWith(LINK_PRINCIPAL)
          ? { linkId: principal.slice(LINK_PRINCIPAL.length) }
          : principal
            ? { userId: principal }
            : { ip: requestIp(c), userAgent: headers.get('user-agent') },
      );
    }
    return serveFile(ctx, c.req.raw, artifact, target.version, file, resolution.status, isPublic, !custom);
  });

  app.onError((error) => {
    console.error('[gateway]', error);
    return errorPage(
      500,
      { en: 'Something went wrong', zh: '出错了' },
      {
        en: 'The server could not load this artifact. Try again in a moment.',
        zh: '服务端没能加载这个产物，请稍后重试。',
      },
    );
  });

  return app;
}

/** The page for a temporary link that expired or was revoked while someone was using it. */
function linkGone(): Response {
  return errorPage(
    410,
    { en: 'This link no longer works', zh: '这个链接已失效' },
    {
      en: 'The temporary link has expired or was revoked. Ask the person who sent it for a new one.',
      zh: '这个临时链接已过期或被撤销。请向发给你链接的人要一个新的。',
    },
  );
}

async function checkPrivateAccess(
  ctx: AppContext,
  request: Request,
  artifact: ArtifactRow,
  version: number | null,
  nowSeconds: number,
  navigation: boolean,
  url: URL,
  lang: string | null = null,
): Promise<Response | { principal: string }> {
  const headers = request.headers;
  const cookie = /(?:^|;\s*)__Host-ac_content=([^;]+)/.exec(headers.get('cookie') ?? '')?.[1];
  const claims = verifyContentToken(cookie, ctx.config.contentTokenSecret, nowSeconds);
  let valid = claims !== null && claims.a === artifact.id && claims.v === version;
  if (valid && claims?.u.startsWith(LINK_PRINCIPAL)) {
    // A temporary link is an explicit grant: it is checked itself (revoked, expired), not the access epoch.
    valid = (await linkValidUntil(ctx, claims.u.slice(LINK_PRINCIPAL.length), artifact.id, version)) !== null;
    if (!valid && navigation) return linkGone();
  } else if (valid && claims) {
    valid = claims.e === artifact.accessEpoch;
  }
  if (valid && claims && !claims.u.startsWith(LINK_PRINCIPAL)) {
    const [viewer] = await ctx.db
      .select({ disabledAt: userTable.disabledAt })
      .from(userTable)
      .where(eq(userTable.id, claims.u))
      .limit(1);
    valid = Boolean(viewer) && !viewer!.disabledAt;
  }
  if (valid) {
    // Sibling artifacts share a site, so SameSite does not protect this cookie: only same-origin subresources.
    const site = headers.get('sec-fetch-site');
    if (!navigation && site && site !== 'same-origin') {
      return new Response('Cross-origin requests are not allowed.', { status: 403, headers: baseHeaders() });
    }
    return { principal: claims!.u };
  }
  if (!navigation)
    return new Response('Sign-in required.', {
      status: 401,
      headers: { ...baseHeaders(), 'Cache-Control': 'no-store' },
    });
  const query = new URLSearchParams({ path: `${url.pathname}${url.search}` });
  if (version !== null) query.set('v', String(version));
  if (lang) query.set('lang', lang);
  const page = headers.get('sec-fetch-dest') === 'iframe' ? 'embed' : 'open';
  return redirect(`${ctx.config.appUrl}/${page}/${artifact.id}?${query}`);
}

async function serveFile(
  ctx: AppContext,
  request: Request,
  artifact: ArtifactRow,
  pinnedVersion: number | null,
  file: FileEntry,
  status: 200 | 404,
  isPublic: boolean,
  /** The entry script goes into pages on the content domain only. */
  withEntryScript = true,
): Promise<Response> {
  const headers: Record<string, string> = { ...baseHeaders(), 'Content-Type': file.contentType };
  const store = await bucketStore(ctx, file.bucketId);
  if (isPublic) {
    headers['Cache-Control'] = 'no-cache';
    headers['Access-Control-Allow-Origin'] = '*';
    headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
    headers['Referrer-Policy'] = 'strict-origin-when-cross-origin';
  } else {
    headers['Cache-Control'] = pinnedVersion === null ? 'private, no-cache' : 'private, max-age=86400';
    headers['Cross-Origin-Resource-Policy'] = 'same-origin';
    headers['Content-Security-Policy'] = `frame-ancestors 'self' ${ctx.config.appUrl}`;
    headers['Referrer-Policy'] = 'no-referrer';
  }
  const kind = previewKind(file.path);
  // `?download=1` on a single file asks for a download even for kinds a browser would show (the viewer's button).
  const wantsDownload = artifact.kind === 'file' && new URL(request.url).searchParams.get('download') === '1';
  const inline = artifact.kind === 'site' || (kind !== null && INLINE_KINDS.has(kind) && !wantsDownload);
  if (!inline) headers['Content-Disposition'] = contentDisposition('attachment', file.path);

  // Large media and single files go straight to storage, never pages or anything that can run script.
  if (
    status === 200 &&
    isStorageSafe(file.contentType) &&
    (artifact.kind === 'file' || file.size >= STORAGE_REDIRECT_MIN_BYTES)
  ) {
    const presigned = await store.presignGet(file.storageKey, {
      contentType: file.contentType,
      contentDisposition: contentDisposition(inline ? 'inline' : 'attachment', file.path),
      expiresInSeconds: PRESIGNED_GET_SECONDS,
    });
    if (presigned) return redirect(presigned);
  }

  const inject = withEntryScript && artifact.kind === 'site' && file.contentType.startsWith('text/html');
  const etag = inject ? `"${file.sha256}-${ENTRY_SCRIPT_VERSION}"` : `"${file.sha256}"`;
  headers.ETag = etag;
  if (status === 200 && request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers });
  }

  if (inject) {
    const object = await store.get(file.storageKey);
    if (!object) return new Response('Content is missing from storage.', { status: 502, headers: baseHeaders() });
    const body = request.method === 'HEAD' ? null : injectStream(object.body, entrySnippet(ctx.config.appUrl));
    if (!body) await object.body.cancel();
    return new Response(body, { status, headers });
  }

  headers['Accept-Ranges'] = 'bytes';
  const ifRange = request.headers.get('if-range');
  const range =
    status === 200 && (!ifRange || ifRange === etag) ? parseRange(request.headers.get('range'), file.size) : null;
  if (range === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${file.size}` } });
  }
  const object = await store.get(file.storageKey, range ?? undefined);
  if (!object) return new Response('Content is missing from storage.', { status: 502, headers: baseHeaders() });
  if (range && object.range) {
    headers['Content-Range'] = `bytes ${object.range.start}-${object.range.end}/${file.size}`;
    headers['Content-Length'] = String(object.range.end - object.range.start + 1);
    if (request.method === 'HEAD') await object.body.cancel();
    return new Response(request.method === 'HEAD' ? null : object.body, { status: 206, headers });
  }
  headers['Content-Length'] = String(file.size);
  if (request.method === 'HEAD') await object.body.cancel();
  return new Response(request.method === 'HEAD' ? null : object.body, { status, headers });
}
