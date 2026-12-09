// Publishing and serving with S3-compatible storage, end to end. Runs when S3_TEST_* point at a bucket: Cloudflare R2
// in CI's main job, RustFS in the storage job (S3_TEST_REGION, S3_TEST_FORCE_PATH_STYLE).
import { describe, expect, it } from 'vitest';
import { cliToken, contentUrl, createHarness, navigate, publish, signIn } from './testing';

const env = {
  S3_ENDPOINT: process.env.S3_TEST_ENDPOINT ?? '',
  S3_BUCKET: process.env.S3_TEST_BUCKET ?? '',
  S3_ACCESS_KEY_ID: process.env.S3_TEST_ACCESS_KEY_ID ?? '',
  S3_SECRET_ACCESS_KEY: process.env.S3_TEST_SECRET_ACCESS_KEY ?? '',
};
const enabled = Object.values(env).every(Boolean);

describe.runIf(enabled)('S3-compatible storage', () => {
  it('uploads through presigned URLs, serves pages from storage and hands files out by presigned URL', async () => {
    const h = await createHarness({
      ...env,
      STORAGE: 's3',
      S3_REGION: process.env.S3_TEST_REGION || 'auto',
      S3_FORCE_PATH_STYLE: process.env.S3_TEST_FORCE_PATH_STYLE ?? 'false',
      BLOB_CACHE_MB: '0',
    });
    try {
      const token = await cliToken(h, await signIn(h, 'storage@team.example'));
      const marker = `s3-${Date.now()}`;
      const site = await publish(
        h,
        token,
        { 'index.html': `<!doctype html><title>S3</title><p>${marker}</p>`, 'data.json': '{"ok":true}' },
        { visibility: 'link' },
      );
      expect(site.status).toBe(200);
      const page = await h.fetch(contentUrl(site.body.artifactId, '/'), { headers: navigate });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain(marker);
      const range = await h.fetch(contentUrl(site.body.artifactId, '/data.json'), { headers: { range: 'bytes=1-4' } });
      expect(range.status).toBe(206);
      expect(await range.text()).toBe('"ok"');

      const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(marker), Buffer.from('\n%%EOF\n')]);
      const file = await publish(h, token, { 'report.pdf': pdf }, { kind: 'file', visibility: 'link' });
      expect(file.status).toBe(200);
      const redirect = await h.fetch(contentUrl(file.body.artifactId, '/report.pdf'), { headers: navigate });
      expect(redirect.status).toBe(302);
      const download = await fetch(redirect.headers.get('location')!);
      expect(download.status).toBe(200);
      expect(download.headers.get('content-type')).toBe('application/pdf');
      expect(Buffer.from(await download.arrayBuffer()).equals(pdf)).toBe(true);
    } finally {
      await h.close();
    }
  });

  it.runIf(Boolean(process.env.S3_TEST_TEAM_BUCKET))('stores a team’s content in its own bucket', async () => {
    const h = await createHarness({
      ...env,
      STORAGE: 's3',
      S3_REGION: process.env.S3_TEST_REGION || 'auto',
      S3_FORCE_PATH_STYLE: process.env.S3_TEST_FORCE_PATH_STYLE ?? 'false',
      BLOB_CACHE_MB: '0',
    });
    try {
      const admin = await signIn(h, 'admin@example.com');
      const member = await signIn(h, 'team-storage@team.example');
      const token = await cliToken(h, member);
      const call = async (cookie: string, method: string, path: string, body: unknown) =>
        (await (
          await h.fetch(`${h.appUrl}/api/v1${path}`, {
            method,
            headers: { cookie, origin: h.appUrl, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        ).json()) as any;
      const registered = await call(admin, 'POST', '/admin/buckets', {
        name: 'Team bucket',
        endpoint: env.S3_ENDPOINT,
        region: process.env.S3_TEST_REGION || 'auto',
        bucket: process.env.S3_TEST_TEAM_BUCKET,
        forcePathStyle: process.env.S3_TEST_FORCE_PATH_STYLE === 'true',
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      });
      expect(registered.ok).toBe(true);
      await call(member, 'POST', '/teams', { slug: 'storage-team', name: 'Storage team' });
      await call(admin, 'PATCH', '/admin/teams/storage-team', { bucket: registered.buckets[0].id });
      const marker = `team-bucket-${Date.now()}`;
      const site = await publish(
        h,
        token,
        { 'index.html': `<!doctype html><p>${marker}</p>` },
        { team: 'storage-team', visibility: 'link' },
      );
      expect(site.status).toBe(200);
      const page = await h.fetch(contentUrl(site.body.artifactId, '/'), { headers: navigate });
      expect(await page.text()).toContain(marker);
    } finally {
      await h.close();
    }
  });
});
