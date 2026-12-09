// Decodes the first bytes of a file for the viewer's text preview.
// A BOM wins (UTF-8, UTF-16LE, UTF-16BE). Without one, try strict UTF-8, then GB18030 (common for files saved on
// Chinese Windows; GBK is a subset), then lossy UTF-8. When the bytes are a truncated prefix, a character cut in half
// at the end is not an error.

export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030';

export interface DecodedText {
  text: string;
  encoding: TextEncodingName;
  /** NUL bytes in the first 8000 bytes, or more than 1% control characters: not text. */
  binary: boolean;
}

/** Like git: look for NUL in the first 8000 bytes. */
export const SNIFF_BYTES = 8000;

function hasNul(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, SNIFF_BYTES);
  for (let index = 0; index < end; index += 1) if (bytes[index] === 0) return true;
  return false;
}

function strict(encoding: 'utf-8' | 'gb18030', bytes: Uint8Array, truncated: boolean): string | null {
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(encoding, { fatal: true });
  } catch {
    return null;
  }
  try {
    return decoder.decode(bytes, { stream: truncated });
  } catch {
    return null;
  }
}

function utf16(bytes: Uint8Array, littleEndian: boolean, truncated: boolean): string {
  const even = bytes.subarray(0, bytes.length - (bytes.length % 2));
  let data = even;
  if (!littleEndian) {
    const swapped = new Uint8Array(even.length);
    for (let index = 0; index < even.length; index += 2) {
      swapped[index] = even[index + 1]!;
      swapped[index + 1] = even[index]!;
    }
    data = swapped;
  }
  return new TextDecoder('utf-16le').decode(data, { stream: truncated });
}

function mostlyControls(text: string): boolean {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0c && code !== 0x0d && code !== 0x1b) count += 1;
  }
  return count > Math.max(32, text.length / 100);
}

function result(text: string, encoding: TextEncodingName): DecodedText {
  return mostlyControls(text) ? { text: '', encoding, binary: true } : { text, encoding, binary: false };
}

export function decodeText(bytes: Uint8Array, truncated: boolean): DecodedText {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return result(new TextDecoder('utf-8').decode(bytes.subarray(3), { stream: truncated }), 'utf-8');
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
    return result(utf16(bytes.subarray(2), true, truncated), 'utf-16le');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff)
    return result(utf16(bytes.subarray(2), false, truncated), 'utf-16be');
  if (hasNul(bytes)) return { text: '', encoding: 'utf-8', binary: true };
  const utf8 = strict('utf-8', bytes, truncated);
  if (utf8 !== null) return result(utf8, 'utf-8');
  const gb = strict('gb18030', bytes, truncated);
  if (gb !== null) return result(gb, 'gb18030');
  return result(new TextDecoder('utf-8').decode(bytes, { stream: truncated }), 'utf-8');
}
