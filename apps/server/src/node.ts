// Entry point for Docker and other long-running Node.js servers.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS_DIR, runMigrations } from '@artifact-center/db';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { createApp, createAppContext } from './app';
import { loadConfig } from './config';
import { runHourlyCleanup } from './platform/api';

const here = dirname(fileURLToPath(import.meta.url));

function firstExisting(...paths: (string | undefined)[]): string | undefined {
  return paths.find((path): path is string => Boolean(path) && existsSync(path!));
}

async function main() {
  const config = loadConfig();
  const ctx = createAppContext(config);

  if (process.env.MIGRATE_ON_START !== 'false') {
    const folder = firstExisting(process.env.MIGRATIONS_DIR, join(here, 'migrations'), MIGRATIONS_DIR);
    if (!folder) throw new Error('Cannot find the database migrations. Set MIGRATIONS_DIR.');
    await runMigrations(ctx.db, folder);
    console.log('Database migrations are up to date.');
  }

  const publicDir = firstExisting(process.env.PUBLIC_DIR, join(here, 'public'), resolve(here, '../public'));
  const server = new Hono();
  // Health checks from the container runtime arrive with an IP address as the host, so answer them on any host.
  server.get('/healthz', (c) => c.json({ ok: true, version: ctx.version }));
  // Like the Vercel CDN, serve the platform's own static files under /_artc/ on every host. Requests that match no file
  // (such as the gateway's /_artc/auth) fall through to the application.
  if (publicDir)
    server.use(
      '/_artc/*',
      serveStatic({ root: publicDir, onFound: (_path, c) => c.header('Cache-Control', 'no-cache') }),
    );
  server.route('/', createApp(ctx));

  const port = Number(process.env.PORT ?? 8787);
  serve({ fetch: server.fetch, port, hostname: process.env.HOST ?? '0.0.0.0' }, (info) => {
    console.log(`Artifact Center ${ctx.version} listening on port ${info.port} (${config.appUrl})`);
  });

  const cleanup = () =>
    runHourlyCleanup(ctx)
      .then((result) => console.log('Hourly cleanup:', JSON.stringify(result)))
      .catch((error) => console.error('Hourly cleanup failed:', error));
  setInterval(cleanup, 60 * 60 * 1000).unref();
  setTimeout(cleanup, 60 * 1000).unref();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
