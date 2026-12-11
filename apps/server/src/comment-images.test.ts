// Images in comments: who may upload and see them, which comments may show them, and when they are deleted.
import { commentImages } from '@artifact-center/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imageIdsIn, sniffImage } from './services/comment-images';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};

beforeAll(async () => {
  h = await createHarness();
  for (const name of ['owner', 'reader', 'other', 'rapid']) {
    web[name] = await signIn(h, `${name}@team.example`);
    cli[name] = await cliToken(h, web[name]!);
  }
});
afterAll(async () => {
  await h?.close();
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function webHeaders(who: string) {
  return { cookie: web[who]!, origin: h.appUrl, 'sec-fetch-site': 'same-origin' };
}

async function call(who: string | null, method: string, path: string, body?: unknown, via: 'web' | 'cli' = 'web') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who && via === 'web') Object.assign(headers, webHeaders(who));
  if (who && via === 'cli') headers.authorization = `Bearer ${cli[who]}`;
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

async function upload(who: string, artifactId: string, data: Buffer = PNG, type = 'image/png') {
  const response = await h.fetch(`${h.appUrl}/api/v1/artifacts/${artifactId}/comment-images`, {
    method: 'POST',
    headers: { ...webHeaders(who), 'content-type': type },
    body: data,
  });
  return { status: response.status, body: (await response.json()) as any };
}

async function image(who: string | null, url: string, headers: Record<string, string> = {}) {
  return h.fetch(`${h.appUrl}${url}`, { headers: { ...(who ? { cookie: web[who]! } : {}), ...headers } });
}

const page = { 'index.html': '<!doctype html><title>Page</title><p>Some text to comment on.</p>' };

async function artifact(options: Parameters<typeof publish>[3] = {}) {
  return (await publish(h, cli.owner!, page, { shares: ['reader@team.example'], ...options })).body
    .artifactId as string;
}

describe('comment images', () => {
  it('are uploaded and seen by people who can read the artifact, and nobody else', async () => {
    const id = await artifact();
    const uploaded = await upload('reader', id);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body).toMatchObject({ contentType: 'image/png', size: PNG.length });
    expect(uploaded.body.url).toMatch(/^\/api\/v1\/comment-images\/[0-9a-z]{20}$/);

    const seen = await image('owner', uploaded.body.url);
    expect(seen.status).toBe(200);
    expect(seen.headers.get('content-type')).toBe('image/png');
    expect(seen.headers.get('x-content-type-options')).toBe('nosniff');
    expect(seen.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(Buffer.from(await seen.arrayBuffer())).toEqual(PNG);
    const again = await image('owner', uploaded.body.url, { 'if-none-match': seen.headers.get('etag')! });
    expect(again.status).toBe(304);

    expect((await image('other', uploaded.body.url)).status).toBe(404);
    expect((await image(null, uploaded.body.url)).status).toBe(404);
    expect((await upload('other', id)).status).toBe(404);
  });

  it('are PNG, JPEG, GIF or WebP by their first bytes, sent as image/*, up to 10 MiB', async () => {
    const id = await artifact();
    expect((await upload('owner', id, SVG, 'image/svg+xml')).body.error.code).toBe('UNSUPPORTED_IMAGE');
    expect((await upload('owner', id, PNG, 'application/octet-stream')).body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    // A form cannot post image/*, and a cross-site request without the platform's Origin is refused.
    const crossSite = await h.fetch(`${h.appUrl}/api/v1/artifacts/${id}/comment-images`, {
      method: 'POST',
      headers: { cookie: web.owner!, origin: 'https://evil.example', 'content-type': 'image/png' },
      body: PNG,
    });
    expect(crossSite.status).toBe(403);
    const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]);
    expect((await upload('owner', id, big)).status).toBe(413);
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('GIF89a'))).toBe('image/gif');
    expect(sniffImage(Buffer.from('RIFF0000WEBPVP8 '))).toBe('image/webp');
  });

  it('show only in comments of their own artifact, however the address is written', async () => {
    const id = await artifact();
    const otherId = await artifact();
    const mine = (await upload('reader', id)).body.url as string;
    const foreign = (await upload('reader', otherId)).body.url as string;

    const post = (body: string) => call('reader', 'POST', `/artifacts/${id}/comments`, { body, version: 1, path: '/' });
    expect((await post(`Look ![shot](${foreign})`)).body.error.code).toBe('IMAGE_NOT_FOUND');
    expect((await post(`Look ![shot](${foreign.replaceAll('/', '\\/')})`)).body.error.code).toBe('IMAGE_NOT_FOUND');
    expect((await post(`Look ![shot](${foreign.replaceAll('/', '&#47;')})`)).body.error.code).toBe('IMAGE_NOT_FOUND');
    expect(imageIdsIn(`![a](${foreign.replaceAll('/', '&sol;')})`)).toHaveLength(1);
    // Escapes Markdown or the browser would undo: a backslash before any punctuation, character references with or
    // without the semicolon, percent-encoding.
    expect((await post(`![x](${foreign.replace('comment-images', 'comment\\-images')})`)).body.error.code).toBe(
      'IMAGE_NOT_FOUND',
    );
    expect((await post(`<img src="${foreign.replace('comment', '&#99omment')}">`)).body.error.code).toBe(
      'IMAGE_NOT_FOUND',
    );
    expect((await post(`![x](${foreign.replace('comment', '&#x63;omment')})`)).body.error.code).toBe('IMAGE_NOT_FOUND');
    expect((await post(`![x](${foreign.replace('comment', '%63omment')})`)).body.error.code).toBe('IMAGE_NOT_FOUND');

    // A full address of this instance (as the CLI prints it) is stored as a path.
    const posted = await post(`Look ![shot](${h.appUrl}${mine})`);
    expect(posted.status).toBe(200);
    const threads = (await call('owner', 'GET', `/artifacts/${id}/comments`)).body.threads;
    expect(threads[0].body).toBe(`Look ![shot](${mine})`);
    // Readers' browsers show only the images the server found.
    expect(threads[0].images).toEqual([mine.split('/').pop()]);

    // Replies and edits are checked the same way.
    expect(
      (await call('owner', 'POST', `/comments/${threads[0].id}/replies`, { body: `![x](${foreign})` }, 'cli')).body
        .error.code,
    ).toBe('IMAGE_NOT_FOUND');
    expect(
      (await call('reader', 'PATCH', `/comments/${threads[0].id}`, { body: `![x](${foreign})` })).body.error.code,
    ).toBe('IMAGE_NOT_FOUND');
  });

  it('go with the comments that show them, and with the artifact', async () => {
    const id = await artifact();
    const first = (await upload('reader', id)).body.url as string;
    const second = (await upload('reader', id)).body.url as string;
    const thread = (
      await call('reader', 'POST', `/artifacts/${id}/comments`, {
        body: `![a](${first}) ![b](${second})`,
        version: 1,
        path: '/',
      })
    ).body.id as string;
    const reply = await call('owner', 'POST', `/comments/${thread}/replies`, { body: `Same: ![b](${second})` }, 'cli');
    expect(reply.status).toBe(200);

    // Editing the first image out deletes it; the second is still shown by the reply.
    await call('reader', 'PATCH', `/comments/${thread}`, { body: `Only ![b](${second})` });
    expect((await image('reader', first)).status).toBe(404);
    expect((await image('reader', second)).status).toBe(200);

    // Deleting the thread deletes its replies, and so the second image.
    await call('reader', 'DELETE', `/comments/${thread}`);
    expect((await image('owner', second)).status).toBe(404);

    // Purging the artifact deletes images still in use.
    const third = (await upload('reader', id)).body.url as string;
    await call('reader', 'POST', `/artifacts/${id}/comments`, { body: `![c](${third})`, version: 1, path: '/' });
    await call('owner', 'DELETE', `/artifacts/${id}`, undefined, 'cli');
    await call('owner', 'POST', `/artifacts/${id}/purge`, { confirm: id }, 'cli');
    const rows = await h.ctx.db.select().from(commentImages).where(eq(commentImages.artifactId, id));
    expect(rows).toEqual([]);
  });

  it('are limited to 30 a minute for each person, also when sent at once', async () => {
    const id = await artifact({ shares: ['rapid@team.example'] });
    const results = await Promise.all(Array.from({ length: 36 }, () => upload('rapid', id)));
    expect(results.filter((result) => result.status === 200)).toHaveLength(30);
    expect(results.filter((result) => result.body.error?.code === 'RATE_LIMITED')).toHaveLength(6);
  });

  it('go when their uploader deletes the comment, even if someone else quoted them', async () => {
    const id = await artifact();
    const shot = (await upload('reader', id)).body.url as string;
    const mine = (
      await call('reader', 'POST', `/artifacts/${id}/comments`, { body: `![s](${shot})`, version: 1, path: '/' })
    ).body.id as string;
    const quoted = await call('owner', 'POST', `/artifacts/${id}/comments`, {
      body: `Same as ![s](${shot})`,
      version: 1,
      path: '/',
    });
    expect(quoted.status).toBe(200);
    await call('reader', 'DELETE', `/comments/${mine}`);
    expect((await image('owner', shot)).status).toBe(404);
  });

  it('that no comment took are deleted a day after upload', async () => {
    const id = await artifact();
    const unused = (await upload('reader', id)).body.url as string;
    const used = (await upload('reader', id)).body.url as string;
    await call('reader', 'POST', `/artifacts/${id}/comments`, { body: `![u](${used})`, version: 1, path: '/' });
    h.advance(25 * 60 * 60 * 1000);
    const swept = await h.fetch(`${h.appUrl}/api/cron/hourly`, { headers: { authorization: 'Bearer cron-secret' } });
    expect(((await swept.json()) as any).commentImages).toBeGreaterThanOrEqual(1);
    expect((await image('reader', unused)).status).toBe(404);
    expect((await image('reader', used)).status).toBe(200);
  });
});
