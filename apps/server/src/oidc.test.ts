// Sign-in through an OpenID Connect provider, end to end against a mock provider (discovery, authorization, token
// and userinfo endpoints), and the GitHub and Google redirects.
import { account } from '@artifact-center/db';
import { eq } from 'drizzle-orm';
import { OAuth2Server } from 'oauth2-mock-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom, createHarness, type Harness, signIn } from './testing';

let idp: OAuth2Server;
let h: Harness;
let claims: Record<string, unknown> = {};

beforeAll(async () => {
  idp = new OAuth2Server();
  await idp.issuer.keys.generate('RS256');
  await idp.start(0, '127.0.0.1');
  // The provider answers for whoever the test says is signing in.
  idp.service.on('beforeTokenSigning', (token) => Object.assign(token.payload, claims));
  idp.service.on('beforeUserinfo', (response) => {
    response.body = { ...claims };
  });
  h = await createHarness({
    OIDC_ISSUER: idp.issuer.url!,
    OIDC_CLIENT_ID: 'artifact-center',
    OIDC_CLIENT_SECRET: 'oidc-secret',
    OIDC_NAME: 'Test SSO',
    GITHUB_CLIENT_ID: 'github-client',
    GITHUB_CLIENT_SECRET: 'github-secret',
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'google-secret',
  });
});
afterAll(async () => {
  await h?.close();
  await idp?.stop();
});

const SESSION = 'ac.session_token';

async function oidcSignIn(email: string, verified = true) {
  claims = { sub: `sub-${email}`, email, email_verified: verified, name: email.split('@')[0] };
  // The same request the sign-in page sends.
  const start = await h.fetch(`${h.appUrl}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: h.appUrl },
    body: JSON.stringify({ provider: 'oidc', callbackURL: '/', errorCallbackURL: '/login?failed=1' }),
  });
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const cookie = start.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
  // The browser would follow this to the provider, which sends it straight back with a code.
  const authorize = await fetch(url, { redirect: 'manual' });
  const callback = authorize.headers.get('location')!;
  expect(callback.startsWith(`${h.appUrl}/api/auth/callback/oidc?`)).toBe(true);
  const done = await h.fetch(callback, { headers: { cookie } });
  return { location: done.headers.get('location') ?? '', session: cookieFrom(done, SESSION) };
}

async function me(session: string) {
  const response = await h.fetch(`${h.appUrl}/api/v1/me`, { headers: { cookie: `${SESSION}=${session}` } });
  return ((await response.json()) as any).user;
}

describe('OpenID Connect sign-in', () => {
  it('signs in allowlisted people with their role', async () => {
    const member = await oidcSignIn('alice@team.example');
    expect(member.location).toBe('/');
    expect(member.session).toBeTruthy();
    expect(await me(member.session!)).toMatchObject({ email: 'alice@team.example', role: 'member' });

    const admin = await oidcSignIn('admin@example.com');
    expect(await me(admin.session!)).toMatchObject({ email: 'admin@example.com', role: 'admin' });
  });

  it('refuses unverified addresses and people who may not sign in', async () => {
    for (const attempt of [await oidcSignIn('bob@team.example', false), await oidcSignIn('eve@elsewhere.example')]) {
      expect(attempt.session).toBeNull();
      expect(attempt.location).toMatch(/^\/login\?failed=1/);
    }
  });

  it('signs in to the same account someone created with an email link', async () => {
    const byEmail = await signIn(h, 'carol@team.example');
    const first = await me(byEmail.split('=')[1]!);
    const byOidc = await oidcSignIn('carol@team.example');
    expect(byOidc.session).toBeTruthy();
    expect((await me(byOidc.session!)).id).toBe(first.id);
  });

  it("keeps the provider's account ID but none of its tokens, on the first sign-in and later ones", async () => {
    for (let i = 0; i < 2; i += 1) expect((await oidcSignIn('dave@team.example')).session).toBeTruthy();
    const rows = await h.ctx.db.select().from(account).where(eq(account.accountId, 'sub-dave@team.example'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ providerId: 'oidc', accessToken: null, refreshToken: null, idToken: null });
  });
});

describe('GitHub and Google sign-in', () => {
  it('lists every configured method', async () => {
    const config = (await (await h.fetch(`${h.appUrl}/api/v1/config`)).json()) as any;
    expect(config.signIn).toMatchObject({ github: true, google: true, email: true, oidc: { name: 'Test SSO' } });
  });

  it.each([
    ['github', 'https://github.com/login/oauth/authorize', 'github-client'],
    ['google', 'https://accounts.google.com/', 'google-client'],
  ])('sends people to %s with this instance as the callback', async (provider, prefix, clientId) => {
    const response = await h.fetch(`${h.appUrl}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: h.appUrl },
      body: JSON.stringify({ provider, callbackURL: '/' }),
    });
    const { url } = (await response.json()) as { url: string };
    expect(url.startsWith(prefix)).toBe(true);
    const query = new URL(url).searchParams;
    expect(query.get('client_id')).toBe(clientId);
    expect(query.get('redirect_uri')).toBe(`${h.appUrl}/api/auth/callback/${provider}`);
    expect(query.get('scope')).toMatch(/email/);
  });
});
