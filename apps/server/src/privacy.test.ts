// The privacy policy at /privacy: generated from the configuration, or the operator's own.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config';
import { privacyPage } from './platform/privacy';
import { createHarness, type Harness, signIn } from './testing';

let h: Harness;

beforeAll(async () => {
  h = await createHarness({
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    PRIVACY_CONTACT: 'privacy@example.com',
    ACCESS_LOG_DAYS: '30',
  });
});
afterAll(async () => {
  await h?.close();
});

async function page(query = '', headers: Record<string, string> = {}) {
  const response = await h.fetch(`${h.appUrl}/privacy${query}`, { headers });
  return { response, html: await response.text() };
}

describe('the privacy policy', () => {
  it('describes this instance, in English by default, as a page without scripts', async () => {
    const { response, html } = await page();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).not.toContain('<script');
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<h1>Privacy policy</h1>');
    expect(html).toContain(h.ctx.config.appHost);
    // Sign-in methods and providers from the configuration.
    expect(html).toContain('Google and a link sent to your email address');
    expect(html).toContain('<strong>Resend</strong>');
    expect(html).toContain('<strong>The server’s own disk</strong>');
    // Google's section, with the Limited Use statement.
    expect(html).toContain('<h2>Signing in with Google</h2>');
    expect(html).toContain('Limited Use');
    // Retention from the configuration and the instance settings.
    expect(html).toContain('Records of who opened what: 30 days.');
    expect(html).toContain('until you or an administrator empties it');
    // The contact, as a link; links are escaped and only http(s), mailto or same-site.
    expect(html).toContain('<a href="mailto:privacy@example.com">privacy@example.com</a>');
    expect(html).toMatch(/<a href="\?lang=zh" lang="zh"/);
  });

  it('follows the chosen language', async () => {
    for (const [query, headers] of [
      ['?lang=zh', {}],
      ['', { 'accept-language': 'zh-CN,zh;q=0.9' }],
      ['', { cookie: 'artc_lang=zh' }],
    ] as const) {
      const { html } = await page(query, headers);
      expect(html).toContain('<html lang="zh">');
      expect(html).toContain('<h1>隐私政策</h1>');
      expect(html).toContain('谁打开了什么的记录：30 天。');
    }
    expect((await page('?lang=en', { cookie: 'artc_lang=zh' })).html).toContain('<html lang="en">');
  });

  it('follows the trash setting', async () => {
    const admin = await signIn(h, 'admin@example.com');
    const set = async (trashDays: number | null) =>
      h.fetch(`${h.appUrl}/api/v1/admin/settings`, {
        method: 'PUT',
        headers: {
          cookie: admin,
          origin: h.appUrl,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ trashDays }),
      });
    expect((await set(14)).ok).toBe(true);
    expect((await page()).html).toContain('Deleted artifacts stay in the trash for 14 days');
    await set(null);
  });

  it('names the providers it can tell, and leaves out Google when it is not used', async () => {
    const config = {
      ...h.ctx.config,
      google: null,
      databaseUrl: 'postgres://user:secret@ep-quiet-1.ap-southeast-1.aws.neon.tech/db',
      storage: {
        kind: 's3' as const,
        endpoint: 'https://0123.r2.cloudflarestorage.com',
        region: 'auto',
        bucket: 'b',
        accessKeyId: 'k',
        secretAccessKey: 's',
        forcePathStyle: false,
        publicOrigin: 'https://b.0123.r2.cloudflarestorage.com',
      },
      privacy: { policyUrl: null, contact: null, hosting: 'Vercel' },
    };
    const html = await privacyPage({ ...h.ctx, config }, 'en');
    for (const name of ['Vercel', 'Neon', 'Cloudflare R2', 'Resend'])
      expect(html).toContain(`<strong>${name}</strong>`);
    expect(html).not.toContain('secret');
    expect(html).not.toContain('Signing in with Google');
    expect(html).toContain(
      'contact the administrators of this instance, for example the person or team who invited you',
    );

    const other = await privacyPage(
      {
        ...h.ctx,
        config: { ...config, storage: { ...config.storage, endpoint: 'https://minio.internal:9000' } },
      },
      'en',
    );
    expect(other).toContain('<strong>S3-compatible object storage</strong>');
    expect(other).not.toContain('minio.internal');
  });
});

describe('an operator’s own policy', () => {
  it('replaces the built-in one', async () => {
    const own = await createHarness({ PRIVACY_POLICY_URL: 'https://example.org/privacy' });
    try {
      const response = await own.fetch(`${own.appUrl}/privacy`, { redirect: 'manual' });
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('https://example.org/privacy');
    } finally {
      await own.close();
    }
  });

  it('and the contact are checked at startup', () => {
    const base = {
      APP_URL: 'https://app.example.com',
      FILES_DOMAIN: 'example-content.com',
      DATABASE_URL: 'postgres://unused',
      AUTH_SECRET: 'a'.repeat(32),
      CONTENT_TOKEN_SECRET: 'b'.repeat(32),
      STORAGE: 'local',
      STORAGE_DIR: '/tmp',
      RESEND_API_KEY: 're_test',
      EMAIL_FROM: 'x@example.com',
      ADMIN_EMAILS: 'admin@example.com',
    };
    expect(loadConfig({ ...base, PRIVACY_CONTACT: 'https://example.org/contact', VERCEL: '1' }).privacy).toEqual({
      policyUrl: null,
      contact: { kind: 'url', value: 'https://example.org/contact' },
      hosting: 'Vercel',
    });
    expect(() => loadConfig({ ...base, PRIVACY_CONTACT: 'nobody' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, PRIVACY_POLICY_URL: 'javascript:alert(1)' })).toThrow(/PRIVACY_POLICY_URL/);
  });
});
