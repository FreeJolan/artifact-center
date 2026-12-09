// Test harness: a real app on a fresh Postgres database and a temporary local blob store, with sign-in through
// captured magic-link emails and the CLI device flow.
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseHandle } from '@artifact-center/db';
import { createTestDatabase } from '@artifact-center/db/testing';
import { createApp, createAppContext } from './app';
import { loadConfig } from './config';
import type { AppContext } from './context';
import type { EmailMessage } from './lib/email';
import { timingFor } from './lib/timing';

export const APP = 'http://localhost:8787';
export const FILES = 'localhost:8787';

export interface Harness {
  ctx: AppContext;
  app: ReturnType<typeof createApp>;
  appUrl: string;
  emails: EmailMessage[];
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  advance: (ms: number) => void;
  /** Waits for the work deferred after responses (emails, webhooks). */
  settle: () => Promise<void>;
  close: () => Promise<void>;
}

export async function createHarness(
  env: Record<string, string> = {},
  overrides: { skillRoot?: string | null } = {},
): Promise<Harness> {
  const handle: DatabaseHandle = await createTestDatabase({ onQueryStart: () => timingFor('db') });
  const dir = await mkdtemp(join(tmpdir(), 'artifact-center-test-'));
  const config = loadConfig({
    APP_URL: APP,
    FILES_DOMAIN: FILES,
    DATABASE_URL: 'postgres://unused',
    AUTH_SECRET: 'test-auth-secret-0123456789abcdefghij',
    CONTENT_TOKEN_SECRET: 'test-content-secret-0123456789abcdefgh',
    STORAGE: 'local',
    STORAGE_DIR: dir,
    RESEND_API_KEY: 're_test',
    EMAIL_FROM: 'Artifact Center <noreply@example.com>',
    ADMIN_EMAILS: 'admin@example.com',
    SIGNUP_ALLOWED_DOMAINS: 'team.example',
    CRON_SECRET: 'cron-secret',
    ...env,
  });
  const emails: EmailMessage[] = [];
  let offset = 0;
  const deferred: Promise<unknown>[] = [];
  const ctx = createAppContext(config, {
    db: handle.db,
    sendEmail: async (message) => {
      emails.push(message);
    },
    now: () => new Date(Date.now() + offset),
    version: '0.1.0',
    skillRoot: overrides.skillRoot ?? null,
    defer: (task) => {
      deferred.push(task.catch((error) => console.error('[background]', error)));
    },
  });
  const app = createApp(ctx);
  return {
    ctx,
    app,
    appUrl: config.appUrl,
    emails,
    fetch: async (url, init) => app.request(url, init),
    advance: (ms) => {
      offset += ms;
    },
    settle: async () => {
      while (deferred.length) await Promise.all(deferred.splice(0));
    },
    close: async () => {
      await handle.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export function cookieFrom(response: Response, name: string): string | null {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const index = pair!.indexOf('=');
    if (pair!.slice(0, index) === name) return pair!.slice(index + 1);
  }
  return null;
}

/** Signs in through a magic link and returns the session cookie header value. */
export async function signIn(h: Harness, email: string): Promise<string> {
  const before = h.emails.length;
  const start = await h.fetch(`${h.appUrl}/api/auth/sign-in/magic-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: h.appUrl },
    body: JSON.stringify({ email, callbackURL: '/' }),
  });
  if (!start.ok) throw new Error(`magic link request failed: ${start.status} ${await start.text()}`);
  // Other emails (notifications) may arrive at the same time: take the sign-in link sent to this address.
  const message = h.emails.slice(before).find((m) => m.to === email.toLowerCase() && /magic-link\/verify/.test(m.text));
  if (!message) throw new Error(`no sign-in email was sent to ${email}`);
  const link = /https?:\/\/\S+magic-link\/verify\S+/.exec(message.text)?.[0];
  if (!link) throw new Error('no link in the sign-in email');
  const verified = await h.fetch(link);
  // On https the cookie carries the __Secure- prefix.
  const name = h.appUrl.startsWith('https:') ? '__Secure-ac.session_token' : 'ac.session_token';
  const token = cookieFrom(verified, name);
  if (!token)
    throw new Error(`sign-in did not set a session cookie (${verified.status} ${verified.headers.get('location')})`);
  return `${name}=${token}`;
}

/** Runs the CLI device flow, approving it in the browser session, and returns the bearer token. */
export async function cliToken(h: Harness, webCookie: string): Promise<string> {
  const started = await h.fetch(`${h.appUrl}/api/v1/cli/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostname: 'test-host', clientVersion: '0.1.0' }),
  });
  const { deviceCode, userCode } = (await started.json()) as { deviceCode: string; userCode: string };
  await approveDevice(h, webCookie, userCode);
  const poll = await h.fetch(`${h.appUrl}/api/v1/cli/login/poll`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceCode }),
  });
  const body = (await poll.json()) as { token?: string };
  if (!body.token) throw new Error(`device poll did not return a token: ${JSON.stringify(body)}`);
  return body.token;
}

/** Approves a pending CLI sign-in from a signed-in browser session, as the /device page does. */
export async function approveDevice(h: Harness, webCookie: string, userCode: string): Promise<void> {
  const web = { cookie: webCookie, origin: h.appUrl };
  const claim = await h.fetch(`${h.appUrl}/api/auth/device?user_code=${userCode}`, { headers: web });
  if (!claim.ok) throw new Error(`device claim failed: ${claim.status} ${await claim.text()}`);
  const approve = await h.fetch(`${h.appUrl}/api/auth/device/approve`, {
    method: 'POST',
    headers: { ...web, 'content-type': 'application/json' },
    body: JSON.stringify({ userCode }),
  });
  if (!approve.ok) throw new Error(`device approve failed: ${approve.status} ${await approve.text()}`);
}

export const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export interface PublishOptions {
  kind?: 'site' | 'file';
  artifactId?: string;
  title?: string;
  explicitTitle?: boolean;
  visibility?: 'private' | 'link';
  shares?: string[];
  routing?: 'static' | 'spa';
  allowSecrets?: boolean;
  force?: boolean;
  team?: string;
  description?: string;
  tags?: string[] | string;
  lang?: string;
}

export interface PublishOutcome {
  status: number;
  body: any;
  uploadId?: string;
}

/** Publishes files the way the CLI does: create the upload, upload what the plan asks for, complete. */
export async function publish(
  h: Harness,
  token: string,
  files: Record<string, string | Buffer>,
  options: PublishOptions = {},
): Promise<PublishOutcome> {
  const auth = { authorization: `Bearer ${token}` };
  const manifest = Object.entries(files).map(([path, content]) => {
    const data = Buffer.from(content);
    return { path, size: data.length, sha256: sha256(data) };
  });
  const created = await h.fetch(`${h.appUrl}/api/v1/uploads`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: options.kind ?? 'site', files: manifest, ...options }),
  });
  const plan = (await created.json()) as Record<string, any>;
  if (!created.ok || !plan.uploadId) return { status: created.status, body: plan };
  const bySha = new Map(Object.values(files).map((content) => [sha256(Buffer.from(content)), Buffer.from(content)]));
  for (const item of plan.plan as any[]) {
    // Presigned storage URLs are real HTTP; the app's own upload endpoint (local storage) is called in process.
    const send = item.url.startsWith(h.appUrl) ? h.fetch : fetch;
    const put = await send(item.url, {
      method: 'PUT',
      headers: { ...item.headers, ...(item.authenticate ? auth : {}) },
      body: bySha.get(item.sha256),
    });
    if (!put.ok) return { status: put.status, body: (await put.json()) as unknown };
  }
  const completed = await h.fetch(`${h.appUrl}/api/v1/uploads/${plan.uploadId}/complete`, {
    method: 'POST',
    headers: auth,
  });
  return {
    status: completed.status,
    body: (await completed.json()) as Record<string, any>,
    uploadId: plan.uploadId as string,
  };
}

export function contentUrl(id: string, path = '/', version?: number): string {
  return `http://${version ? `${id}-v${version}` : id}.${FILES}${path}`;
}

export const navigate = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' };

/** Opens a private artifact the way a browser does, following the platform's redirects. Returns the content cookie. */
export async function openPrivate(
  h: Harness,
  webCookie: string,
  id: string,
  version?: number,
): Promise<string | Response> {
  const first = await h.fetch(contentUrl(id, '/', version), { headers: navigate });
  if (first.status !== 302) return first;
  const open = await h.fetch(first.headers.get('location')!, { headers: { cookie: webCookie } });
  if (open.status !== 302) return open;
  const auth = await h.fetch(open.headers.get('location')!, { headers: navigate });
  const cookie = cookieFrom(auth, '__Host-ac_content');
  if (!cookie) return auth;
  return `__Host-ac_content=${cookie}`;
}
