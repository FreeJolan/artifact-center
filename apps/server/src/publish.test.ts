import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP, cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
let web: string;
let token: string;

beforeAll(async () => {
  h = await createHarness({ USER_STORAGE_LIMIT_MB: '1' });
  web = await signIn(h, 'owner@team.example');
  token = await cliToken(h, web);
});

afterAll(async () => {
  await h?.close();
});

const bearer = () => ({ authorization: `Bearer ${token}` });
const json = async (res: Response) => (await res.json()) as any;

describe('publishing', () => {
  it('publishes a site and returns links and access', async () => {
    const { status, body } = await publish(h, token, {
      'index.html': '<title>Weekly</title><h1>hi</h1>',
      'a.css': 'h1{}',
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, version: 1, visibility: 'private', unchanged: false, title: 'Untitled' });
    expect(body.viewUrl).toBe(`${APP}/v/${body.artifactId}`);
    expect(body.url).toBe(`http://${body.artifactId}.localhost:8787/`);
    expect(body.versionUrl).toBe(`http://${body.artifactId}-v1.localhost:8787/`);
    expect(body.access).toMatch(/Private/);
    expect(body.uploaded).toEqual({ files: 2, bytes: expect.any(Number) });
  });

  it('completes an upload once and returns the same result when retried', async () => {
    const first = await publish(h, token, { 'index.html': 'retry' });
    const again = await h.fetch(`${APP}/api/v1/uploads/${first.uploadId}/complete`, {
      method: 'POST',
      headers: bearer(),
    });
    expect(await json(again)).toEqual(first.body);
  });

  it('updates in place, skips unchanged content and only uploads new files', async () => {
    const files = { 'index.html': 'v1', 'shared.js': 'same' };
    const first = await publish(h, token, files, { title: 'Report', explicitTitle: true });
    const id = first.body.artifactId;
    const same = await publish(h, token, files, { artifactId: id });
    expect(same.body).toMatchObject({ unchanged: true, version: 1 });
    const second = await publish(h, token, { ...files, 'index.html': 'v2' }, { artifactId: id, title: 'Page title' });
    expect(second.body).toMatchObject({ version: 2, title: 'Report', uploaded: { files: 1 } });
  });

  it('keeps the routing mode on updates unless one is given', async () => {
    const first = await publish(h, token, { 'index.html': 'r1' }, { routing: 'spa' });
    expect(first.body.routing).toBe('spa');
    const second = await publish(h, token, { 'index.html': 'r2' }, { artifactId: first.body.artifactId });
    expect(second.body.routing).toBe('spa');
    const third = await publish(
      h,
      token,
      { 'index.html': 'r2' },
      { artifactId: first.body.artifactId, routing: 'static' },
    );
    expect(third.body).toMatchObject({ unchanged: true, routing: 'static' });
  });

  it('tells older CLIs that a newer one exists', async () => {
    const old = await h.fetch(`${APP}/api/v1/me`, {
      headers: { ...bearer(), 'user-agent': 'artifact-center-cli/0.0.9' },
    });
    expect(old.headers.get('x-artifact-center-cli-latest')).toBe('0.1.0');
    const current = await h.fetch(`${APP}/api/v1/me`, {
      headers: { ...bearer(), 'user-agent': 'artifact-center-cli/0.1.0' },
    });
    expect(current.headers.get('x-artifact-center-cli-latest')).toBeNull();
  });

  it('reports a conflict when someone published in between', async () => {
    const first = await publish(h, token, { 'index.html': 'base' });
    const id = first.body.artifactId;
    const created = await json(
      await h.fetch(`${APP}/api/v1/uploads`, {
        method: 'POST',
        headers: { ...bearer(), 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'site',
          artifactId: id,
          files: [
            { path: 'index.html', size: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
          ],
        }),
      }),
    );
    await publish(h, token, { 'index.html': 'someone else' }, { artifactId: id });
    if (created.plan.length > 0) {
      await h.fetch(created.plan[0].url, {
        method: 'PUT',
        headers: { ...created.plan[0].headers, ...bearer() },
        body: '',
      });
    }
    const late = await h.fetch(`${APP}/api/v1/uploads/${created.uploadId}/complete`, {
      method: 'POST',
      headers: bearer(),
    });
    expect(late.status).toBe(409);
    expect((await json(late)).error.code).toBe('VERSION_CONFLICT');
  });

  it('rejects forbidden files, credentials and tampered uploads', async () => {
    const forbidden = await publish(h, token, { 'index.html': 'x', '.env': 'A=1' });
    expect(forbidden.body.error.code).toBe('FORBIDDEN_FILE');
    const reserved = await publish(h, token, { 'index.html': 'x', '_artc/e1.js': 'x' });
    expect(reserved.body.error.code).toBe('FORBIDDEN_FILE');
    const secret = await publish(h, token, { 'index.html': 'key=AKIAABCDEFGHIJKLMNOP' });
    expect(secret.body.error).toMatchObject({ code: 'SECRET_DETECTED', details: { path: 'index.html' } });
    const allowed = await publish(h, token, { 'index.html': 'key=AKIAABCDEFGHIJKLMNOQ' }, { allowSecrets: true });
    expect(allowed.status).toBe(200);

    const content = Buffer.from('honest bytes');
    const created = await json(
      await h.fetch(`${APP}/api/v1/uploads`, {
        method: 'POST',
        headers: { ...bearer(), 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'file',
          files: [{ path: 'a.txt', size: content.length, sha256: (await import('./testing')).sha256(content) }],
        }),
      }),
    );
    const tampered = await h.fetch(created.plan[0].url, {
      method: 'PUT',
      headers: { ...created.plan[0].headers, ...bearer() },
      body: Buffer.from('HONEST BYTES'),
    });
    expect((await json(tampered)).error.code).toBe('BLOB_MISMATCH');
    const incomplete = await h.fetch(`${APP}/api/v1/uploads/${created.uploadId}/complete`, {
      method: 'POST',
      headers: bearer(),
    });
    expect((await json(incomplete)).error.code).toBe('UPLOAD_INCOMPLETE');
  });

  it('enforces the storage quota', async () => {
    const big = Buffer.alloc(1024 * 1024, 1);
    const result = await publish(h, token, { 'index.html': 'q', 'big.bin': big });
    expect(result.status).toBe(413);
    expect(result.body.error.code).toBe('QUOTA_EXCEEDED');
  });

  it('does not let viewers or anonymous callers publish', async () => {
    const anonymous = await h.fetch(`${APP}/api/v1/uploads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await json(anonymous)).error.code).toBe('LOGIN_REQUIRED');
    const { body } = await publish(h, token, { 'index.html': 'shared' }, { shares: ['guest@outside.example'] });
    expect(body.shares).toEqual(['guest@outside.example']);
    const guestWeb = await signIn(h, 'guest@outside.example');
    const guest = await cliToken(h, guestWeb);
    const denied = await publish(h, guest, { 'index.html': 'nope' });
    expect(denied.body.error.code).toBe('PUBLISH_NOT_ALLOWED');
    const list = await json(
      await h.fetch(`${APP}/api/v1/artifacts?scope=shared`, { headers: { authorization: `Bearer ${guest}` } }),
    );
    expect(list.artifacts.map((a: any) => a.id)).toContain(body.artifactId);
  });
});

describe('managing artifacts', () => {
  it('only lets the web app widen access', async () => {
    const { body } = await publish(h, token, { 'index.html': 'widen' });
    const id = body.artifactId;
    const viaCli = await h.fetch(`${APP}/api/v1/artifacts/${id}`, {
      method: 'PATCH',
      headers: { ...bearer(), 'content-type': 'application/json' },
      body: JSON.stringify({ visibility: 'link' }),
    });
    expect((await json(viaCli)).error.code).toBe('ACCESS_EXPAND_FORBIDDEN');
    const shareViaCli = await h.fetch(`${APP}/api/v1/artifacts/${id}/shares`, {
      method: 'POST',
      headers: { ...bearer(), 'content-type': 'application/json' },
      body: JSON.stringify({ add: ['x@team.example'] }),
    });
    expect((await json(shareViaCli)).error.code).toBe('ACCESS_EXPAND_FORBIDDEN');
    const noOrigin = await h.fetch(`${APP}/api/v1/artifacts/${id}`, {
      method: 'PATCH',
      headers: { cookie: web, 'content-type': 'application/json' },
      body: JSON.stringify({ visibility: 'link' }),
    });
    expect((await json(noOrigin)).error.code).toBe('CROSS_ORIGIN_REQUEST');
    const viaWeb = await h.fetch(`${APP}/api/v1/artifacts/${id}`, {
      method: 'PATCH',
      headers: { cookie: web, origin: APP, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ visibility: 'link' }),
    });
    expect((await json(viaWeb)).artifact.visibility).toBe('link');
    const narrowed = await publish(h, token, { 'index.html': 'widen' }, { artifactId: id, visibility: 'private' });
    expect(narrowed.body).toMatchObject({ visibility: 'private', unchanged: true });
  });

  it('rolls back, deletes, restores and purges', async () => {
    const first = await publish(h, token, { 'index.html': 'one' });
    const id = first.body.artifactId;
    await publish(h, token, { 'index.html': 'two' }, { artifactId: id });
    const rolled = await json(
      await h.fetch(`${APP}/api/v1/artifacts/${id}/rollback`, {
        method: 'POST',
        headers: { ...bearer(), 'content-type': 'application/json' },
        body: JSON.stringify({ version: 1 }),
      }),
    );
    expect(rolled.artifact.latestVersion).toBe(3);
    expect(rolled.artifact.versions[0]).toMatchObject({ number: 3, restoredFrom: 1 });
    expect(
      (await json(await h.fetch(`${APP}/api/v1/artifacts/${id}`, { method: 'DELETE', headers: bearer() }))).deleted,
    ).toBe(true);
    const deletedList = await json(await h.fetch(`${APP}/api/v1/artifacts?deleted=1`, { headers: bearer() }));
    expect(deletedList.artifacts.map((a: any) => a.id)).toContain(id);
    await h.fetch(`${APP}/api/v1/artifacts/${id}/restore`, { method: 'POST', headers: bearer() });
    const noConfirm = await h.fetch(`${APP}/api/v1/artifacts/${id}/purge`, {
      method: 'POST',
      headers: { ...bearer(), 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await json(noConfirm)).error.code).toBe('CONFIRMATION_REQUIRED');
    const purged = await h.fetch(`${APP}/api/v1/artifacts/${id}/purge`, {
      method: 'POST',
      headers: { ...bearer(), 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: id }),
    });
    expect((await json(purged)).purged).toBe(true);
    expect((await h.fetch(`${APP}/api/v1/artifacts/${id}`, { headers: bearer() })).status).toBe(404);
  });

  it('hides other people’s artifacts', async () => {
    const { body } = await publish(h, token, { 'index.html': 'mine' });
    const otherWeb = await signIn(h, 'other@team.example');
    const other = await cliToken(h, otherWeb);
    const res = await h.fetch(`${APP}/api/v1/artifacts/${body.artifactId}`, {
      headers: { authorization: `Bearer ${other}` },
    });
    expect(res.status).toBe(404);
    const del = await h.fetch(`${APP}/api/v1/artifacts/${body.artifactId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${other}` },
    });
    expect(del.status).toBe(404);
  });

  it('creates CI tokens in the web app only and accepts them for publishing', async () => {
    const viaCli = await h.fetch(`${APP}/api/v1/tokens`, {
      method: 'POST',
      headers: { ...bearer(), 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ci' }),
    });
    expect((await json(viaCli)).error.code).toBe('WEB_ONLY');
    const created = await json(
      await h.fetch(`${APP}/api/v1/tokens`, {
        method: 'POST',
        headers: { cookie: web, origin: APP, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'ci', expiresInDays: 30 }),
      }),
    );
    expect(created.token.key).toMatch(/^artc_/);
    const me = await json(await h.fetch(`${APP}/api/v1/me`, { headers: { 'x-api-key': created.token.key } }));
    expect(me).toMatchObject({ via: 'token', user: { email: 'owner@team.example' } });
  });
});
