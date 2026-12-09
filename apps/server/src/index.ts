// Entry point for Vercel Functions. Static files under public/ are served by the Vercel CDN on every host.
import { createDatabase } from '@artifact-center/db';
import { attachDatabasePool } from '@vercel/functions';
import { createApp, createAppContext } from './app';
import { loadConfig } from './config';

const config = loadConfig();
const handle = createDatabase(config.databaseUrl, { max: 5 });
// Lets Vercel's Fluid compute close idle pool clients before an instance is suspended.
attachDatabasePool(handle.pool);
const app = createApp(createAppContext(config, { db: handle.db }));

export default app;
