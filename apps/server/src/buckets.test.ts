// Buckets of one's own (design "later", section 5). Buckets are local directories here (the S3 job covers S3).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buckets as bucketsTable } from '@artifact-center/db';
import { type BlobStore, LocalBlobStore } from '@artifact-center/storage';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHourlyCleanup } from './platform/api';
import { decryptSecret, useBucketStoreFactory } from './services/buckets';
import { cliToken, contentUrl, createHarness, type Harness, navigate, publish, sha256, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};
const root = mkdtempSync(join(tmpdir(), 'artifact-center-buckets-'));
const stores = new Map<string, BlobStore>();

beforeAll(async () => {
  useBucketStoreFactory((config) => {
    if (config.bucket === 'broken') {
      return {
        kind: 'local',
        writeVerified: async () => {
          throw new Error('access denied');
        },
      } as unknown as BlobStore;
    }
    let store = stores.get(config.bucket);
    if (!store) {
      store = new LocalBlobStore(join(root, config.bucket));
      stores.set(config.bucket, store);
    }
    return store;
  });
  h = await createHarness();
  for (const [name, email] of [
    ['admin', 'admin@example.com'],
    ['mia', 'mia@team.example'],
  ] as const) {
    web[name] = await signIn(h, email);
    cli[name] = await cliToken(h, web[name]!);
  }
});
afterAll(async () => {
  await h?.close();
});

async function call(who: string, method: string, path: string, body?: unknown) {
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers: {
      cookie: web[who]!,
      origin: h.appUrl,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const settings = { name: 'Research', region: 'auto', bucket: 'research', accessKeyId: 'key', secretAccessKey: 'shh' };

describe('buckets of one’s own', () => {
  let bucketId: string;

  it('are registered by administrators after a check, with the secret encrypted', async () => {
    expect((await call('mia', 'POST', '/admin/buckets', settings)).status).toBe(403);
    expect((await call('admin', 'POST', '/admin/buckets', { ...settings, endpoint: 'ftp://x' })).body.error.code).toBe(
      'INVALID_BUCKET',
    );
    const broken = await call('admin', 'POST', '/admin/buckets', { ...settings, bucket: 'broken' });
    expect(broken.body.error).toMatchObject({ code: 'BUCKET_CHECK_FAILED' });
    expect(broken.body.error.message).toContain('access denied');

    const created = (await call('admin', 'POST', '/admin/buckets', settings)).body.buckets;
    expect(created).toEqual([expect.objectContaining({ name: 'Research', bucket: 'research', teams: [], blobs: 0 })]);
    expect(JSON.stringify(created)).not.toContain('shh');
    bucketId = created[0].id;
    const [row] = await h.ctx.db.select().from(bucketsTable).where(eq(bucketsTable.id, bucketId));
    expect(row!.secretEncrypted).not.toContain('shh');
    expect(decryptSecret(h.ctx, row!.secretEncrypted)).toBe('shh');
  });

  it('hold a team’s new content, served and deduplicated per bucket', async () => {
    await call('mia', 'POST', '/teams', { slug: 'lab', name: 'Lab' });
    expect((await call('admin', 'PATCH', '/admin/teams/lab', { bucket: 'nope' })).body.error.code).toBe(
      'BUCKET_NOT_FOUND',
    );
    await call('admin', 'PATCH', '/admin/teams/lab', { bucket: bucketId });
    expect((await call('admin', 'GET', '/admin/teams')).body.teams[0]).toMatchObject({ slug: 'lab', bucketId });

    const page = '<!doctype html><title>Lab</title><p>in our own bucket</p>';
    const id = (await publish(h, cli.mia!, { 'index.html': page }, { team: 'lab', visibility: 'link' })).body
      .artifactId;
    const research = stores.get('research')!;
    const key = `b/${sha256(page)}/`;
    expect(await h.fetch(contentUrl(id, '/'), { headers: navigate }).then((r) => r.text())).toContain(
      'in our own bucket',
    );
    // The bytes are in the team's bucket, and not in the instance's storage.
    const inResearch = await h.ctx.db.execute(
      `SELECT storage_key FROM blobs WHERE bucket_id = '${bucketId}' AND sha256 = '${sha256(page)}'`,
    );
    const storageKey = (inResearch.rows[0] as { storage_key: string }).storage_key;
    expect(storageKey.startsWith(key)).toBe(true);
    expect(await research.head(storageKey)).not.toBeNull();
    expect(await h.ctx.store.head(storageKey)).toBeNull();

    // The same content in a personal artifact goes to the instance's storage: it is uploaded again.
    const personal = await publish(h, cli.mia!, { 'index.html': page });
    expect(personal.body.uploaded.files).toBe(1);
    // Again in the team: already in its bucket.
    const again = await publish(h, cli.mia!, { 'index.html': page }, { team: 'lab' });
    expect(again.body.uploaded.files).toBe(0);

    expect((await call('admin', 'DELETE', `/admin/buckets/${bucketId}`)).body.error.code).toBe('BUCKET_IN_USE');

    // Reclaiming works per bucket.
    for (const artifact of [id, again.body.artifactId]) {
      await call('mia', 'POST', `/artifacts/${artifact}/purge`, { confirm: artifact });
    }
    // The second upload held the blob for a day; then it is marked, and swept a day later.
    h.advance(25 * 3_600_000);
    await runHourlyCleanup(h.ctx);
    h.advance(25 * 3_600_000);
    const cleaned = await runHourlyCleanup(h.ctx);
    h.advance(-50 * 3_600_000);
    expect(cleaned.reclaimed.deleted).toBeGreaterThanOrEqual(1);
    expect(await research.head(storageKey)).toBeNull();
    // The personal copy is still there.
    expect((await h.fetch(contentUrl(personal.body.artifactId, '/'), { headers: navigate })).status).not.toBe(404);
  });

  it('are removed once empty and unassigned, and not while an upload uses them', async () => {
    // An upload to the team's bucket is open.
    const started = await h.fetch(`${h.appUrl}/api/v1/uploads`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cli.mia}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'site',
        team: 'lab',
        files: [{ path: 'index.html', size: 5, sha256: sha256('open!') }],
      }),
    });
    const { uploadId } = (await started.json()) as any;
    await call('admin', 'PATCH', '/admin/teams/lab', { bucket: null });
    expect((await call('admin', 'DELETE', `/admin/buckets/${bucketId}`)).body.error.code).toBe('BUCKET_IN_USE');
    // Abandoning it frees the bucket.
    const abandoned = await h.fetch(`${h.appUrl}/api/v1/uploads/${uploadId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${cli.mia}` },
    });
    expect(((await abandoned.json()) as any).abandoned).toBe(true);
    expect((await call('admin', 'DELETE', `/admin/buckets/${bucketId}`)).body.buckets).toEqual([]);
  });
});
