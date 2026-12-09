// Local development server: `pnpm dev`.
// Starts an embedded Postgres under .data/, runs migrations, stores blobs under .data/blobs, prints sign-in links
// instead of emailing them, and serves the web app's static files like the Vercel CDN does.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase, runMigrations } from '@artifact-center/db';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import EmbeddedPostgres from 'embedded-postgres';
import { Hono } from 'hono';
import { createApp, createAppContext } from '../apps/server/src/app';
import { loadConfig } from '../apps/server/src/config';
import { recordTiming } from '../apps/server/src/lib/timing';

const root = join(import.meta.dirname, '..');
const data = join(root, '.data');
const port = Number(process.env.PORT ?? 8787);
const pgPort = Number(process.env.DEV_PG_PORT ?? 54329);

mkdirSync(data, { recursive: true });
const pgDir = join(data, 'pg');
const postgres = new EmbeddedPostgres({
  databaseDir: pgDir,
  user: 'postgres',
  password: 'postgres',
  port: pgPort,
  persistent: true,
  onLog: () => {},
});
if (!existsSync(join(pgDir, 'PG_VERSION'))) await postgres.initialise();
await postgres.start();

const env = {
  APP_URL: `http://localhost:${port}`,
  FILES_DOMAIN: `localhost:${port}`,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${pgPort}/postgres`,
  AUTH_SECRET: 'dev-auth-secret-not-for-production-0123',
  CONTENT_TOKEN_SECRET: 'dev-content-secret-not-for-production-01',
  STORAGE: 'local',
  STORAGE_DIR: join(data, 'blobs'),
  RESEND_API_KEY: 'dev',
  EMAIL_FROM: 'Artifact Center <dev@localhost>',
  ADMIN_EMAILS: 'admin@example.com',
  SIGNUP_ALLOWED_DOMAINS: 'example.com',
  CRON_SECRET: 'dev',
  ...process.env,
};
const config = loadConfig(env);
const handle = createDatabase(config.databaseUrl, { onQuery: (ms) => recordTiming('db', ms) });
await runMigrations(handle.db);
const ctx = createAppContext(config, {
  db: handle.db,
  sendEmail: async (message) => {
    const link = /https?:\/\/\S+/.exec(message.text)?.[0];
    console.log(`\n✉  Sign-in link for ${message.to}:\n   ${link}\n`);
  },
});

const server = new Hono();
server.use(
  '/_artc/*',
  serveStatic({ root: join(root, 'apps/server/public'), onFound: (_path, c) => c.header('Cache-Control', 'no-cache') }),
);
server.route('/', createApp(ctx));
serve({ fetch: server.fetch, port }, () => {
  console.log(`Artifact Center is running at ${config.appUrl}`);
  console.log('Sign in with any address @example.com (admin: admin@example.com); links are printed here.');
});

const stop = async () => {
  await handle.close();
  await postgres.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
