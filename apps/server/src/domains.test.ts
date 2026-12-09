// Custom domains (design "later", section 4), with DNS answers made up for the test.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHourlyCleanup } from './platform/api';
import { useResolver } from './services/domains';
import { cliToken, createHarness, type Harness, navigate, publish, signIn } from './testing';

let h: Harness;
let web: string;
let cli: string;
const TARGET = 'edge.example.net';
const records = {
  txt: new Map<string, string[]>(),
  cname: new Map<string, string[]>(),
  a: new Map<string, string[]>(),
};

beforeAll(async () => {
  useResolver({
    txt: async (name) => records.txt.get(name) ?? [],
    cname: async (name) => records.cname.get(name) ?? [],
    addresses: async (name) => records.a.get(name) ?? [],
  });
  h = await createHarness({ CUSTOM_DOMAINS: 'true', CUSTOM_DOMAIN_TARGET: TARGET });
  web = await signIn(h, 'owner@team.example');
  cli = await cliToken(h, web);
});
afterAll(async () => {
  await h?.close();
});

async function api(method: string, path: string, body?: unknown, via: 'web' | 'cli' = 'web') {
  const headers: Record<string, string> =
    via === 'web'
      ? { cookie: web, origin: h.appUrl, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }
      : { authorization: `Bearer ${cli}`, 'content-type': 'application/json' };
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const site = { 'index.html': '<!doctype html><title>Docs</title><p>custom docs</p>', 'app.js': 'console.log(1)' };

describe('custom domains', () => {
  it('are added to public artifacts, with the DNS records to create', async () => {
    const privateId = (await publish(h, cli, site)).body.artifactId;
    expect((await api('POST', `/artifacts/${privateId}/domains`, { domain: 'a.example.org' })).body.error.code).toBe(
      'DOMAIN_NEEDS_PUBLIC',
    );
    const id = (await publish(h, cli, site, { visibility: 'link' })).body.artifactId;
    expect((await api('POST', `/artifacts/${id}/domains`, { domain: 'docs.example.org' }, 'cli')).status).toBe(403);
    for (const bad of ['localhost', 'not a domain', '10.0.0.1', `x.${h.ctx.config.appHost.split(':')[0]}`]) {
      expect((await api('POST', `/artifacts/${id}/domains`, { domain: bad })).body.error.code, bad).toBe(
        'INVALID_DOMAIN',
      );
    }
    const added = (await api('POST', `/artifacts/${id}/domains`, { domain: 'https://Docs.Example.org/' })).body;
    expect(added.domain).toMatchObject({
      domain: 'docs.example.org',
      status: 'pending',
      records: {
        route: { type: 'CNAME', value: TARGET },
        verify: { type: 'TXT', name: '_artifact-center.docs.example.org' },
      },
    });
    expect((await api('POST', `/artifacts/${privateId}/domains`, { domain: 'docs.example.org' })).status).toBe(409);
    // Adding it again is harmless.
    expect((await api('POST', `/artifacts/${id}/domains`, { domain: 'docs.example.org' })).body.domain.records).toEqual(
      added.domain.records,
    );

    // Not served until the DNS checks out.
    expect((await h.fetch('http://docs.example.org/', { headers: navigate })).status).toBe(404);
    const pending = (await api('POST', `/artifacts/${id}/domains/docs.example.org/check`)).body.domain;
    expect(pending.status).toBe('pending');
    expect(pending.lastError).toContain('TXT record');

    records.txt.set('_artifact-center.docs.example.org', [added.domain.records.verify.value]);
    records.cname.set('docs.example.org', [`${TARGET}.`]);
    expect((await api('POST', `/artifacts/${id}/domains/docs.example.org/check`)).body.domain.status).toBe('active');

    // Served as a site of its own: no entry script, nothing under /_artc.
    const page = await h.fetch('http://docs.example.org/', { headers: navigate });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('custom docs');
    expect(html).not.toContain('/_artc/e1.js');
    expect((await h.fetch('http://docs.example.org/app.js')).status).toBe(200);
    expect((await h.fetch('http://docs.example.org/_artc/auth?t=x', { headers: navigate })).status).toBe(404);
    expect((await h.fetch(`${h.appUrl}/api/v1/domains/allowed?domain=docs.example.org`)).status).toBe(200);
    // Caddy asks over its own network, with the container's name as the host.
    expect((await h.fetch('http://artifact-center:8787/api/v1/domains/allowed?domain=docs.example.org')).status).toBe(
      200,
    );
    expect((await h.fetch(`${h.appUrl}/api/v1/domains/allowed?domain=other.example.org`)).status).toBe(404);

    // Made private: the domain stops serving at once.
    await api('PATCH', `/artifacts/${id}`, { visibility: 'private' });
    expect((await h.fetch('http://docs.example.org/', { headers: navigate })).status).toBe(404);
    await api('PATCH', `/artifacts/${id}`, { visibility: 'link' });
    expect((await h.fetch('http://docs.example.org/', { headers: navigate })).status).toBe(200);

    expect((await api('GET', `/artifacts/${id}/domains`)).body.domains).toHaveLength(1);
    expect((await api('DELETE', `/artifacts/${id}/domains/docs.example.org`)).body.removed).toBe('docs.example.org');
    expect((await h.fetch('http://docs.example.org/', { headers: navigate })).status).toBe(404);
  });

  it('accept an apex domain that has the target’s addresses', async () => {
    const id = (await publish(h, cli, site, { visibility: 'link' })).body.artifactId;
    const added = (await api('POST', `/artifacts/${id}/domains`, { domain: 'example.com' })).body.domain;
    records.txt.set('_artifact-center.example.com', [added.records.verify.value]);
    records.a.set(TARGET, ['203.0.113.10', '203.0.113.11']);
    records.a.set('example.com', ['203.0.113.11']);
    expect((await api('POST', `/artifacts/${id}/domains/example.com/check`)).body.domain.status).toBe('active');
    records.a.set('example.com', ['198.51.100.1']);
    expect((await api('POST', `/artifacts/${id}/domains/example.com/check`)).body.domain).toMatchObject({
      // One failed check is shown; the daily re-check stops the domain after two in a row.
      status: 'active',
      lastError: expect.stringContaining('does not point at'),
    });
  });

  it('go to whoever proves control, while other claims wait and expire', async () => {
    const mine = (await publish(h, cli, site, { visibility: 'link' })).body.artifactId;
    const squatter = (await publish(h, cli, site, { visibility: 'link' })).body.artifactId;
    // Someone claims a domain first, without control of it: it blocks nobody.
    await api('POST', `/artifacts/${squatter}/domains`, { domain: 'shop.example.org' });
    const claim = (await api('POST', `/artifacts/${mine}/domains`, { domain: 'shop.example.org' })).body.domain;
    records.txt.set('_artifact-center.shop.example.org', [claim.records.verify.value]);
    records.cname.set('shop.example.org', [TARGET]);
    expect((await api('POST', `/artifacts/${squatter}/domains/shop.example.org/check`)).body.domain.status).toBe(
      'pending',
    );
    expect((await api('POST', `/artifacts/${mine}/domains/shop.example.org/check`)).body.domain.status).toBe('active');
    expect((await api('GET', `/artifacts/${squatter}/domains`)).body.domains).toEqual([]);

    // Claims that never prove control go after a week.
    const stale = (await publish(h, cli, site, { visibility: 'link' })).body.artifactId;
    await api('POST', `/artifacts/${stale}/domains`, { domain: 'stale.example.org' });
    h.advance(8 * 86_400_000);
    const maintained = (await runHourlyCleanup(h.ctx)).domains;
    expect(maintained.expired).toBeGreaterThanOrEqual(1);
    expect((await api('GET', `/artifacts/${stale}/domains`)).body.domains).toEqual([]);

    // Active domains are checked again daily, and stop after two failed checks in a row.
    records.txt.delete('_artifact-center.shop.example.org');
    h.advance(86_400_000);
    expect((await runHourlyCleanup(h.ctx)).domains.stopped).toBe(0);
    expect((await api('GET', `/artifacts/${mine}/domains`)).body.domains[0]).toMatchObject({
      status: 'active',
      lastError: expect.stringContaining('TXT record'),
    });
    h.advance(86_400_000);
    expect((await runHourlyCleanup(h.ctx)).domains.stopped).toBe(1);
    expect((await h.fetch('http://shop.example.org/', { headers: navigate })).status).toBe(404);
    h.advance(-10 * 86_400_000);
  });

  it('can be removed by administrators', async () => {
    const id = (await publish(h, cli, site, { visibility: 'link' })).body.artifactId;
    await api('POST', `/artifacts/${id}/domains`, { domain: 'admin.example.org' });
    const admin = await signIn(h, 'admin@example.com');
    const removed = await h.fetch(`${h.appUrl}/api/v1/admin/domains/admin.example.org`, {
      method: 'DELETE',
      headers: { cookie: admin, origin: h.appUrl, 'sec-fetch-site': 'same-origin' },
    });
    expect(((await removed.json()) as any).removed).toBe(1);
  });
});
