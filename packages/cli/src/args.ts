/** A failure the CLI reports as `{ ok: false, error: { code, message, details } }`. Messages are English. */
export class CliError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.details = details;
  }
}

const VALUE_FLAGS = new Set([
  '--update',
  '--title',
  '--server',
  '--share',
  '--wait',
  '--revoke',
  '--team',
  '--text',
  '--agent',
  '--description',
  '--tags',
  '--tag',
  '--search',
  '--lang',
  '--rename',
  '--to',
  '--add',
  '--remove',
]);
const BOOLEAN_FLAGS = new Set([
  '--link',
  '--private',
  '--spa',
  '--static',
  '--allow-secrets',
  '--force',
  '--complete',
  '--shared',
  '--all',
  '--purge',
  '--on',
  '--off',
  '--untagged',
  '--help',
  '--version',
]);

export interface ParsedArgs {
  positional: string[];
  /** The last value of each option. */
  options: Record<string, string | boolean>;
  /** Every value of each option that takes one, in order (`--tag a --tag b`). */
  lists: Record<string, string[]>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const options: Record<string, string | boolean> = {};
  const lists: Record<string, string[]> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === '-h') {
      options.help = true;
      continue;
    }
    if (token === '-v') {
      options.version = true;
      continue;
    }
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    const flag = eq === -1 ? token : token.slice(0, eq);
    const inline = eq === -1 ? undefined : token.slice(eq + 1);
    const key = flag.slice(2);
    if (BOOLEAN_FLAGS.has(flag)) {
      if (inline !== undefined)
        throw new CliError('INVALID_ARGUMENT', `${flag} does not take a value; remove =${inline}.`);
      options[key] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag))
      throw new CliError('INVALID_ARGUMENT', `Unknown option: ${flag}. Run --help for the list.`);
    const value = inline ?? argv[index + 1];
    if (value === undefined || (inline === undefined && value.startsWith('--'))) {
      throw new CliError('INVALID_ARGUMENT', `${flag} needs a value.`);
    }
    if (inline === undefined) index += 1;
    options[key] = value;
    lists[key] = [...(lists[key] ?? []), value];
  }
  return { positional, options, lists };
}

/** Tags from repeated or comma-separated options (`--tag a --tag b,c`), without `#` and empty ones. */
export function splitTags(values: string[] | undefined): string[] {
  return [
    ...new Set(
      (values ?? [])
        .flatMap((value) => value.split(/[,，\s]+/))
        .map((tag) => tag.trim().replace(/^#/, '').toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function splitEmails(value: string): string[] {
  const emails = value
    .split(/[\s,;]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const invalid = emails.filter((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  if (invalid.length > 0) {
    throw new CliError('INVALID_ARGUMENT', `--share takes email addresses; not an email: ${invalid.join(', ')}`);
  }
  return [...new Set(emails)];
}
