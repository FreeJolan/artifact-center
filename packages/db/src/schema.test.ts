import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from './client';
import { artifactShares, artifacts, user, versions } from './schema';
import { createTestDatabase } from './testing';

let handle: DatabaseHandle;

beforeAll(async () => {
  handle = await createTestDatabase();
});

afterAll(async () => {
  await handle?.close();
});

async function insertUser(id: string) {
  await handle.db.insert(user).values({ id, name: id, email: `${id}@example.com`, emailVerified: true });
}

describe('schema', () => {
  it('applies the migrations and gives new users the viewer role', async () => {
    await insertUser('u1');
    const [row] = await handle.db.select().from(user).where(eq(user.id, 'u1'));
    expect(row?.role).toBe('viewer');
    expect(row?.roleSource).toBe('auto');
  });

  it('moves the latest-version pointer only from the expected base version', async () => {
    await insertUser('u2');
    await handle.db.insert(artifacts).values({
      id: 'k3x9abcd1234',
      ownerId: 'u2',
      kind: 'site',
      title: 'Report',
      latestVersion: 1,
      versionSeq: 1,
    });
    const bump = (base: number) =>
      handle.db
        .update(artifacts)
        .set({ latestVersion: sql`${artifacts.versionSeq} + 1`, versionSeq: sql`${artifacts.versionSeq} + 1` })
        .where(and(eq(artifacts.id, 'k3x9abcd1234'), eq(artifacts.latestVersion, base)))
        .returning({ latestVersion: artifacts.latestVersion });
    expect(await bump(1)).toEqual([{ latestVersion: 2 }]);
    expect(await bump(1)).toEqual([]);
  });

  it('deletes versions and shares with their artifact', async () => {
    await handle.db.insert(versions).values({
      artifactId: 'k3x9abcd1234',
      number: 1,
      contentHash: 'h',
      fileCount: 1,
      totalBytes: 1,
      routing: 'static',
      createdBy: 'u2',
    });
    await handle.db
      .insert(artifactShares)
      .values({ artifactId: 'k3x9abcd1234', email: 'a@example.com', createdBy: 'u2' });
    await handle.db.delete(artifacts).where(eq(artifacts.id, 'k3x9abcd1234'));
    expect(await handle.db.select().from(versions)).toEqual([]);
    expect(await handle.db.select().from(artifactShares)).toEqual([]);
  });
});
