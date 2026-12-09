import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDatabase, type DatabaseHandle, runMigrations } from './client';

/**
 * A fresh, migrated database for one test file. The server is either `TEST_DATABASE_URL` (CI uses a Postgres service
 * container) or the embedded Postgres that `tests/setup/postgres.ts` starts once per test run.
 */
export async function createTestDatabase(
  options: { onQueryStart?: () => (milliseconds: number) => void } = {},
): Promise<DatabaseHandle> {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) {
    throw new Error('TEST_DATABASE_URL is not set. Run tests through `pnpm test`, which starts Postgres for you.');
  }
  const name = `t_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(base);
  url.pathname = `/${name}`;
  const handle = createDatabase(url.toString(), { max: 3, onQueryStart: options.onQueryStart });
  await runMigrations(handle.db);
  return {
    ...handle,
    close: async () => {
      await handle.close();
      const cleanup = new pg.Client({ connectionString: base });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}
