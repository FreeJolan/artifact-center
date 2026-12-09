// Notifications (design phase 2, section 4): the inbox, emails (with the 10-minute gap and the digest), webhooks.
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPrivateAddress } from './lib/webhook';
import { runHourlyCleanup } from './platform/api';
import { cliToken, createHarness, type Harness, publish, signIn } from './testing';

let h: Harness;
const web: Record<string, string> = {};
const cli: Record<string, string> = {};
let receiver: Server;
let hookUrl: string;
const received: { path: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      received.push({ path: req.url ?? '', headers: req.headers, body });
      res.writeHead(200).end('ok');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  h = await createHarness({ WEBHOOK_ALLOW_PRIVATE_NETWORKS: 'true' });
  for (const name of ['owner', 'reader']) {
    web[name] = await signIn(h, `${name}@team.example`);
    cli[name] = await cliToken(h, web[name]!);
  }
  await h.settle();
});
afterAll(async () => {
  await h?.close();
  await new Promise((resolve) => receiver.close(resolve));
});

async function call(who: string, method: string, path: string, body?: unknown) {
  const response = await h.fetch(`${h.appUrl}/api/v1${path}`, {
    method,
    headers: {
      cookie: web[who]!,
      origin: h.appUrl,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const page = { 'index.html': '<!doctype html><title>Plan</title><p>The plan</p>' };
const emailsTo = (address: string) => h.emails.filter((m) => m.to === address);

describe('notifications', () => {
  it('tell people about shares in the app and by email, including people without an account', async () => {
    const id = (await publish(h, cli.owner!, page, { title: 'Q3 plan' })).body.artifactId;
    await call('owner', 'POST', `/artifacts/${id}/shares`, { add: ['reader@team.example', 'new@elsewhere.example'] });
    await h.settle();
    const inbox = (await call('reader', 'GET', '/notifications')).body;
    expect(inbox.unread).toBe(1);
    expect(inbox.notifications[0]).toMatchObject({
      kind: 'share.added',
      artifactId: id,
      read: false,
      data: { title: 'Q3 plan', actor: 'owner@team.example' },
      text: { en: 'owner@team.example shared “Q3 plan” with you' },
    });
    expect(emailsTo('reader@team.example').at(-1)?.subject).toContain('shared “Q3 plan” with you');
    expect(emailsTo('new@elsewhere.example').at(-1)?.text).toContain(`/v/${id}`);
    // Nobody is told about their own actions.
    expect((await call('owner', 'GET', '/notifications')).body.unread).toBe(0);
  });

  it('tell owners about comments in the app, and by email only when they ask for it', async () => {
    const id = (await publish(h, cli.owner!, page, { title: 'Roadmap', shares: ['reader@team.example'] })).body
      .artifactId;
    await h.settle();
    const before = emailsTo('owner@team.example').length;
    await call('reader', 'POST', `/artifacts/${id}/comments`, { body: 'Looks good', anchor: { exact: 'The plan' } });
    await h.settle();
    const latest = (await call('owner', 'GET', '/notifications')).body.notifications[0];
    expect(latest).toMatchObject({ kind: 'comment.created', data: { quote: 'The plan', excerpt: 'Looks good' } });
    expect(emailsTo('owner@team.example').length).toBe(before);

    await call('owner', 'PUT', '/settings/notifications', { email: { 'comment.created': true } });
    await call('reader', 'POST', `/artifacts/${id}/comments`, { body: 'One more thing' });
    await h.settle();
    expect(emailsTo('owner@team.example').at(-1)?.text).toContain('One more thing');
  });

  it('send at most one email in ten minutes, and the rest in the hourly digest', async () => {
    const id = (await publish(h, cli.owner!, page, { title: 'Digest', shares: ['reader@team.example'] })).body
      .artifactId;
    await h.settle();
    const thread = (await call('reader', 'POST', `/artifacts/${id}/comments`, { body: 'Question' })).body.id;
    await h.settle();
    const count = emailsTo('reader@team.example').length;
    // The reader was emailed about the share moments ago: these answers wait.
    await call('owner', 'POST', `/comments/${thread}/replies`, { body: 'Answer one' });
    await call('owner', 'POST', `/comments/${thread}/replies`, { body: 'Answer two' });
    await h.settle();
    expect(emailsTo('reader@team.example').length).toBe(count);
    h.advance(11 * 60_000);
    await runHourlyCleanup(h.ctx);
    const digest = emailsTo('reader@team.example').at(-1)!;
    // Everything held back since the last email, including earlier shares.
    expect(digest.subject).toMatch(/\d+ new notifications/);
    expect(digest.text).toContain('Answer one');
    expect(digest.text).toContain('Answer two');
    h.advance(-11 * 60_000);
  });

  it('are marked read one by one or all at once', async () => {
    const list = (await call('reader', 'GET', '/notifications')).body;
    expect(list.unread).toBeGreaterThan(1);
    const after = (await call('reader', 'POST', '/notifications/read', { ids: [list.notifications[0].id] })).body;
    expect(after.unread).toBe(list.unread - 1);
    expect((await call('reader', 'POST', '/notifications/read', { all: true })).body.unread).toBe(0);
  });

  it('are not sent to people who can no longer read the artifact', async () => {
    const id = (await publish(h, cli.owner!, page, { title: 'Narrowed', shares: ['reader@team.example'] })).body
      .artifactId;
    const thread = (await call('reader', 'POST', `/artifacts/${id}/comments`, { body: 'A question' })).body.id;
    await call('owner', 'POST', `/artifacts/${id}/shares`, { remove: ['reader@team.example'] });
    await h.settle();
    const before = (await call('reader', 'GET', '/notifications')).body.notifications.length;
    await call('owner', 'POST', `/comments/${thread}/replies`, { body: 'Secret answer' });
    await h.settle();
    const after = (await call('reader', 'GET', '/notifications')).body.notifications;
    expect(after.length).toBe(before);
    expect(JSON.stringify(after)).not.toContain('Secret answer');
  });

  it('tell people they were added to a team', async () => {
    await call('owner', 'POST', '/teams', { slug: 'growth', name: 'Growth' });
    await call('owner', 'POST', '/teams/growth/members', {
      invite: [{ email: 'reader@team.example' }, { email: 'later@elsewhere.example' }],
    });
    await h.settle();
    const latest = (await call('reader', 'GET', '/notifications')).body.notifications[0];
    expect(latest).toMatchObject({ kind: 'team.invited', data: { team: 'Growth', teamSlug: 'growth' } });
    expect(emailsTo('later@elsewhere.example').at(-1)?.subject).toContain('added you to the team Growth');
  });
});

describe('webhooks', () => {
  it('post signed JSON, Slack and Feishu messages, and keep the last status', async () => {
    const saved = (await call('reader', 'PUT', '/settings/notifications', { webhook: { url: `${hookUrl}/json` } }))
      .body;
    expect(saved.secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(saved.webhook).toMatchObject({ url: `${hookUrl}/json`, format: 'json', hasSecret: true });

    const id = (await publish(h, cli.owner!, page, { title: 'Hooked', shares: ['reader@team.example'] })).body
      .artifactId;
    await h.settle();
    const hit = received.filter((r) => r.path === '/json').at(-1)!;
    const body = JSON.parse(hit.body);
    expect(body).toMatchObject({
      event: 'share.added',
      artifact: { id, title: 'Hooked' },
      actor: { email: 'owner@team.example' },
    });
    const timestamp = hit.headers['x-artifact-center-timestamp'] as string;
    const expected = `sha256=${createHmac('sha256', saved.secret).update(`${timestamp}.${hit.body}`).digest('hex')}`;
    expect(hit.headers['x-artifact-center-signature']).toBe(expected);
    expect((await call('reader', 'GET', '/settings/notifications')).body.webhook.lastStatus).toBe('ok 200');

    await call('reader', 'PUT', '/settings/notifications', { webhook: { url: `${hookUrl}/slack`, format: 'slack' } });
    expect((await call('reader', 'POST', '/settings/notifications/test')).body.ok).toBe(true);
    expect(JSON.parse(received.filter((r) => r.path === '/slack').at(-1)!.body).text).toContain(
      'test from Artifact Center',
    );

    await call('reader', 'PUT', '/settings/notifications', {
      webhook: { url: `${hookUrl}/feishu`, format: 'feishu', secret: 'lark-secret' },
    });
    await call('reader', 'POST', '/settings/notifications/test');
    const lark = JSON.parse(received.filter((r) => r.path === '/feishu').at(-1)!.body);
    expect(lark.msg_type).toBe('text');
    expect(lark.sign).toBe(createHmac('sha256', `${lark.timestamp}\nlark-secret`).update('').digest('base64'));
  });

  it('escape what people wrote for Slack and Feishu', async () => {
    await call('reader', 'PUT', '/settings/notifications', { webhook: { url: `${hookUrl}/slack2`, format: 'slack' } });
    const id = (await publish(h, cli.owner!, page, { title: 'Mention <!channel>', shares: ['reader@team.example'] }))
      .body.artifactId;
    await h.settle();
    const slack = JSON.parse(received.filter((r) => r.path === '/slack2').at(-1)!.body).text as string;
    expect(slack).toContain('Mention &lt;!channel&gt;');
    expect(slack).toContain(`/v/${id}`);

    await call('reader', 'PUT', '/settings/notifications', {
      webhook: { url: `${hookUrl}/feishu2`, format: 'feishu' },
    });
    await publish(h, cli.owner!, page, { title: '<at user_id="all">all</at>', shares: ['reader@team.example'] });
    await h.settle();
    const lark = JSON.parse(received.filter((r) => r.path === '/feishu2').at(-1)!.body).content.text as string;
    expect(lark).not.toMatch(/<at/);
    expect(lark).toContain('<\u200bat user_id');
  });

  it('reach host names (the address is pinned for both families)', async () => {
    // Listen on the same port on 127.0.0.1 and, where the machine has it, ::1, since `localhost` may resolve to either.
    const port = Number(new URL(hookUrl).port);
    const extra = createServer((req, res) => {
      received.push({ path: req.url ?? '', headers: req.headers, body: '' });
      res.writeHead(200).end('ok');
    });
    await new Promise<void>((resolve) => extra.once('error', () => resolve()).listen(port, '::1', resolve));
    try {
      await call('reader', 'PUT', '/settings/notifications', {
        webhook: { url: `http://localhost:${port}/named`, format: 'json' },
      });
      const test = (await call('reader', 'POST', '/settings/notifications/test')).body;
      expect(test).toMatchObject({ ok: true, status: 'ok 200' });
    } finally {
      await new Promise((resolve) => extra.close(resolve));
    }
  });

  it('tell a team’s webhook about comments on the team’s artifacts', async () => {
    await call('owner', 'PUT', '/teams/growth/webhook', { url: `${hookUrl}/team`, format: 'json' });
    expect((await call('reader', 'PUT', '/teams/growth/webhook', { url: `${hookUrl}/x` })).status).toBe(403);
    const id = (await publish(h, cli.owner!, page, { team: 'growth', title: 'Team doc' })).body.artifactId;
    await call('reader', 'POST', `/artifacts/${id}/comments`, { body: 'For the team' });
    await h.settle();
    const hit = JSON.parse(received.filter((r) => r.path === '/team').at(-1)!.body);
    expect(hit).toMatchObject({
      event: 'comment.created',
      team: { slug: 'growth' },
      comment: { body: 'For the team' },
    });
  });

  it('refuse addresses inside the network unless the instance allows them', async () => {
    const strict = await createHarness();
    try {
      const session = await signIn(strict, 'owner@team.example');
      const set = async (url: string) =>
        (
          (await (
            await strict.fetch(`${strict.appUrl}/api/v1/settings/notifications`, {
              method: 'PUT',
              headers: {
                cookie: session,
                origin: strict.appUrl,
                'sec-fetch-site': 'same-origin',
                'content-type': 'application/json',
              },
              body: JSON.stringify({ webhook: { url } }),
            })
          ).json()) as any
        ).error?.code ?? 'saved';
      expect(await set('http://hooks.example.com/x')).toBe('INVALID_WEBHOOK');
      expect(await set('https://127.0.0.1/x')).toBe('INVALID_WEBHOOK');
      expect(await set('https://hooks.example.com:8443/x')).toBe('INVALID_WEBHOOK');
      // A name that resolves to this machine is saved, but refused when called.
      expect(await set('https://localhost/x')).toBe('saved');
      const test = (await (
        await strict.fetch(`${strict.appUrl}/api/v1/settings/notifications/test`, {
          method: 'POST',
          headers: { cookie: session, origin: strict.appUrl, 'sec-fetch-site': 'same-origin' },
        })
      ).json()) as any;
      expect(test.ok).toBe(false);
      expect(test.status).toContain('private address');
    } finally {
      await strict.close();
    }
    for (const address of [
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '100.64.0.1',
      '64:ff9b::a00:5',
      '64:ff9b::10.0.0.5',
      '64:ff9b:1::1',
      '2002:a00:1::1',
      '::a00:1',
      '2001::1',
      'not an address',
    ]) {
      expect(isPrivateAddress(address)).toBe(true);
    }
    for (const address of [
      '93.184.216.34',
      '2606:4700::6810:84e5',
      '8.8.8.8',
      '64:ff9b::5db8:d822',
      '2002:5db8:d822::1',
    ])
      expect(isPrivateAddress(address)).toBe(false);
  });
});
