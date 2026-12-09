// Lists the files in a ZIP archive by reading only its end: the end-of-central-directory record (and the ZIP64 one when
// present) and the central directory. Bounded so that a crafted archive cannot make the server do much work: the
// central directory is read up to 4 MiB, at most 5000 entries are listed, and each extra-field id is handled once.
import { AppError } from '@artifact-center/core';

export interface ZipEntry {
  path: string;
  size: number;
  compressedSize: number;
  modified: string | null;
  dir: boolean;
}

export interface ZipListing {
  entries: ZipEntry[];
  /** Number of entries the archive says it has. */
  total: number;
  /** Not every entry is listed (limits reached, entries skipped, or a damaged directory). */
  truncated: boolean;
}

export interface ZipLimits {
  maxCentralDirectory: number;
  maxEntries: number;
}

export const ZIP_LIMITS: ZipLimits = { maxCentralDirectory: 4 * 1024 * 1024, maxEntries: 5000 };

/** Reads bytes [start, end] (inclusive) of the archive. */
export type RangeReader = (start: number, end: number) => Promise<Buffer>;

const EOCD_SIG = 0x06054b50;
const EOCD_LENGTH = 22;
const MAX_COMMENT = 0xffff;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_LOCATOR_LENGTH = 20;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_EOCD_LENGTH = 56;
const ENTRY_SIG = 0x02014b50;
const ENTRY_LENGTH = 46;
const FLAG_UTF8 = 0x800;
const EXTRA_ZIP64 = 0x0001;
const EXTRA_TIMESTAMP = 0x5455;
const EXTRA_UNICODE_PATH = 0x7075;
const MAX_PATH_CHARS = 1024;
const MAX_PATH_DEPTH = 64;

function invalid(): AppError {
  return new AppError(422, 'ZIP_INVALID', {
    en: "Couldn't list the files in this archive: it may be damaged or not a ZIP file.",
    zh: '压缩包读不出文件列表：文件可能损坏了，或者不是 ZIP 格式。',
  });
}

/** A 64-bit little-endian integer, or null when it does not fit in a safe JavaScript number. */
function uint64(buf: Buffer, offset: number): number | null {
  const low = buf.readUInt32LE(offset);
  const high = buf.readUInt32LE(offset + 4);
  return high > 0x1fffff ? null : high * 0x100000000 + low;
}

function readUInt64(buf: Buffer, offset: number): number {
  const value = uint64(buf, offset);
  if (value === null) throw invalid();
  return value;
}

let crcTable: Uint32Array | null = null;

export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function decodeStrict(encoding: 'utf-8' | 'gb18030', bytes: Uint8Array): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Names without the UTF-8 flag are usually UTF-8 anyway; archives made on Chinese Windows use GBK. */
export function decodeZipName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return new TextDecoder('utf-8').decode(bytes);
  return decodeStrict('utf-8', bytes) ?? decodeStrict('gb18030', bytes) ?? new TextDecoder('utf-8').decode(bytes);
}

const pad = (value: number) => (value < 10 ? `0${value}` : String(value));

function dosTime(date: number, time: number): string | null {
  const year = 1980 + (date >> 9);
  const month = (date >> 5) & 0xf;
  const day = date & 0x1f;
  const hour = time >> 11;
  const minute = (time >> 5) & 0x3f;
  const second = (time & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

function cleanPath(name: string): string {
  return name
    .replace(/[\u0000-\u001f\u007f]/g, '?')
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/');
}

interface ParsedDirectory {
  entries: ZipEntry[];
  records: number;
  skipped: number;
  complete: boolean;
}

export function parseCentralDirectory(buf: Buffer, maxEntries: number): ParsedDirectory {
  const entries: ZipEntry[] = [];
  let records = 0;
  let skipped = 0;
  let at = 0;
  while (at < buf.length) {
    if (records >= maxEntries) return { entries, records, skipped, complete: false };
    if (at + ENTRY_LENGTH > buf.length || buf.readUInt32LE(at) !== ENTRY_SIG)
      return { entries, records, skipped, complete: false };
    const madeBy = buf.readUInt16LE(at + 4) >> 8;
    const flags = buf.readUInt16LE(at + 8);
    const time = buf.readUInt16LE(at + 12);
    const date = buf.readUInt16LE(at + 14);
    let compressedSize = buf.readUInt32LE(at + 20);
    let size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const externalAttributes = buf.readUInt32LE(at + 38);
    const nameStart = at + ENTRY_LENGTH;
    const next = nameStart + nameLength + extraLength + commentLength;
    if (next > buf.length) return { entries, records, skipped, complete: false };
    const nameBytes = buf.subarray(nameStart, nameStart + nameLength);
    const extra = buf.subarray(nameStart + nameLength, nameStart + nameLength + extraLength);
    let unicodeName: string | null = null;
    let mtime: number | null = null;
    // Each extra-field id is handled once: an archive could repeat one thousands of times to slow the parser down.
    const seen = new Set<number>();
    for (let p = 0; p + 4 <= extra.length; ) {
      const id = extra.readUInt16LE(p);
      const length = extra.readUInt16LE(p + 2);
      if (p + 4 + length > extra.length) break;
      const data = extra.subarray(p + 4, p + 4 + length);
      p += 4 + length;
      if (seen.has(id)) continue;
      seen.add(id);
      if (id === EXTRA_ZIP64) {
        let q = 0;
        if (size === 0xffffffff && q + 8 <= data.length) {
          size = uint64(data, q) ?? size;
          q += 8;
        }
        if (compressedSize === 0xffffffff && q + 8 <= data.length) compressedSize = uint64(data, q) ?? compressedSize;
      } else if (
        id === EXTRA_UNICODE_PATH &&
        data.length >= 5 &&
        data[0] === 1 &&
        data.readUInt32LE(1) === crc32(nameBytes)
      ) {
        unicodeName = new TextDecoder('utf-8').decode(data.subarray(5));
      } else if (id === EXTRA_TIMESTAMP && data.length >= 5 && (data[0]! & 1) === 1) {
        mtime = data.readUInt32LE(1);
      }
    }
    const raw =
      (flags & FLAG_UTF8) !== 0 ? decodeZipName(nameBytes, true) : (unicodeName ?? decodeZipName(nameBytes, false));
    const normalized = raw.replace(/\\/g, '/');
    const dir =
      normalized.endsWith('/') ||
      (madeBy === 0 && (externalAttributes & 0x10) !== 0 && size === 0) ||
      (madeBy === 3 && ((externalAttributes >>> 16) & 0o170000) === 0o040000);
    const path = cleanPath(normalized);
    let depth = 1;
    for (let i = path.indexOf('/'); i !== -1 && depth <= MAX_PATH_DEPTH; i = path.indexOf('/', i + 1)) depth += 1;
    if (path.length > MAX_PATH_CHARS || depth > MAX_PATH_DEPTH) {
      skipped += 1;
    } else if (path !== '') {
      entries.push({
        path,
        size,
        compressedSize,
        modified: mtime !== null ? new Date(mtime * 1000).toISOString() : dosTime(date, time),
        dir,
      });
    }
    records += 1;
    at = next;
  }
  return { entries, records, skipped, complete: true };
}

/** The end-of-central-directory record, searching backwards over a comment of up to 64 KiB. */
export function findEocd(tail: Buffer): number {
  let fallback = -1;
  for (let at = tail.length - EOCD_LENGTH; at >= 0 && at >= tail.length - EOCD_LENGTH - MAX_COMMENT; at -= 1) {
    if (tail.readUInt32LE(at) !== EOCD_SIG) continue;
    const end = at + EOCD_LENGTH + tail.readUInt16LE(at + 20);
    if (end === tail.length) return at;
    if (fallback === -1 && end <= tail.length) fallback = at;
  }
  return fallback;
}

export async function listZip(read: RangeReader, size: number, limits: ZipLimits = ZIP_LIMITS): Promise<ZipListing> {
  if (!Number.isSafeInteger(size) || size < EOCD_LENGTH) throw invalid();
  const tailLength = Math.min(size, EOCD_LENGTH + MAX_COMMENT + ZIP64_LOCATOR_LENGTH);
  const tailStart = size - tailLength;
  const tail = await read(tailStart, size - 1);
  if (tail.length !== tailLength) throw invalid();
  const at = findEocd(tail);
  if (at < 0) throw invalid();
  // Multi-disk archives are not supported.
  if (tail.readUInt16LE(at + 4) !== 0 || tail.readUInt16LE(at + 6) !== 0) throw invalid();
  let total = tail.readUInt16LE(at + 10);
  let cdSize = tail.readUInt32LE(at + 12);
  let cdOffset = tail.readUInt32LE(at + 16);
  let cdEnd = tailStart + at;
  const locator = at - ZIP64_LOCATOR_LENGTH;
  if (locator >= 0 && tail.readUInt32LE(locator) === ZIP64_LOCATOR_SIG) {
    const locatorOffset = tailStart + locator;
    const readRecord = async (offset: number): Promise<Buffer | null> => {
      if (offset < 0 || offset + ZIP64_EOCD_LENGTH > locatorOffset) return null;
      const record =
        offset >= tailStart
          ? tail.subarray(offset - tailStart, offset - tailStart + ZIP64_EOCD_LENGTH)
          : await read(offset, offset + ZIP64_EOCD_LENGTH - 1);
      return record.length === ZIP64_EOCD_LENGTH && record.readUInt32LE(0) === ZIP64_EOCD_SIG ? record : null;
    };
    let recordOffset = readUInt64(tail, locator + 8);
    let record = await readRecord(recordOffset);
    if (!record) {
      // Archives with data prepended (self-extracting) have shifted offsets; the record sits right before the locator.
      recordOffset = locatorOffset - ZIP64_EOCD_LENGTH;
      record = await readRecord(recordOffset);
    }
    if (!record) throw invalid();
    total = readUInt64(record, 32);
    cdSize = readUInt64(record, 40);
    cdOffset = readUInt64(record, 48);
    cdEnd = recordOffset;
  } else if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw invalid();
  }
  if (cdOffset + cdSize !== cdEnd && cdEnd - cdSize >= 0) cdOffset = cdEnd - cdSize;
  if (cdOffset < 0 || cdOffset + cdSize > size) throw invalid();
  const length = Math.min(cdSize, limits.maxCentralDirectory);
  let directory: Buffer;
  if (length === 0) directory = Buffer.alloc(0);
  else if (cdOffset >= tailStart) directory = tail.subarray(cdOffset - tailStart, cdOffset - tailStart + length);
  else directory = await read(cdOffset, cdOffset + length - 1);
  if (directory.length !== length) throw invalid();
  const parsed = parseCentralDirectory(directory, limits.maxEntries);
  if (parsed.records === 0 && cdSize > 0 && limits.maxEntries > 0) throw invalid();
  const complete = parsed.complete && length === cdSize;
  return {
    entries: parsed.entries,
    total: Math.max(total, parsed.records),
    truncated: !complete || parsed.records < total || parsed.skipped > 0,
  };
}
