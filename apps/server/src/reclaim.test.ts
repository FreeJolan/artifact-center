// Reclaiming stored bytes (design phase 3, section 4).
import { blobs, storageDeletions } from '@artifact-center/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHourlyCleanup } from './platform/api';
import { cliToken, createHarness, type Harness, publish, sha256, signIn } from './testing';

let h: Harness;
let web: string;
let cli: string;
const HOUR = 60 * 60_000;

beforeAll(async () => {
  h = await createHarness();
  web = await signIn(h, 'owner@team.example');
  cli = await cliToken(h, web);
});
afterAll(async () => {
  await h?.close();
});

async function purge(id: string) {
  const response = await h.fetch(`${h.appUrl}/api/v1/artifacts/${id}/purge`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cli}`, 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: id }),
  });
  expect(response.status).toBe(200);
}

async function blob(content: string) {
  const [row] = await h.ctx.db
    .select()
    .from(blobs)
    .where(eq(blobs.sha256, sha256(content)));
  return row ?? null;
}

/** Starts an upload the way the CLI does; returns the plan without uploading anything. */
async function start(files: Record<string, string>, artifactId?: string) {
  const manifest = Object.entries(files).map(([path, content]) => ({
    path,
    size: Buffer.byteLength(content),
    sha256: sha256(content),
  }));
  const response = await h.fetch(`${h.appUrl}/api/v1/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cli}`, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'site', files: manifest, artifactId }),
  });
  return (await response.json()) as any;
}

async function finish(plan: any, files: Record<string, string>) {
  const bySha = new Map(Object.values(files).map((content) => [sha256(content), content]));
  for (const item of plan.plan) {
    await h.fetch(item.url, {
      method: 'PUT',
      headers: { ...item.headers, authorization: `Bearer ${cli}` },
      body: bySha.get(item.sha256),
    });
  }
  const response = await h.fetch(`${h.appUrl}/api/v1/uploads/${plan.uploadId}/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cli}` },
  });
  return { status: response.status, body: (await response.json()) as any };
}

/** Runs the hourly job `hours` hours from now (the clock stays moved; `reset` puts it back). */
let moved = 0;
async function hourlyAfter(hours: number) {
  h.advance(hours * HOUR);
  moved += hours * HOUR;
  return runHourlyCleanup(h.ctx);
}
function reset() {
  h.advance(-moved);
  moved = 0;
}

describe('reclaiming stored bytes', () => {
  it('deletes the bytes of a purged artifact a day after nothing refers to them, and keeps shared ones', async () => {
    const only = '<!doctype html><p>only in the purged artifact</p>';
    const shared = 'body { color: teal }';
    const gone = (await publish(h, cli, { 'index.html': only, 'style.css': shared })).body.artifactId;
    await publish(h, cli, { 'index.html': '<p>stays</p>', 'style.css': shared });
    const key = (await blob(only))!.storageKey;
    await purge(gone);

    expect((await hourlyAfter(2)).reclaimed.marked).toBeGreaterThan(0);
    expect((await blob(only))!.orphanedAt).not.toBeNull();
    expect((await blob(shared))!.orphanedAt).toBeNull();
    // Still within the 24 hours.
    expect((await hourlyAfter(12)).reclaimed.deleted).toBe(0);

    const later = await hourlyAfter(13);
    expect(later.reclaimed).toMatchObject({ deleted: 1, bytes: Buffer.byteLength(only) });
    expect(await blob(only)).toBeNull();
    expect(await blob(shared)).not.toBeNull();
    expect(await h.ctx.store.head(key)).toBeNull();
    const [queued] = await h.ctx.db.select().from(storageDeletions).where(eq(storageDeletions.storageKey, key));
    expect(queued?.deletedAt).not.toBeNull();
    reset();
  });

  it('keeps blobs an open upload reuses until it expires', async () => {
    const reused = '<!doctype html><p>reused by the next upload</p>';
    const first = (await publish(h, cli, { 'index.html': reused })).body.artifactId;
    // The next upload reuses the page and adds a file; the page is not sent again.
    const files = { 'index.html': reused, 'extra.txt': 'new file' };
    const plan = await start(files);
    expect(plan.plan.map((item: any) => item.sha256)).toEqual([sha256('new file')]);
    await purge(first);

    await hourlyAfter(2);
    expect((await blob(reused))!.orphanedAt).toBeNull();
    await hourlyAfter(21);
    expect((await blob(reused))!.orphanedAt).toBeNull();
    const done = await finish(plan, files);
    expect(done.status).toBe(200);
    // Now a version refers to it: it is kept for good.
    await hourlyAfter(30);
    expect(await blob(reused)).not.toBeNull();
    reset();
  });

  it('fails a completion whose blob is gone, and the next publish sends it again', async () => {
    const page = '<!doctype html><p>vanishing</p>';
    await publish(h, cli, { 'index.html': page });
    const plan = await start({ 'index.html': page, 'b.txt': 'b' });
    await h.ctx.db.delete(blobs).where(eq(blobs.sha256, sha256(page)));
    const failed = await finish(plan, { 'index.html': page, 'b.txt': 'b' });
    expect(failed.body.error.code).toBe('CONTENT_GONE');
    const again = await publish(h, cli, { 'index.html': page, 'b.txt': 'b' });
    expect(again.status).toBe(200);
    expect(await blob(page)).not.toBeNull();
  });
});
