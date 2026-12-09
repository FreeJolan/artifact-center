import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cachingStore } from './cache';
import { LocalBlobStore } from './local';
import { S3BlobStore } from './s3';
import { type BlobStore, blobKey, IntegrityError } from './types';

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const streamOf = (data: Uint8Array) => new Blob([data]).stream() as ReadableStream<Uint8Array>;
const text = async (stream: ReadableStream<Uint8Array>) =>
  Buffer.from(await new Response(stream).arrayBuffer()).toString();

function contract(name: string, make: () => Promise<{ store: BlobStore; cleanup: () => Promise<void> }>) {
  describe(name, async () => {
    const { store, cleanup } = await make();
    afterAll(cleanup);
    const run = randomBytes(4).toString('hex');

    it('writes verified bodies and reads them back, whole and by range', async () => {
      const data = Buffer.from('hello, artifact center');
      const key = blobKey(sha256(data), `${run}a`);
      await store.writeVerified(key, streamOf(data), data.length, sha256(data));
      expect((await store.head(key))?.size).toBe(data.length);
      const whole = await store.get(key);
      expect(whole?.size).toBe(data.length);
      expect(await text(whole!.body)).toBe('hello, artifact center');
      const part = await store.get(key, { start: 7, end: 14 });
      expect(part?.range).toEqual({ start: 7, end: 14 });
      expect(await text(part!.body)).toBe('artifact');
      await store.delete(key);
      expect(await store.head(key)).toBeNull();
    });

    it('rejects bodies that do not match their size or hash', async () => {
      const data = Buffer.from('original');
      const key = blobKey(sha256(data), `${run}b`);
      await expect(store.writeVerified(key, streamOf(Buffer.from('tampered')), 8, sha256(data))).rejects.toBeInstanceOf(
        IntegrityError,
      );
      await expect(store.writeVerified(key, streamOf(data), 7, sha256(data))).rejects.toBeInstanceOf(IntegrityError);
      expect(await store.head(key)).toBeNull();
    });

    it('returns null for missing keys', async () => {
      expect(await store.head(`b/missing/${run}`)).toBeNull();
      expect(await store.get(`b/missing/${run}`)).toBeNull();
    });
  });
}

contract('LocalBlobStore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifact-center-blobs-'));
  return { store: new LocalBlobStore(dir), cleanup: () => rm(dir, { recursive: true, force: true }) };
});

describe('LocalBlobStore keys', () => {
  it('refuses keys that escape its directory', async () => {
    const store = new LocalBlobStore(join(tmpdir(), 'artifact-center-keys'));
    await expect(store.head('../etc/passwd')).resolves.toBeNull();
    await expect(store.delete('../x')).rejects.toThrow(/Invalid key/);
  });
});

const s3Env = {
  endpoint: process.env.S3_TEST_ENDPOINT,
  bucket: process.env.S3_TEST_BUCKET,
  accessKeyId: process.env.S3_TEST_ACCESS_KEY_ID,
  secretAccessKey: process.env.S3_TEST_SECRET_ACCESS_KEY,
};
const hasS3 = Object.values(s3Env).every(Boolean);
const s3Config = () => ({
  region: process.env.S3_TEST_REGION || 'auto',
  endpoint: s3Env.endpoint!,
  bucket: s3Env.bucket!,
  accessKeyId: s3Env.accessKeyId!,
  secretAccessKey: s3Env.secretAccessKey!,
  // Self-hosted stores (RustFS, Garage, Ceph) usually serve buckets by path, not by host name.
  forcePathStyle: process.env.S3_TEST_FORCE_PATH_STYLE === 'true',
});

describe.runIf(hasS3)('S3BlobStore (live bucket)', () => {
  contract('contract', async () => ({
    store: new S3BlobStore(s3Config()),
    cleanup: async () => {},
  }));

  it('enforces the signed checksum on presigned uploads', async () => {
    const store = new S3BlobStore(s3Config());
    const data = Buffer.from('presigned body');
    const key = blobKey(sha256(data), randomBytes(6).toString('hex'));
    const plan = await store.presignPut(key, data.length, sha256(data), 300);
    const tampered = await fetch(plan.url, {
      method: 'PUT',
      body: Buffer.from('PRESIGNED BODY'),
      headers: plan.headers,
    });
    expect(tampered.status).toBe(400);
    const ok = await fetch(plan.url, { method: 'PUT', body: data, headers: plan.headers });
    expect(ok.status).toBe(200);
    const head = await store.head(key);
    expect(head?.checksumSha256).toBe(Buffer.from(sha256(data), 'hex').toString('base64'));
    const url = await store.presignGet(key, {
      contentType: 'application/pdf',
      contentDisposition: 'attachment; filename="x.pdf"',
      expiresInSeconds: 60,
    });
    const got = await fetch(url);
    expect(got.headers.get('content-type')).toBe('application/pdf');
    expect(got.headers.get('content-disposition')).toBe('attachment; filename="x.pdf"');
    await store.delete(key);
  });
});

contract('LocalBlobStore behind the cache', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'artifact-center-cache-'));
  return {
    store: cachingStore(new LocalBlobStore(dir), { maxBytes: 1024, maxObjectBytes: 512 }),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
});

describe('cachingStore', () => {
  /** A store that counts reads, in front of a local store. */
  async function counted() {
    const dir = await mkdtemp(join(tmpdir(), 'artifact-center-cache-'));
    const inner = new LocalBlobStore(dir);
    const reads: string[] = [];
    const spy: BlobStore = {
      kind: inner.kind,
      presignPut: async () => null,
      writeVerified: (key, body, size, sha) => inner.writeVerified(key, body, size, sha),
      head: (key) => inner.head(key),
      get: (key, range) => {
        reads.push(range ? `${key}@${range.start}-${range.end}` : key);
        return inner.get(key, range);
      },
      presignGet: async () => null,
      delete: (key) => inner.delete(key),
    };
    const put = async (text: string, id: string) => {
      const data = Buffer.from(text);
      const key = blobKey(sha256(data), id);
      await inner.writeVerified(key, streamOf(data), data.length, sha256(data));
      return key;
    };
    return { dir, spy, reads, put };
  }

  it('reads small objects from storage once, then serves them and their ranges from memory', async () => {
    const { dir, spy, reads, put } = await counted();
    const store = cachingStore(spy, { maxBytes: 100, maxObjectBytes: 50 });
    const key = await put('cached content', 'a');
    expect(await text((await store.get(key))!.body)).toBe('cached content');
    expect(await text((await store.get(key))!.body)).toBe('cached content');
    const part = await store.get(key, { start: 7, end: 13 });
    expect(part?.range).toEqual({ start: 7, end: 13 });
    expect(await text(part!.body)).toBe('content');
    expect(reads).toEqual([key]);
    await rm(dir, { recursive: true, force: true });
  });

  it('does not keep large objects, evicts the least recently used, and forgets deleted keys', async () => {
    const { dir, spy, reads, put } = await counted();
    const store = cachingStore(spy, { maxBytes: 20, maxObjectBytes: 12 });
    const large = await put('x'.repeat(13), 'large');
    await text((await store.get(large))!.body);
    await text((await store.get(large))!.body);
    expect(reads.filter((k) => k === large)).toHaveLength(2);

    const first = await put('first-obj', 'b');
    const second = await put('second-ob', 'c');
    await text((await store.get(first))!.body);
    await text((await store.get(second))!.body);
    // 18 bytes cached; reading the first again makes the second the least recently used.
    await text((await store.get(first))!.body);
    const third = await put('third', 'd');
    await text((await store.get(third))!.body);
    reads.length = 0;
    await text((await store.get(first))!.body);
    await text((await store.get(second))!.body);
    expect(reads).toEqual([second]);

    await store.delete(first);
    expect(await store.get(first)).toBeNull();
    await rm(dir, { recursive: true, force: true });
  });
});
