import { createHash } from 'node:crypto';
import type { ByteRange } from '@artifact-center/core';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  type BlobStore,
  type DirectUpload,
  hexToBase64,
  IntegrityError,
  type ObjectBody,
  type PresignedGetOptions,
  type StoredObject,
} from './types';

export interface S3Config {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Path-style URLs (`endpoint/bucket/key`), needed by most self-hosted stores. R2 and S3 work either way. */
  forcePathStyle?: boolean;
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof NoSuchKey ||
    error instanceof NotFound ||
    (error as { name?: string })?.name === 'NotFound' ||
    (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404
  );
}

/**
 * S3-compatible object storage (Cloudflare R2, AWS S3, self-hosted stores such as RustFS). Uploads go straight from the client to the bucket with
 * a presigned PUT that carries a signed `x-amz-checksum-sha256` header, so the bucket rejects a body that does not
 * match the manifest.
 */
export class S3BlobStore implements BlobStore {
  readonly kind = 's3' as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3Config) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      // Only send and verify checksums when an operation requires them; the presigned PUT sets its own.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  async presignPut(key: string, size: number, sha256Hex: string, expiresInSeconds: number): Promise<DirectUpload> {
    const checksum = hexToBase64(sha256Hex);
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentLength: size, ChecksumSHA256: checksum }),
      // Keep the checksum a signed header: as a query parameter the bucket would not enforce it.
      { expiresIn: expiresInSeconds, unhoistableHeaders: new Set(['x-amz-checksum-sha256']) },
    );
    return { method: 'PUT', url, headers: { 'x-amz-checksum-sha256': checksum } };
  }

  async writeVerified(key: string, body: ReadableStream<Uint8Array>, size: number, sha256Hex: string): Promise<void> {
    const chunks: Uint8Array[] = [];
    const hash = createHash('sha256');
    let total = 0;
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > size) throw new IntegrityError('The body is larger than declared.');
      hash.update(value);
      chunks.push(value);
    }
    if (total !== size) throw new IntegrityError('The body is smaller than declared.');
    if (hash.digest('hex') !== sha256Hex) throw new IntegrityError('The body does not match its SHA-256.');
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: Buffer.concat(chunks),
        ContentLength: size,
        ChecksumSHA256: hexToBase64(sha256Hex),
      }),
    );
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const out = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key, ChecksumMode: 'ENABLED' }),
      );
      return out.ChecksumSHA256
        ? { size: out.ContentLength ?? 0, checksumSha256: out.ChecksumSHA256 }
        : { size: out.ContentLength ?? 0 };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async get(key: string, range?: ByteRange): Promise<ObjectBody | null> {
    try {
      const out = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end}` : undefined,
        }),
      );
      if (!out.Body) return null;
      const body = out.Body.transformToWebStream() as ReadableStream<Uint8Array>;
      const total = out.ContentRange ? Number(out.ContentRange.split('/')[1]) : (out.ContentLength ?? 0);
      const match = out.ContentRange ? /bytes (\d+)-(\d+)\//.exec(out.ContentRange) : null;
      return match
        ? { body, size: total, range: { start: Number(match[1]), end: Number(match[2]) } }
        : { body, size: total };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async presignGet(key: string, options: PresignedGetOptions): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentType: options.contentType,
        ResponseContentDisposition: options.contentDisposition,
      }),
      { expiresIn: options.expiresInSeconds },
    );
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
