import { gzipSync } from 'node:zlib';

/** One regular file in an archive. */
export interface TarEntry {
  path: string;
  data: Uint8Array;
  mode?: number;
}

/** Fixed timestamp (2026-01-01T00:00:00Z) so the same files always produce the same archive bytes and digest. */
const FIXED_MTIME = 1767225600;

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

function header(entry: TarEntry): Buffer {
  const block = Buffer.alloc(512, 0);
  const name = Buffer.from(entry.path, 'utf8');
  if (name.length === 0 || name.length > 100) throw new Error(`Invalid tar path length: ${entry.path}`);
  name.copy(block, 0);
  block.write(octal(entry.mode ?? 0o644, 8), 100, 'ascii');
  block.write(octal(0, 8), 108, 'ascii');
  block.write(octal(0, 8), 116, 'ascii');
  block.write(octal(entry.data.length, 12), 124, 'ascii');
  block.write(octal(FIXED_MTIME, 12), 136, 'ascii');
  // The checksum is computed with its own field filled with spaces.
  block.fill(0x20, 148, 156);
  block.write('0', 156, 'ascii');
  block.write('ustar\0', 257, 'ascii');
  block.write('00', 263, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return block;
}

/** A deterministic .tar.gz (ustar, regular files only). */
export function createTarGz(entries: TarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    chunks.push(header(entry), Buffer.from(entry.data));
    const padding = (512 - (entry.data.length % 512)) % 512;
    if (padding > 0) chunks.push(Buffer.alloc(padding, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}
