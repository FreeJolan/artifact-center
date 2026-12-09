import type { Database } from '@artifact-center/db';
import type { BlobStore } from '@artifact-center/storage';
import type { Auth } from './auth/auth';
import type { Config } from './config';
import type { EmailSender } from './lib/email';

/** Everything a request handler needs. Created once per process. */
export interface AppContext {
  config: Config;
  db: Database;
  store: BlobStore;
  auth: Auth;
  sendEmail: EmailSender | null;
  now: () => Date;
  /** Server version, reported to the CLI so it can suggest upgrades. */
  version: string;
  /** Directory with the built skill (install.sh, artifact-center/), or null when it was not built. */
  skillRoot: string | null;
  /** Runs work after the response (emails, webhooks). Failures are logged, never thrown at the request. */
  defer: (task: Promise<unknown>) => void;
}
