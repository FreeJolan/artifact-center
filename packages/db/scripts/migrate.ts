// Applies the database migrations: `pnpm --filter @artifact-center/db migrate`.
// Uses DATABASE_URL_UNPOOLED when set: migrations need a direct connection, not a transaction-mode pooler.
import { createDatabase, runMigrations } from '../src/client';

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error('Neither DATABASE_URL_UNPOOLED nor DATABASE_URL is set.');
  process.exit(1);
}
const handle = createDatabase(url, { max: 1 });
try {
  await runMigrations(handle.db);
  console.log('Database migrations are up to date.');
} finally {
  await handle.close();
}
