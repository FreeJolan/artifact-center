import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from './args';

export interface Profile {
  token?: string;
  user?: { email: string; name: string; role: string };
  /** A sign-in started on this machine and not finished yet. */
  pending?: {
    deviceCode: string;
    userCode: string;
    url: string;
    interval: number;
    expiresAt: string;
    lastPolledAt?: string;
  };
  /** The user ran `logout`: publishing must not start a sign-in by itself. */
  loggedOut?: boolean;
}

interface CredentialsFile {
  servers?: Record<string, Profile>;
}

export function homeDir(env = process.env): string {
  return env.ARTIFACT_CENTER_HOME || path.join(os.homedir(), '.config', 'artifact-center');
}

const credentialsPath = () => path.join(homeDir(), 'credentials.json');

/**
 * The credentials file counts as empty only when it does not exist. When it cannot be read or is corrupted, stop:
 * treating it as empty would sign this machine out silently and could overwrite the user's credentials.
 */
async function readCredentials(): Promise<CredentialsFile> {
  const file = credentialsPath();
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new CliError(
      'CREDENTIALS_UNREADABLE',
      `Cannot read the credentials file ${file}: ${(error as Error).message}`,
    );
  }
  try {
    const data = JSON.parse(text) as unknown;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const servers = (data as CredentialsFile).servers;
      if (servers === undefined || (servers && typeof servers === 'object' && !Array.isArray(servers))) {
        return data as CredentialsFile;
      }
    }
  } catch {
    // reported below
  }
  throw new CliError(
    'CREDENTIALS_UNREADABLE',
    `The credentials file ${file} is corrupted. Fix it or delete it and sign in again.`,
  );
}

async function writeCredentials(data: CredentialsFile): Promise<void> {
  const file = credentialsPath();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, file);
}

export async function loadProfile(server: string): Promise<Profile> {
  return (await readCredentials()).servers?.[server] ?? {};
}

export async function updateProfile(server: string, mutate: (profile: Profile) => Profile): Promise<Profile> {
  const data = await readCredentials();
  const next = mutate({ ...(data.servers?.[server] ?? {}) });
  await writeCredentials({ ...data, servers: { ...(data.servers ?? {}), [server]: next } });
  return next;
}

/** Only https, except for local development. Returns the origin. */
export function normalizeServer(value: string): string {
  let url: URL;
  try {
    url = new URL(value.includes('://') ? value : `https://${value}`);
  } catch {
    throw new CliError('INVALID_SERVER', `Not a valid server address: ${value}`);
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new CliError('INVALID_SERVER', `The server must use https: ${value}`);
  }
  return url.origin;
}

/**
 * The server this CLI talks to: `--server`, then ARTIFACT_CENTER_SERVER, then the `server.json` that an instance
 * writes next to the CLI when it serves the skill.
 */
export async function resolveServer(option: string | undefined, env = process.env): Promise<string> {
  if (option) return normalizeServer(option);
  if (env.ARTIFACT_CENTER_SERVER) return normalizeServer(env.ARTIFACT_CENTER_SERVER);
  const here = path.dirname(fileURLToPath(import.meta.url));
  try {
    const data = JSON.parse(await fs.readFile(path.join(here, 'server.json'), 'utf8')) as { server?: unknown };
    if (typeof data.server === 'string' && data.server) return normalizeServer(data.server);
  } catch {
    // fall through
  }
  throw new CliError(
    'SERVER_NOT_CONFIGURED',
    'No server configured. Install the skill from your Artifact Center instance, or set ARTIFACT_CENTER_SERVER.',
  );
}

/** ARTIFACT_CENTER_TOKEN for CI. Set but empty is an error: never fall back to this machine's own sign-in silently. */
export function tokenFromEnv(env = process.env): string | null {
  if (env.ARTIFACT_CENTER_TOKEN === undefined) return null;
  const token = env.ARTIFACT_CENTER_TOKEN.trim();
  if (!token) {
    throw new CliError('TOKEN_EMPTY', 'ARTIFACT_CENTER_TOKEN is set but empty. Set it to an access token or unset it.');
  }
  return token;
}
