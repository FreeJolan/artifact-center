import { AppError } from '@artifact-center/core';
import { Hono } from 'hono';
import { getPrincipal } from '../auth/principal';
import type { AppContext } from '../context';
import { escapeHtml } from '../gateway/pages';
import { type Env, handleError, requestContext } from '../lib/http';
import { themeStylesheet } from '../services/theme';
import { createApi, cronRoutes } from './api';
import { serveHelp } from './help';
import { mcpRoutes } from './mcp';
import { openArtifact } from './open';
import { servePrivacy } from './privacy';
import { skillRoutes } from './skill';

/** Avatar hosts of the built-in sign-in providers. */
const AVATAR_HOSTS = ['https://avatars.githubusercontent.com', 'https://lh3.googleusercontent.com'];

/** Paths served by the single-page web app. */
const WEB_PATHS = [
  '/',
  '/shared',
  '/teams',
  '/teams/*',
  '/inbox',
  '/settings',
  '/settings/*',
  '/admin',
  '/admin/*',
  '/v/:id',
  '/device',
  '/login',
];

export function contentSecurityPolicy(ctx: AppContext): string {
  const { scheme, filesDomain, storage } = ctx.config;
  const content = `${scheme}://*.${filesDomain}`;
  const storageOrigin = storage.kind === 's3' ? ` ${storage.publicOrigin}` : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: blob: ${AVATAR_HOSTS.join(' ')} ${content}${storageOrigin}`,
    `media-src 'self' ${content}${storageOrigin}`,
    `frame-src 'self' ${content}${storageOrigin}`,
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function webShell(ctx: AppContext, locale: string): string {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Artifact Center</title>
<link rel="icon" href="/_artc/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/_artc/app.css">
<link rel="stylesheet" href="/theme.css" id="theme-css">
<script type="module" src="/_artc/app.js"></script>
</head>
<body data-version="${escapeHtml(ctx.version)}">
<noscript>Artifact Center needs JavaScript. · Artifact Center 需要启用 JavaScript。</noscript>
</body>
</html>`;
}

export function createPlatform(ctx: AppContext) {
  const app = new Hono<Env>();
  const csp = contentSecurityPolicy(ctx);

  app.use('*', requestContext);
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    if (!c.res.headers.has('Referrer-Policy')) c.header('Referrer-Policy', 'same-origin');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('X-Frame-Options', c.req.path.startsWith('/embed/') ? 'SAMEORIGIN' : 'DENY');
    if (ctx.config.scheme === 'https') c.header('Strict-Transport-Security', 'max-age=31536000');
    if (!c.res.headers.has('Content-Security-Policy')) c.header('Content-Security-Policy', csp);
  });
  app.onError(handleError);

  app.get('/healthz', (c) => c.json({ ok: true, version: ctx.version }));
  app.on(['GET', 'POST'], '/api/auth/*', (c) => {
    // Better Auth's own endpoints are for the browser only. A CLI session token or CI key presented here could
    // otherwise be exchanged for a web session cookie, which may widen access and create tokens.
    if (c.req.header('authorization') || c.req.header('x-api-key')) {
      throw new AppError(403, 'CREDENTIAL_NOT_ALLOWED', {
        en: 'Sign-in endpoints accept browser sessions only.',
        zh: '登录接口只接受浏览器会话。',
      });
    }
    return ctx.auth.handler(c.req.raw);
  });
  app.route('/api/v1', createApi(ctx));
  app.route('/', skillRoutes(ctx, ctx.skillRoot));
  app.route('/api/cron', cronRoutes(ctx));
  app.route('/mcp', mcpRoutes(ctx));
  app.get('/theme.css', async (c) => {
    const principal = await getPrincipal(ctx, c.req.raw.headers).catch(() => null);
    return themeStylesheet(
      ctx,
      principal?.via === 'web' ? principal.user.id : null,
      c.req.header('if-none-match') ?? null,
    );
  });
  app.get('/open/:id', (c) => openArtifact(ctx, c, 'open'));
  app.get('/embed/:id', (c) => openArtifact(ctx, c, 'embed'));
  app.get('/privacy', (c) => servePrivacy(ctx, c));
  app.get('/help', (c) => serveHelp(ctx, c, ''));
  app.get('/help/', (c) => c.redirect('/help', 301));
  app.get('/help/:page{[a-z-]+}', (c) => serveHelp(ctx, c, c.req.param('page')));
  for (const path of WEB_PATHS) {
    app.get(path, (c) => c.html(webShell(ctx, c.get('locale')), 200, { 'Cache-Control': 'no-cache' }));
  }
  app.notFound((c) => c.text('Not found', 404));
  return app;
}
