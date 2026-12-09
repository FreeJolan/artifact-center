import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  type ArtifactKind,
  DEFAULT_LIMITS,
  detectSecret,
  extractTitle,
  findHistoryRouter,
  forbiddenReason,
  isTextLike,
  MiB,
  validatePath,
} from '@artifact-center/core';
import { CliError } from './args';

export interface LocalFile {
  /** Path inside the artifact. */
  path: string;
  /** Path on this machine. */
  absolute: string;
  size: number;
  sha256: string;
}

export interface Collected {
  kind: ArtifactKind;
  files: LocalFile[];
  /** The page title of index.html, for new sites. */
  pageTitle: string | null;
  /** The first history-router marker found in the site's scripts. */
  historyRouter: { file: string; marker: string } | null;
}

/** Text files larger than this are not scanned locally (the server scans what it can too). */
const SCAN_LIMIT = 2 * MiB;

async function sha256Of(absolute: string): Promise<string> {
  const hash = createHash('sha256');
  const handle = await fs.open(absolute, 'r');
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk as Buffer);
  } finally {
    await handle.close().catch(() => {});
  }
  return hash.digest('hex');
}

function reject(relative: string, message: string, code = 'FORBIDDEN_FILE'): never {
  throw new CliError(code, message, { path: relative });
}

async function walk(
  root: string,
  allowSecrets: boolean,
): Promise<{ relative: string; absolute: string; size: number }[]> {
  const out: { relative: string; absolute: string; size: number }[] = [];
  const visit = async (dir: string, prefix: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        reject(
          relative,
          `Symbolic links are not uploaded: ${relative}. Replace it with the real file.`,
          'SYMLINK_NOT_ALLOWED',
        );
      }
      if (entry.isDirectory()) {
        const reason = forbiddenReason(`${relative}/x`, { allowSecrets });
        if (reason && (entry.name === '.git' || entry.name === 'node_modules')) reject(relative, reason.en);
        await visit(absolute, relative);
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = await fs.stat(absolute);
      out.push({ relative, absolute, size: stat.size });
    }
  };
  await visit(root, '');
  return out;
}

export async function collect(input: string, options: { allowSecrets?: boolean } = {}): Promise<Collected> {
  const allowSecrets = options.allowSecrets === true;
  const absolute = path.resolve(input);
  let stat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stat = await fs.lstat(absolute);
  } catch {
    throw new CliError('PATH_NOT_FOUND', `Nothing to publish at ${input}.`);
  }
  if (stat.isSymbolicLink())
    throw new CliError('SYMLINK_NOT_ALLOWED', `${input} is a symbolic link; publish the real path.`);

  let kind: ArtifactKind;
  let entries: { relative: string; absolute: string; size: number }[];
  if (stat.isDirectory()) {
    kind = 'site';
    entries = await walk(absolute, allowSecrets);
    if (!entries.some((entry) => entry.relative === 'index.html')) {
      throw new CliError(
        'INDEX_NOT_FOUND',
        `${input} has no index.html at its top level. Publish the build output directory, or a single file.`,
      );
    }
  } else if (stat.isFile()) {
    const name = path.basename(absolute);
    if (/\.html?$/i.test(name)) {
      // A single page is published as a site so the link opens it instead of downloading it.
      kind = 'site';
      entries = [{ relative: 'index.html', absolute, size: stat.size }];
    } else {
      kind = 'file';
      entries = [{ relative: name, absolute, size: stat.size }];
    }
  } else {
    throw new CliError('PATH_NOT_FOUND', `${input} is not a file or directory.`);
  }

  if (entries.length > DEFAULT_LIMITS.maxFiles) {
    throw new CliError('TOO_MANY_FILES', `${entries.length} files; the limit is ${DEFAULT_LIMITS.maxFiles}.`);
  }
  let total = 0;
  const files: LocalFile[] = [];
  let pageTitle: string | null = null;
  let historyRouter: Collected['historyRouter'] = null;
  for (const entry of entries) {
    try {
      validatePath(entry.relative);
    } catch {
      reject(entry.relative, `This file name cannot be published: ${entry.relative}`, 'INVALID_PATH');
    }
    const reason = forbiddenReason(entry.relative, { allowSecrets });
    if (reason)
      reject(entry.relative, `${reason.en}. ${allowSecrets ? '' : 'Leave it out of the published directory.'}`.trim());
    if (entry.size > DEFAULT_LIMITS.maxFileBytes) {
      reject(
        entry.relative,
        `${entry.relative} is larger than ${DEFAULT_LIMITS.maxFileBytes / MiB} MiB.`,
        'FILE_TOO_LARGE',
      );
    }
    total += entry.size;
    if (total > DEFAULT_LIMITS.maxTotalBytes) {
      throw new CliError(
        'ARTIFACT_TOO_LARGE',
        `The artifact is larger than ${DEFAULT_LIMITS.maxTotalBytes / MiB} MiB in total.`,
      );
    }
    const readText = isTextLike(entry.relative) && entry.size <= SCAN_LIMIT;
    if (readText) {
      const text = await fs.readFile(entry.absolute, 'utf8');
      if (!allowSecrets) {
        const found = detectSecret(text);
        if (found) {
          throw new CliError(
            'SECRET_DETECTED',
            `${entry.relative} looks like it contains a ${found.en}. Remove it, or publish with --allow-secrets only if the user explicitly asked to.`,
            { path: entry.relative, kind: found.en },
          );
        }
      }
      if (kind === 'site' && entry.relative === 'index.html') pageTitle = extractTitle(text);
      if (kind === 'site' && !historyRouter && /\.(?:m?js|cjs)$/i.test(entry.relative)) {
        const marker = findHistoryRouter(text);
        if (marker) historyRouter = { file: entry.relative, marker };
      }
    }
    files.push({
      path: entry.relative,
      absolute: entry.absolute,
      size: entry.size,
      sha256: await sha256Of(entry.absolute),
    });
  }
  return { kind, files, pageTitle, historyRouter };
}
