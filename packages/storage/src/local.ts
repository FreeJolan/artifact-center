import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { ByteRange } from '@artifact-center/core';
import { type BlobStore, IntegrityError, type ObjectBody, type StoredObject } from './types';

/** Stores blobs as files under one directory. Used for local development and single-server Docker installs. */
export class LocalBlobStore implements BlobStore {
  readonly kind = 'local' as const;
  private readonly root: string;

  constructor(directory: string) {
    this.root = resolve(directory);
  }

  private pathOf(key: string): string {
    const full = resolve(this.root, key);
    if (!full.startsWith(this.root + sep)) throw new Error(`Invalid key: ${key}`);
    return full;
  }

  async presignPut(): Promise<null> {
    return null;
  }

  async writeVerified(key: string, body: ReadableStream<Uint8Array>, size: number, sha256Hex: string): Promise<void> {
    const target = this.pathOf(key);
    await mkdir(dirname(target), { recursive: true });
    const temp = join(dirname(target), `.tmp-${randomBytes(8).toString('hex')}`);
    const hash = createHash('sha256');
    let written = 0;
    const file = await open(temp, 'wx');
    try {
      const reader = body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        written += value.byteLength;
        if (written > size) throw new IntegrityError('The body is larger than declared.');
        hash.update(value);
        await file.write(value);
      }
      if (written !== size) throw new IntegrityError('The body is smaller than declared.');
      if (hash.digest('hex') !== sha256Hex) throw new IntegrityError('The body does not match its SHA-256.');
      await file.sync();
    } catch (error) {
      await file.close();
      await rm(temp, { force: true });
      throw error;
    }
    await file.close();
    await rename(temp, target);
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const info = await stat(this.pathOf(key));
      return info.isFile() ? { size: info.size } : null;
    } catch {
      return null;
    }
  }

  async get(key: string, range?: ByteRange): Promise<ObjectBody | null> {
    const object = await this.head(key);
    if (!object) return null;
    const stream = createReadStream(this.pathOf(key), range ? { start: range.start, end: range.end } : undefined);
    const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    return range ? { body, size: object.size, range } : { body, size: object.size };
  }

  async presignGet(): Promise<null> {
    return null;
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }
}
