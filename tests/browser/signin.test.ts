// Signing in from the sign-in page with an OpenID Connect provider (a mock provider on this machine).
import { OAuth2Server } from 'oauth2-mock-server';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BrowserServer, startBrowserServer } from './server';

let idp: OAuth2Server;
let s: BrowserServer;

beforeAll(async () => {
  idp = new OAuth2Server();
  await idp.issuer.keys.generate('RS256');
  await idp.start(0, '127.0.0.1');
  // Advertise the address the provider listens on (it would say localhost, which may resolve to ::1).
  idp.issuer.url = `http://127.0.0.1:${idp.address().port}`;
  const claims = { sub: 'sso-dana', email: 'dana@team.example', email_verified: true, name: 'Dana' };
  idp.service.on('beforeTokenSigning', (token) => Object.assign(token.payload, claims));
  idp.service.on('beforeUserinfo', (response) => {
    response.body = { ...claims };
  });
  s = await startBrowserServer({
    OIDC_ISSUER: idp.issuer.url!,
    OIDC_CLIENT_ID: 'artifact-center',
    OIDC_CLIENT_SECRET: 'oidc-secret',
    OIDC_NAME: 'Test SSO',
  });
});
afterAll(async () => {
  await s?.close();
  await idp?.stop();
});

it('signs in with the single sign-on button', async () => {
  const context = await s.context();
  const page = await context.newPage();
  await page.goto(`${s.appUrl}/login`);
  await page.click('button:has-text("Continue with Test SSO")');
  await page.waitForURL(`${s.appUrl}/`);
  await page.waitForSelector('.list, .empty');
  const me = await page.evaluate(() => fetch('/api/v1/me').then((r) => r.json()));
  expect(me.user).toMatchObject({ email: 'dana@team.example', role: 'member' });
  await context.close();
});

it('links to the privacy policy from the sign-in page and the account menu', async () => {
  const context = await s.context();
  const page = await context.newPage();
  await page.goto(`${s.appUrl}/login`);
  await page.click('a:has-text("Privacy policy")');
  await page.waitForURL(`${s.appUrl}/privacy`);
  expect(await page.textContent('h1')).toBe('Privacy policy');
  expect(await page.textContent('main')).toContain('Test SSO');

  await page.goto(`${s.appUrl}/login`);
  await page.click('button:has-text("Continue with Test SSO")');
  await page.waitForURL(`${s.appUrl}/`);
  await page.click('.account-button');
  await page.click('[role="menuitem"]:has-text("Privacy policy")');
  await page.waitForURL(`${s.appUrl}/privacy`);
  await context.close();
});
