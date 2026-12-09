import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../apps/server/public/_artc');
// The module only touches the DOM inside functions, so it can be imported in Node.
const { DICTIONARIES } = await import(join(root, 'i18n.js'));

function sources(): string {
  const files = ['shell.js', 'lib.js', 'preview.js', ...readdirSync(join(root, 'pages')).map((f) => `pages/${f}`)];
  return files.map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
}

describe('web app translations', () => {
  it('has the same keys in English and Chinese, with the same placeholders', () => {
    const en = DICTIONARIES.en as Record<string, string>;
    const zh = DICTIONARIES.zh as Record<string, string>;
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(en)) expect(placeholders(zh[key]!), key).toEqual(placeholders(en[key]!));
  });

  it('defines every key the pages use', () => {
    const en = DICTIONARIES.en as Record<string, string>;
    const namespaces = new Set(
      Object.keys(en)
        .filter((k) => k.includes('.'))
        .map((k) => k.split('.')[0]),
    );
    const used = new Set<string>();
    for (const match of sources().matchAll(/'([a-z]+(?:\.[a-zA-Z0-9]+)+)'/g)) {
      const key = match[1]!;
      if (namespaces.has(key.split('.')[0]!) && !/\.(js|css|svg|html)$/.test(key)) used.add(key);
    }
    for (const match of sources().matchAll(/\bt\('([a-zA-Z0-9]+)'/g)) used.add(match[1]!);
    const missing = [...used].filter((key) => !(key in en));
    expect(missing).toEqual([]);
  });
});
