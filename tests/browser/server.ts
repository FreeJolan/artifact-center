// A real HTTP server around the test harness, for tests that drive a browser. Artifacts are served from
// <id>.localhost:<port>, which browsers resolve to this machine.
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { type Browser, type BrowserContext, chromium } from 'playwright';
import {
  cliToken,
  createHarness,
  type Harness,
  type PublishOptions,
  publish,
  signIn,
} from '../../apps/server/src/testing';

const PUBLIC_DIR = join(import.meta.dirname, '../../apps/server/public');

export interface BrowserServer {
  h: Harness;
  appUrl: string;
  browser: Browser;
  /** A browser context signed in as the owner of everything published through `publish`. */
  owner: BrowserContext;
  publish: (files: Record<string, string | Buffer>, options?: PublishOptions) => Promise<string>;
  contentUrl: (id: string, path?: string) => string;
  close: () => Promise<void>;
}

async function listen(app: Hono): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: 0 }, (info: AddressInfo) => {
      resolve({ port: info.port, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

export async function startBrowserServer(): Promise<BrowserServer> {
  // The harness needs the address before the server exists, so the server forwards to it once it is created.
  let harness: Harness | null = null;
  const server = new Hono();
  server.use('/_artc/*', serveStatic({ root: PUBLIC_DIR }));
  server.all('*', (c) => harness!.app.fetch(c.req.raw));
  const { port, close } = await listen(server);
  const appUrl = `http://localhost:${port}`;
  const h = await createHarness({ APP_URL: appUrl, FILES_DOMAIN: `localhost:${port}` });
  harness = h;

  const email = 'owner@team.example';
  const session = await signIn(h, email);
  const token = await cliToken(h, session);
  const browser = await chromium.launch();
  const owner = await browser.newContext();
  await owner.addCookies([
    { name: 'ac.session_token', value: session.split('=')[1]!, url: appUrl, httpOnly: true, sameSite: 'Lax' },
  ]);

  return {
    h,
    appUrl,
    browser,
    owner,
    publish: async (files, options = {}) => {
      const result = await publish(h, token, files, options);
      if (result.status !== 200) throw new Error(`publish failed: ${result.status} ${JSON.stringify(result.body)}`);
      return result.body.artifactId as string;
    },
    contentUrl: (id, path = '/') => `http://${id}.localhost:${port}${path}`,
    close: async () => {
      await browser.close();
      await close();
      await h.close();
    },
  };
}
