// A real HTTPS server around the test harness, for tests that drive a browser. Like a production instance, it uses
// two registrable domains: the platform on https://artifact-center.test and artifacts on
// https://<id>.artifact-center-content.test. A self-signed certificate covers both, and a small proxy sends the
// browser's connections for these names to this server, so no DNS or hosts-file changes are needed.
// The engine comes from BROWSER (chromium, firefox or webkit; chromium by default).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import {
  type Browser,
  type BrowserContext,
  type BrowserType,
  chromium,
  firefox,
  type LaunchOptions,
  webkit,
} from 'playwright';
import {
  cliToken,
  createHarness,
  type Harness,
  type PublishOptions,
  publish,
  signIn,
} from '../../apps/server/src/testing';

const PUBLIC_DIR = join(import.meta.dirname, '../../apps/server/public');
export const APP_HOST = 'artifact-center.test';
export const CONTENT_DOMAIN = 'artifact-center-content.test';
export const ENGINE = (process.env.BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit';
const ENGINES: Record<typeof ENGINE, BrowserType> = { chromium, firefox, webkit };

export interface BrowserServer {
  h: Harness;
  appUrl: string;
  browser: Browser;
  /** A browser context signed in as the owner of everything published through `publish`. */
  owner: BrowserContext;
  /** The owner's CLI token. */
  token: string;
  publish: (files: Record<string, string | Buffer>, options?: PublishOptions) => Promise<string>;
  contentUrl: (id: string, path?: string, version?: number) => string;
  /** A new browser context, signed in as `email` when given, in `browser` (the suite's browser by default). */
  context: (email?: string, browser?: Browser) => Promise<BrowserContext>;
  /** Launches another browser of the suite's engine, set up for the test domains. */
  launch: (options?: LaunchOptions) => Promise<Browser>;
  close: () => Promise<void>;
}

function certificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'artifact-center-cert-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-subj',
      `/CN=${APP_HOST}`,
      '-addext',
      `subjectAltName=DNS:${APP_HOST},DNS:${CONTENT_DOMAIN},DNS:*.${CONTENT_DOMAIN}`,
      '-keyout',
      keyPath,
      '-out',
      certPath,
    ],
    { stdio: 'ignore' },
  );
  const result = { key: readFileSync(keyPath), cert: readFileSync(certPath) };
  rmSync(dir, { recursive: true, force: true });
  return result;
}

function isTestHost(host: string): boolean {
  return host === APP_HOST || host === CONTENT_DOMAIN || host.endsWith(`.${CONTENT_DOMAIN}`);
}

/** An HTTP proxy that tunnels connections for the test hosts to the local server and refuses everything else. */
async function startProxy(targetPort: number): Promise<{ port: number; close: () => Promise<void> }> {
  const proxy = createHttpServer((_req, res) => res.writeHead(403).end());
  // Tunnels leave the HTTP server's own connection tracking, so close() would wait for them forever.
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  };
  proxy.on('connection', track);
  proxy.on('connect', (req, client, head) => {
    const host = (req.url ?? '').replace(/:\d+$/, '');
    if (!isTestHost(host)) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = connect(targetPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    track(upstream);
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return {
    port: (proxy.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        proxy.close(() => resolve());
      }),
  };
}

async function listen(app: Hono): Promise<{ port: number; close: () => Promise<void> }> {
  const tls = certificate();
  const sockets = new Set<Socket>();
  return new Promise((resolve) => {
    const server = serve(
      { fetch: app.fetch, port: 0, hostname: '127.0.0.1', createServer: createHttpsServer, serverOptions: tls },
      (info: AddressInfo) => {
        resolve({
          port: info.port,
          close: () =>
            new Promise((done) => {
              for (const socket of sockets) socket.destroy();
              server.close(() => done());
            }),
        });
      },
    );
    server.on('connection', (socket: Socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
  });
}

export async function startBrowserServer(env: Record<string, string> = {}): Promise<BrowserServer> {
  // The harness needs the address before the server exists, so the server forwards to it once it is created.
  let harness: Harness | null = null;
  const server = new Hono();
  server.use('/_artc/*', serveStatic({ root: PUBLIC_DIR }));
  server.all('*', (c) => harness!.app.fetch(c.req.raw));
  const listener = await listen(server);
  const proxy = await startProxy(listener.port);
  const appUrl = `https://${APP_HOST}`;
  const h = await createHarness({ APP_URL: appUrl, FILES_DOMAIN: CONTENT_DOMAIN, ...env });
  harness = h;

  // Services on this machine (a mock sign-in provider) are reached directly.
  const proxySettings = { server: `http://127.0.0.1:${proxy.port}`, bypass: '127.0.0.1,localhost' };
  // Chromium refuses service workers over an untrusted certificate unless certificate errors are ignored entirely.
  const launch = (options: LaunchOptions = {}) =>
    ENGINES[ENGINE].launch({
      ...options,
      proxy: proxySettings,
      args: [...(options.args ?? []), ...(ENGINE === 'chromium' ? ['--ignore-certificate-errors'] : [])],
    });
  const browser = await launch();
  const newContext = async (email?: string, inBrowser: Browser = browser) => {
    const context = await inBrowser.newContext({ ignoreHTTPSErrors: true, proxy: proxySettings, locale: 'en-US' });
    if (email) {
      const session = await signIn(h, email);
      const index = session.indexOf('=');
      await context.addCookies([
        {
          name: session.slice(0, index),
          value: session.slice(index + 1),
          url: appUrl,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
        },
      ]);
    }
    return context;
  };

  const email = 'owner@team.example';
  const token = await cliToken(h, await signIn(h, email));
  const owner = await newContext(email);

  return {
    h,
    appUrl,
    browser,
    owner,
    token,
    publish: async (files, options = {}) => {
      const result = await publish(h, token, files, options);
      if (result.status !== 200) throw new Error(`publish failed: ${result.status} ${JSON.stringify(result.body)}`);
      return result.body.artifactId as string;
    },
    contentUrl: (id, path = '/', version) => `https://${version ? `${id}-v${version}` : id}.${CONTENT_DOMAIN}${path}`,
    context: newContext,
    launch,
    close: async () => {
      await browser.close();
      await proxy.close();
      await listener.close();
      await h.close();
    },
  };
}
