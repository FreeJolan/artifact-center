import type { ByteRange } from '@artifact-center/core';

/** Where and how the client uploads one blob directly to storage. */
export interface DirectUpload {
  method: 'PUT';
  url: string;
  headers: Record<string, string>;
}

export interface StoredObject {
  size: number;
  /** Base64 SHA-256 recorded by the storage service, when it keeps one. */
  checksumSha256?: string;
}

export interface ObjectBody {
  body: ReadableStream<Uint8Array>;
  /** Size of the whole object. */
  size: number;
  /** The range actually returned, when a range was requested and honoured. */
  range?: ByteRange;
}

export interface PresignedGetOptions {
  contentType: string;
  contentDisposition: string;
  expiresInSeconds: number;
}

/**
 * Storage for content-addressed blobs. Keys are opaque (`b/<sha256>/<upload id>`). Objects are written once and never
 * overwritten.
 */
export interface BlobStore {
  readonly kind: 's3' | 'local';
  /**
   * A presigned URL for uploading a blob directly, or null when uploads must go through the server
   * ({@link BlobStore.writeVerified}). The storage service must reject a body whose SHA-256 differs.
   */
  presignPut(key: string, size: number, sha256Hex: string, expiresInSeconds: number): Promise<DirectUpload | null>;
  /** Streams a body to `key`, verifying its size and SHA-256. Throws {@link IntegrityError} on a mismatch. */
  writeVerified(key: string, body: ReadableStream<Uint8Array>, size: number, sha256Hex: string): Promise<void>;
  head(key: string): Promise<StoredObject | null>;
  get(key: string, range?: ByteRange): Promise<ObjectBody | null>;
  /** A presigned download URL, or null when the store cannot serve clients directly. */
  presignGet(key: string, options: PresignedGetOptions): Promise<string | null>;
  delete(key: string): Promise<void>;
}

export class IntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityError';
  }
}

export function blobKey(sha256Hex: string, uploadId: string): string {
  return `b/${sha256Hex}/${uploadId}`;
}

export function hexToBase64(hex: string): string {
  return Buffer.from(hex, 'hex').toString('base64');
}
