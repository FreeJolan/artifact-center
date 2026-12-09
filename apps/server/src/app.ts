import { isHost, parseContentHost } from '@artifact-center/core';
import { createDatabase, type Database } from '@artifact-center/db';
import { type BlobStore, cachingStore, LocalBlobStore, S3BlobStore } from '@artifact-center/storage';
import { Hono } from 'hono';
import { createAuth } from './auth/auth';
import type { Config } from './config';
import type { AppContext } from './context';
import { createGateway } from './gateway/gateway';
import { type EmailSender, resendSender } from './lib/email';
import { hostOf } from './lib/http';
import { serverTiming, timedStore, timingFor } from './lib/timing';
import { createPlatform } from './platform/platform';
import { defaultSkillRoot } from './platform/skill';
import { VERSION } from './version';

export interface ContextOverrides {
  db?: Database;
  store?: BlobStore;
  sendEmail?: EmailSender | null;
  now?: () => Date;
  version?: string;
  skillRoot?: string | null;
  defer?: (task: Promise<unknown>) => void;
}

export function createStore(config: Config): BlobStore {
  if (config.storage.kind === 'local') return new LocalBlobStore(config.storage.directory);
  const { endpoint, region, bucket, accessKeyId, secretAccessKey, forcePathStyle } = config.storage;
  return new S3BlobStore({ endpoint, region, bucket, accessKeyId, secretAccessKey, forcePathStyle });
}

/** Small files are kept in memory: blobs never change, so the cache is always correct (see cachingStore). */
function withCache(config: Config, store: BlobStore): BlobStore {
  if (config.blobCacheBytes === 0) return store;
  return cachingStore(store, { maxBytes: config.blobCacheBytes, maxObjectBytes: Math.min(MiB, config.blobCacheBytes) });
}

const MiB = 1024 * 1024;

export function createAppContext(
  config: Config,
  overrides: ContextOverrides = {},
): AppContext & { close?: () => Promise<void> } {
  let close: (() => Promise<void>) | undefined;
  let db = overrides.db;
  if (!db) {
    const handle = createDatabase(config.databaseUrl, { onQueryStart: () => timingFor('db') });
    db = handle.db;
    close = handle.close;
  }
  const sendEmail =
    overrides.sendEmail !== undefined ? overrides.sendEmail : config.email ? resendSender(config.email) : null;
  return {
    config,
    db,
    store: withCache(config, timedStore(overrides.store ?? createStore(config))),
    auth: createAuth({ config, db, sendEmail }),
    sendEmail,
    now: overrides.now ?? (() => new Date()),
    version: overrides.version ?? VERSION,
    skillRoot: overrides.skillRoot !== undefined ? overrides.skillRoot : defaultSkillRoot(),
    defer:
      overrides.defer ??
      ((task) => {
        task.catch((error) => console.error('[background]', error));
      }),
    close,
  };
}

/**
 * One application for both origins: requests for the platform host go to the platform, requests for
 * `<id>.<content domain>` go to the content gateway, and anything else is refused.
 */
export function createApp(ctx: AppContext) {
  const platform = createPlatform(ctx);
  const gateway = createGateway(ctx);
  const app = new Hono();
  app.use('*', serverTiming());
  app.all('*', (c) => {
    const host = hostOf(c.req.raw);
    if (isHost(host, ctx.config.appHost)) return platform.fetch(c.req.raw, c.env);
    // A reverse proxy asks which custom domains may get certificates over its own network (Host: artifact-center:8787).
    if (ctx.config.customDomains && new URL(c.req.url).pathname === '/api/v1/domains/allowed') {
      return platform.fetch(c.req.raw, c.env);
    }
    if (parseContentHost(host, ctx.config.filesDomain)) return gateway.fetch(c.req.raw, c.env);
    // Any other host may be a custom domain of a public artifact (the gateway looks it up).
    if (ctx.config.customDomains) return gateway.fetch(c.req.raw, c.env);
    return c.text('Unknown host', 404);
  });
  return app;
}
