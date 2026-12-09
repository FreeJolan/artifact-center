// Color themes (design "later", section 1).
import { THEME_PRESETS, themeCss } from '@artifact-center/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliToken, createHarness, type Harness, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
let cli: string;

beforeAll(async () => {
  h = await createHarness();
  web.admin = await signIn(h, 'admin@example.com');
  web.ann = await signIn(h, 'ann@team.example');
  web.bo = await signIn(h, 'bo@team.example');
  cli = await cliToken(h, web.ann!);
});
afterAll(async () => {
  await h?.close();
});

const css = async (who: string | null, headers: Record<string, string> = {}) =>
  h.fetch(`${h.appUrl}/theme.css`, { headers: { ...(who ? { cookie: web[who]! } : {}), ...headers } });
async function put(who: string, path: string, body: unknown) {
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method: 'PUT',
    headers: {
      cookie: web[who]!,
      origin: h.appUrl,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

describe('themes', () => {
  it('are linked from every page and default to the built-in colors', async () => {
    const page = await (await h.fetch(`${h.appUrl}/settings`)).text();
    expect(page).toContain('<link rel="stylesheet" href="/theme.css" id="theme-css">');
    const response = await css(null);
    expect(response.headers.get('content-type')).toContain('text/css');
    expect(await response.text()).toBe('/* default theme */\n');
  });

  it('follow a person’s choice, else the instance default', async () => {
    expect((await put('ann', '/settings/theme', { theme: { preset: 'indigo' } })).body.effective).toEqual({
      preset: 'indigo',
    });
    expect(await (await css('ann')).text()).toBe(themeCss({ preset: 'indigo' }));
    expect(await (await css('bo')).text()).toBe('/* default theme */\n');

    await put('admin', '/admin/settings', { theme: { preset: 'rose' } });
    expect(await (await css('bo')).text()).toBe(themeCss({ preset: 'rose' }));
    expect(await (await css('ann')).text()).toBe(themeCss({ preset: 'indigo' }));
    await put('ann', '/settings/theme', { theme: null });
    expect(await (await css('ann')).text()).toBe(themeCss({ preset: 'rose' }));
    expect(themeCss({ preset: 'rose' })).toContain(THEME_PRESETS.rose.slice(0, 3));
  });

  it('take custom colors, refuse anything else, and are changed from the web app only', async () => {
    expect((await put('bo', '/settings/theme', { theme: { accent: '#FFAA00' } })).body.theme).toEqual({
      accent: '#ffaa00',
    });
    const first = await css('bo');
    const etag = first.headers.get('etag')!;
    expect((await css('bo', { 'if-none-match': etag })).status).toBe(304);
    expect((await put('bo', '/settings/theme', { theme: { accent: 'red' } })).body.error.code).toBe('INVALID_THEME');
    const byCli = await h.fetch(`${h.appUrl}/api/v1/settings/theme`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${cli}`, 'content-type': 'application/json' },
      body: JSON.stringify({ theme: { preset: 'amber' } }),
    });
    expect(byCli.status).toBe(403);
  });
});
