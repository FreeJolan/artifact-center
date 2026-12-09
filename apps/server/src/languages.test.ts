// Language versions of one artifact (design "later", section 2).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHourlyCleanup } from './platform/api';
import {
  cliToken,
  contentUrl,
  cookieFrom,
  createHarness,
  type Harness,
  navigate,
  publish,
  sha256,
  signIn,
} from './testing';

let h: Harness;
let web: string;
let cli: string;

beforeAll(async () => {
  h = await createHarness();
  web = await signIn(h, 'owner@team.example');
  cli = await cliToken(h, web);
});
afterAll(async () => {
  await h?.close();
});

/** The origin of an artifact's host, or of one of its language hosts (`-zh`). */
const host = (id: string, label = '') => new URL(contentUrl(id, '/')).origin.replace(`//${id}.`, `//${id}${label}.`);
const page = (text: string) => ({ 'index.html': `<!doctype html><title>${text}</title><p>${text}</p>` });
async function api(method: string, path: string, body?: unknown) {
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers: { cookie: web, origin: h.appUrl, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}
const text = async (url: string, headers: Record<string, string> = {}) => {
  const response = await h.fetch(url, { headers: { ...navigate, ...headers } });
  return { status: response.status, body: response.status === 200 ? await response.text() : '', response };
};

describe('language versions', () => {
  it('keep a line of versions per language, each with its own host', async () => {
    const created = await publish(h, cli, page('Hello'), { lang: 'en', visibility: 'link', title: 'Report' });
    const id = created.body.artifactId as string;
    const zh = await publish(h, cli, page('你好'), { artifactId: id, lang: 'zh', title: '报告', explicitTitle: true });
    expect(zh.body).toMatchObject({ version: 2, lang: 'zh', title: '报告' });
    expect(zh.body.url).toBe(`${host(id, '-zh')}/`);
    expect(zh.body.viewUrl).toBe(`${h.appUrl}/v/${id}?lang=zh`);
    // The main line goes on, numbered after it.
    const en = await publish(h, cli, page('Hello again'), { artifactId: id, lang: 'en' });
    expect(en.body).toMatchObject({ version: 3, title: 'Report' });
    expect(en.body.lang).toBeUndefined();

    const detail = (await api('GET', `/artifacts/${id}`)).body.artifact;
    expect(detail).toMatchObject({ lang: 'en', latestVersion: 3 });
    expect(detail.languages).toEqual([
      expect.objectContaining({ lang: 'zh', latestVersion: 2, title: '报告', url: `${host(id, '-zh')}/` }),
    ]);
    expect(detail.versions.map((v: any) => [v.number, v.lang])).toEqual([
      [3, null],
      [2, 'zh'],
      [1, null],
    ]);

    // Public hosts for a `link` artifact: the main line and each language.
    expect((await text(`${host(id)}/`)).body).toContain('Hello again');
    expect((await text(`${host(id, '-zh')}/`)).body).toContain('你好');
    expect((await text(`${host(id, '-ja')}/`)).status).toBe(404);
    // Unchanged content is detected per line.
    expect((await publish(h, cli, page('你好'), { artifactId: id, lang: 'zh' })).body).toMatchObject({
      unchanged: true,
      version: 2,
    });
    expect((await publish(h, cli, page('x'), { artifactId: id, lang: 'xx' })).body.error.code).toBe('INVALID_LANG');
  });

  it('open private language hosts through the platform', async () => {
    const id = (await publish(h, cli, page('Private main'))).body.artifactId as string;
    await publish(h, cli, page('私密'), { artifactId: id, lang: 'zh' });
    const first = await h.fetch(`${host(id, '-zh')}/`, { headers: navigate });
    expect(first.status).toBe(302);
    const open = new URL(first.headers.get('location')!);
    expect(open.searchParams.get('lang')).toBe('zh');
    const bootstrap = await h.fetch(open.href, { headers: { cookie: web } });
    const auth = await h.fetch(bootstrap.headers.get('location')!, { headers: navigate });
    expect(new URL(bootstrap.headers.get('location')!).origin).toBe(host(id, '-zh'));
    const cookie = `__Host-ac_content=${cookieFrom(auth, '__Host-ac_content')}`;
    expect((await text(`${host(id, '-zh')}/`, { cookie })).body).toContain('私密');
  });

  it('roll back within a line, and keep the latest of every line in cleanup', async () => {
    const id = (await publish(h, cli, page('Main'))).body.artifactId as string;
    await publish(h, cli, page('一'), { artifactId: id, lang: 'zh' });
    await publish(h, cli, page('二'), { artifactId: id, lang: 'zh' });
    const rolled = (await api('POST', `/artifacts/${id}/rollback`, { version: 2 })).body.artifact;
    expect(rolled.latestVersion).toBe(1);
    expect(rolled.languages[0]).toMatchObject({ lang: 'zh', latestVersion: 4 });
    expect((await text(`${host(id, '-zh')}/`)).status).toBe(302);

    await api('PUT', '/settings/cleanup', { policy: { keepVersions: 1 } });
    h.advance(2 * 86_400_000);
    await runHourlyCleanup(h.ctx);
    h.advance(-2 * 86_400_000);
    const after = (await api('GET', `/artifacts/${id}`)).body.artifact;
    expect(after.versions.map((v: any) => [v.number, v.lang])).toEqual([
      [4, 'zh'],
      [1, null],
    ]);
    await api('PUT', '/settings/cleanup', { policy: null });
  });

  it('preview a file in another language', async () => {
    const id = (await publish(h, cli, { 'notes.md': '# Notes' }, { kind: 'file', visibility: 'link' })).body
      .artifactId as string;
    await publish(h, cli, { 'notes.md': '# 笔记' }, { kind: 'file', artifactId: id, lang: 'zh' });
    const zh = await (await h.fetch(`${h.appUrl}/api/v1/artifacts/${id}/preview?lang=zh`)).json();
    expect((zh as any).text).toContain('笔记');
    const main = await (await h.fetch(`${h.appUrl}/api/v1/artifacts/${id}/preview`)).json();
    expect((main as any).text).toContain('Notes');
    expect(sha256('x')).toHaveLength(64);
  });
});
