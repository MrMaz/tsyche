import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

import type { LoadIssue } from './checker';
import { type JsonIssue, decodeUtf8, parseJsonDetailed } from './json';
import type { Ledger, LedgerRecord } from './types';

/**
 * A loaded ledger, with any problem found while loading it.
 */
export interface LoadedLedger {
  ledger: Ledger;
  /**
   * Problems found while loading: each is an invariant 1 failure when checked.
   */
  issues: LoadIssue[];
  /**
   * For a directory ledger: the record file name of each record, in order.
   */
  files?: string[];
}

/**
 * Thrown when a ledger can't be loaded at all (missing manifest, not JSON...).
 */
export class LedgerLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LedgerLoadError';
  }
}

/**
 * Record file names: `<digits>-<name>.alr.json`; order is the numeric prefix, and the name carries no meaning.
 */
export const RECORD_FILE = /^(\d+)-(.+)\.alr\.json$/;
const MANIFEST_KEYS = new Set([
  '$schema',
  '$comment',
  'assuranceLedger',
  'namespace',
]);

/**
 * Parse a file's bytes as JSON, collecting I-JSON issues. Throws LedgerLoadError if it isn't JSON.
 */
function parseBytes(
  bytes: Uint8Array,
  file: string,
): { value: unknown; issues: JsonIssue[] } {
  const text = decodeUtf8(bytes);
  if (text === undefined) throw new LedgerLoadError(`${file}: not valid UTF-8`);
  try {
    return parseJsonDetailed(text);
  } catch (e) {
    throw new LedgerLoadError(`${file}: ${(e as Error).message}`);
  }
}

/**
 *
 */
function manifestFrom(
  value: unknown,
  file: string,
  issues: LoadIssue[],
): Pick<Ledger, '$schema' | '$comment' | 'assuranceLedger' | 'namespace'> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new LedgerLoadError(`${file}: the manifest is not a JSON object`);
  const m = value as Record<string, unknown>;
  for (const k of Object.keys(m))
    if (!MANIFEST_KEYS.has(k))
      issues.push({ reason: `manifest has unknown member "${k}"`, file });
  return {
    ...(typeof m.$schema === 'string' ? { $schema: m.$schema } : {}),
    ...(typeof m.$comment === 'string' ? { $comment: m.$comment } : {}),
    assuranceLedger: m.assuranceLedger as string,
    namespace: m.namespace as string,
  };
}

/**
 * Source of the files of a ledger directory: the file system or a git revision.
 */
interface DirSource {
  exists(rel: string): boolean;
  read(rel: string): Uint8Array;
  list(rel: string): string[];
  label(rel: string): string;
}

/**
 *
 */
function loadFromSource(src: DirSource): LoadedLedger {
  const issues: LoadIssue[] = [];
  if (!src.exists('ledger.json'))
    throw new LedgerLoadError(`${src.label('ledger.json')}: not found`);
  const manifest = parseBytes(
    src.read('ledger.json'),
    src.label('ledger.json'),
  );
  for (const i of manifest.issues)
    issues.push({
      reason: `not I-JSON: ${i.pointer} ${i.reason}`,
      file: 'ledger.json',
    });
  const head = manifestFrom(manifest.value, src.label('ledger.json'), issues);

  const names = src.exists('ledger') ? src.list('ledger') : [];
  const entries: { n: number; name: string }[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue; // dotfiles such as .gitkeep are allowed and ignored
    const m = RECORD_FILE.exec(name);
    if (!m) {
      issues.push({
        reason: `ledger/${name} is not a record file named <digits>-<name>.alr.json; only such files and dotfiles may be in ledger/`,
        file: `ledger/${name}`,
      });
      continue;
    }
    entries.push({ n: Number(m[1]), name });
  }
  entries.sort(
    (a, b) => a.n - b.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  for (let k = 1; k < entries.length; k++) {
    if (entries[k].n === entries[k - 1].n) {
      issues.push({
        reason: `record files ${entries[k - 1].name} and ${entries[k].name} have the same number; renumber one`,
        file: `ledger/${entries[k].name}`,
      });
    }
  }

  const records: LedgerRecord[] = [];
  const files: string[] = [];
  entries.forEach(({ name }, index) => {
    const rel = `ledger/${name}`;
    const parsed = parseBytes(src.read(rel), src.label(rel));
    const id = (parsed.value as { id?: unknown } | null)?.id;
    for (const i of parsed.issues) {
      issues.push({
        reason: `not I-JSON: ${i.pointer || '/'} ${i.reason}`,
        file: rel,
        index,
        ...(typeof id === 'string' ? { record: id } : {}),
      });
    }
    records.push(parsed.value as LedgerRecord);
    files.push(name);
  });
  return { ledger: { ...head, records }, issues, files };
}

/**
 * Load a ledger directory: `ledger.json` (namespace and version) plus
 * `ledger/<digits>-<name>.alr.json`, one record per file, ordered by
 * number. `path` may be the `.assurance` directory or a directory containing one.
 */
export function loadLedgerDir(path: string): LoadedLedger {
  const dir =
    !existsSync(join(path, 'ledger.json')) &&
    existsSync(join(path, '.assurance', 'ledger.json'))
      ? join(path, '.assurance')
      : path;
  return loadFromSource({
    exists: (rel) => existsSync(join(dir, rel)),
    read: (rel) => readFileSync(join(dir, rel)),
    list: (rel) => readdirSync(join(dir, rel)),
    label: (rel) => join(dir, rel),
  });
}

/**
 *
 */
function fromSingleDocument(
  value: unknown,
  file: string,
  jsonIssues: JsonIssue[],
): LoadedLedger {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new LedgerLoadError(`${file}: not a JSON object`);
  const doc = value as Record<string, unknown>;
  if (!Array.isArray(doc.records))
    throw new LedgerLoadError(`${file}: has no records array`);
  const records = doc.records as LedgerRecord[];
  const issues: LoadIssue[] = [];
  for (const i of jsonIssues) {
    const m = /^\/records\/(\d+)/.exec(i.pointer);
    const index = m ? Number(m[1]) : undefined;
    const id =
      index !== undefined
        ? (records[index] as { id?: unknown } | undefined)?.id
        : undefined;
    issues.push({
      reason: `not I-JSON: ${i.pointer || '/'} ${i.reason}`,
      ...(index !== undefined ? { index } : {}),
      ...(typeof id === 'string' ? { record: id } : {}),
    });
  }
  for (const k of Object.keys(doc)) {
    if (
      ![
        '$schema',
        '$comment',
        'assuranceLedger',
        'namespace',
        'records',
      ].includes(k)
    )
      issues.push({ reason: `ledger has unknown member "${k}"` });
  }
  return { ledger: doc as unknown as Ledger, issues };
}

/**
 * Load a single-document ledger: `{ assuranceLedger, namespace, records }`.
 */
export function loadLedgerFile(path: string): LoadedLedger {
  const parsed = parseBytes(readFileSync(path), path);
  return fromSingleDocument(parsed.value, path, parsed.issues);
}

/**
 * Load a ledger from a directory or a single file, whichever `path` is.
 */
export function loadLedger(path: string): LoadedLedger {
  return statSync(path).isDirectory()
    ? loadLedgerDir(path)
    : loadLedgerFile(path);
}

/**
 *
 */
function git(repoDir: string, args: string[]): Buffer {
  return execFileSync('git', ['-C', repoDir, ...args], {
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * The commit a revision resolves to, or undefined if it doesn't resolve to a commit.
 */
export function resolveGitRev(
  repoDir: string,
  rev: string,
): string | undefined {
  if (!rev || rev.startsWith('-')) return undefined;
  try {
    return (
      git(repoDir, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${rev}^{commit}`,
      ])
        .toString('utf8')
        .trim() || undefined
    );
  } catch {
    return undefined;
  }
}

/**
 *
 */
function gitObjectType(
  repoDir: string,
  rev: string,
  path: string,
): string | undefined {
  try {
    return git(repoDir, ['cat-file', '-t', `${rev}:${path}`])
      .toString('utf8')
      .trim();
  } catch {
    return undefined;
  }
}

/**
 * Load a ledger as it was at a git revision, using only read-only git
 * commands (`cat-file`, `ls-tree`, `show`). `ledgerPath` is relative to the
 * repository root: a ledger directory or a single-document file. Returns
 * `null` if that revision has no ledger there: nothing at the path, or a
 * directory with neither `ledger.json` nor `ledger/` (a legitimate empty base). Throws {@link LedgerLoadError} if `rev` doesn't resolve to a commit:
 * an unresolvable base must never read as an empty one.
 */
export function loadLedgerAtGitRev(
  repoDir: string,
  rev: string,
  ledgerPath: string,
): LoadedLedger | null {
  const commit = resolveGitRev(repoDir, rev);
  if (!commit)
    throw new LedgerLoadError(
      `git revision ${rev} does not resolve to a commit in ${repoDir}`,
    );
  rev = commit;
  const normalized = posix
    .normalize(ledgerPath.split('\\').join('/'))
    .replace(/\/+$/, '');
  const base =
    normalized === '' || normalized === '.'
      ? '.'
      : normalized.replace(/^\.\//, '');
  const type = gitObjectType(repoDir, rev, base === '.' ? '' : base);
  if (type === undefined) return null;
  const at = (rel: string) => (base === '.' ? rel : `${base}/${rel}`);
  if (type === 'blob') {
    const parsed = parseBytes(
      git(repoDir, ['show', `${rev}:${base}`]),
      `${rev}:${base}`,
    );
    return fromSingleDocument(parsed.value, `${rev}:${base}`, parsed.issues);
  }
  if (type !== 'tree')
    throw new LedgerLoadError(`${rev}:${base}: is a ${type}, not a ledger`);
  let dir = base;
  if (
    !gitObjectType(repoDir, rev, at('ledger.json')) &&
    gitObjectType(repoDir, rev, at('.assurance/ledger.json'))
  )
    dir = at('.assurance');
  const p = (rel: string) => (dir === '.' ? rel : `${dir}/${rel}`);
  // Only regular files count: a symlink would point outside this revision's
  // ledger, and a directory or submodule holds no record.
  const top = treeEntries(repoDir, rev, dir);
  const manifest = top.find((e) => e.name === 'ledger.json');
  if (manifest && !isRegular(manifest))
    throw new LedgerLoadError(
      `${rev}:${p('ledger.json')}: is a ${kindOf(manifest)}, not a file`,
    );
  const ledgerEntry = top.find((e) => e.name === 'ledger');
  // A directory with neither (only a config, say, or the repository root before
  // the ledger is added) holds no ledger yet: an empty base, like a missing path.
  if (!manifest && !ledgerEntry) return null;
  const issues: LoadIssue[] = [];
  const names: string[] = [];
  if (ledgerEntry && ledgerEntry.type !== 'tree') {
    issues.push({
      reason: `ledger is a ${kindOf(ledgerEntry)}, not a directory`,
      file: 'ledger',
    });
  } else if (ledgerEntry) {
    for (const e of treeEntries(repoDir, rev, p('ledger'))) {
      if (e.name.startsWith('.')) continue; // dotfiles are ignored, as on disk
      if (isRegular(e)) names.push(e.name);
      else
        issues.push({
          reason: `ledger/${e.name} is a ${kindOf(e)}; only regular files may be in ledger/`,
          file: `ledger/${e.name}`,
        });
    }
  }
  const loaded = loadFromSource({
    exists: (rel) =>
      rel === 'ledger'
        ? ledgerEntry?.type === 'tree'
        : gitObjectType(repoDir, rev, p(rel)) !== undefined,
    read: (rel) => git(repoDir, ['show', `${rev}:${p(rel)}`]),
    list: () => names,
    label: (rel) => `${rev}:${p(rel)}`,
  });
  return issues.length
    ? { ...loaded, issues: [...loaded.issues, ...issues] }
    : loaded;
}

interface TreeEntry {
  mode: string;
  type: string;
  name: string;
}

/**
 * The entries of one tree at a revision (`git ls-tree -z`, not recursive).
 */
function treeEntries(repoDir: string, rev: string, path: string): TreeEntry[] {
  return git(repoDir, ['ls-tree', '-z', `${rev}:${path === '.' ? '' : path}`])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode = '', type = ''] = line.slice(0, tab).split(' ');
      return { mode, type, name: line.slice(tab + 1) };
    });
}

/**
 *
 */
function isRegular(e: TreeEntry): boolean {
  return e.type === 'blob' && (e.mode === '100644' || e.mode === '100755');
}

/**
 *
 */
function kindOf(e: TreeEntry): string {
  if (e.mode === '120000') return 'symlink';
  if (e.type === 'tree') return 'directory';
  if (e.type === 'commit') return 'submodule';
  return `${e.type} (mode ${e.mode})`;
}
