// Applies the database migrations to DATABASE_URL: `pnpm --filter @artifact-center/db migrate`.
import { createDatabase, runMigrations } from '../src/client';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const handle = createDatabase(url, { max: 1 });
try {
  await runMigrations(handle.db);
  console.log('Database migrations are up to date.');
} finally {
  await handle.close();
}
