import { fileURLToPath } from 'node:url';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  db: Database;
  pool: pg.Pool;
  close: () => Promise<void>;
}

export interface DatabaseOptions {
  /** Maximum pool size. Serverless functions share one pool per instance, so keep it small. */
  max?: number;
  /** Called with the duration of every query, in milliseconds. */
  onQuery?: (milliseconds: number) => void;
}

export function createDatabase(url: string, options: DatabaseOptions = {}): DatabaseHandle {
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  if (options.onQuery) {
    const report = options.onQuery;
    // Every query, inside transactions too, runs on a pooled client: time them there.
    pool.on('connect', (client) => {
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        const start = performance.now();
        const result = query(...args);
        if (result instanceof Promise) return result.finally(() => report(performance.now() - start));
        return result;
      };
    });
  }
  const db = drizzle({ client: pool, schema });
  return { db, pool, close: () => pool.end() };
}

/** The SQL migrations that ship with this package. Bundlers must copy this directory next to the output. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

export async function runMigrations(db: Database, migrationsFolder: string = MIGRATIONS_DIR): Promise<void> {
  await migrate(db, { migrationsFolder });
}
