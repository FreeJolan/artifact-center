import type { ByteRange } from '@artifact-center/core';
import type { BlobStore, ObjectBody } from './types';

export interface CacheOptions {
  /** Total bytes kept in memory. */
  maxBytes: number;
  /** Larger objects are never cached. */
  maxObjectBytes: number;
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * Keeps small objects in memory. Keys are content-addressed and objects are never overwritten, so a cached object
 * never goes stale; deleting a key evicts it. Least recently used objects are evicted first.
 */
export function cachingStore(store: BlobStore, options: CacheOptions): BlobStore {
  const cache = new Map<string, Uint8Array>();
  let total = 0;
  const remember = (key: string, bytes: Uint8Array) => {
    if (bytes.byteLength > options.maxObjectBytes || bytes.byteLength > options.maxBytes) return;
    cache.set(key, bytes);
    total += bytes.byteLength;
    for (const [oldest, value] of cache) {
      if (total <= options.maxBytes) break;
      cache.delete(oldest);
      total -= value.byteLength;
    }
  };
  const forget = (key: string) => {
    const bytes = cache.get(key);
    if (bytes) {
      cache.delete(key);
      total -= bytes.byteLength;
    }
  };

  const get = async (key: string, range?: ByteRange): Promise<ObjectBody | null> => {
    const cached = cache.get(key);
    if (cached) {
      // Most recently used goes last.
      cache.delete(key);
      cache.set(key, cached);
      if (!range) return { body: streamOf(cached), size: cached.byteLength };
      const end = Math.min(range.end, cached.byteLength - 1);
      return {
        body: streamOf(cached.subarray(range.start, end + 1)),
        size: cached.byteLength,
        range: { start: range.start, end },
      };
    }
    if (range) return store.get(key, range);
    const object = await store.get(key);
    if (!object || object.size > options.maxObjectBytes) return object;
    const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
    remember(key, bytes);
    return { body: streamOf(bytes), size: bytes.byteLength };
  };

  return {
    kind: store.kind,
    presignPut: (...args) => store.presignPut(...args),
    writeVerified: (...args) => store.writeVerified(...args),
    // Always asked of the store: publishing relies on the checksum it records.
    head: (key) => store.head(key),
    get,
    presignGet: (...args) => store.presignGet(...args),
    delete: async (key) => {
      forget(key);
      await store.delete(key);
    },
  };
}
