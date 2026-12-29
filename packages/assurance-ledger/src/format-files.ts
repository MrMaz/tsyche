import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';

import { FormatError, type FormatFile, type FormatProblem } from './formats';
import { errorMessage, isObject } from './guards';
import { decodeUtf8 } from './json';

/**
 * Lists what an export wrote, in the directory it wrote to. A later export overwrites and deletes only those files.
 */
export const EXPORT_MANIFEST = '.assurance-export.json';

/**
 * Read the files under a directory, in path order. Names starting with `.`
 * are skipped, and so are symbolic links, which could lead out of it. What
 * can't be read is a problem, and doesn't stop the rest.
 */
export function readTree(
  root: string,
  accepts: (path: string) => boolean = () => true,
): { files: FormatFile[]; problems: FormatProblem[] } {
  const files: FormatFile[] = [];
  const problems: FormatProblem[] = [];
  const attempt = <T>(path: string, read: () => T): T | undefined => {
    try {
      return read();
    } catch (e) {
      problems.push({ path: path || '.', reason: errorMessage(e) });
      return undefined;
    }
  };
  const walk = (prefix: string) => {
    const entries = attempt(prefix, () =>
      readdirSync(join(root, prefix), { withFileTypes: true }),
    );
    for (const e of entries ?? []) {
      if (e.name.startsWith('.')) continue;
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path);
      else if (e.isFile() && accepts(path)) {
        const bytes = attempt(path, () => readFileSync(join(root, path)));
        if (!bytes) continue;
        const text = decodeUtf8(bytes);
        if (text === undefined) problems.push({ path, reason: 'not UTF-8' });
        else files.push({ path, text });
      }
    }
  };
  walk('');
  const byPath = (a: { path: string }, b: { path: string }) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  return { files: files.sort(byPath), problems: problems.sort(byPath) };
}

/**
 * Whether a path stays in its tree: relative, `/`-separated, with no empty, `.`- or `..`-like part.
 */
function isTreePath(path: string): boolean {
  return (
    !path.includes('\\') &&
    !/^[A-Za-z]:/.test(path) &&
    path.split('/').every((p) => p !== '' && !p.startsWith('.'))
  );
}

interface Manifest {
  format: unknown;
  namespace: unknown;
  files: string[];
}

/**
 * The list of what an export to `dir` wrote; undefined when there was no export.
 */
function readManifest(dir: string): Manifest | undefined {
  const file = join(dir, EXPORT_MANIFEST);
  if (!existsSync(file)) return undefined;
  let m: unknown;
  try {
    m = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    m = undefined;
  }
  const files: unknown[] | undefined =
    isObject(m) && Array.isArray(m.files) ? m.files : undefined;
  const paths = files?.filter(
    (p): p is string => typeof p === 'string' && isTreePath(p),
  );
  if (!isObject(m) || !files || paths?.length !== files.length)
    throw new FormatError(`${file} is not a list of exported files`);
  return { format: m.format, namespace: m.namespace, files: paths };
}

/**
 * The files the last export to `out` wrote; none when there was no export.
 */
function listedFiles(
  out: string,
  what: { format: string; namespace: string },
): string[] {
  const m = readManifest(out);
  if (!m) return [];
  if (m.format !== what.format || m.namespace !== what.namespace)
    throw new FormatError(
      `${out} holds an export of ${String(m.namespace)} as ${String(m.format)}; export to another directory`,
    );
  return m.files;
}

/**
 * The files of a tree that no export wrote, whether into it, into a directory inside it or into one above it.
 */
export function withoutExports(
  root: string,
  files: readonly FormatFile[],
): FormatFile[] {
  const lists = new Map<string, ReadonlySet<string>>();
  const listed = (dir: string) => {
    const known = lists.get(dir);
    if (known) return known;
    const list = new Set(readManifest(dir)?.files);
    lists.set(dir, list);
    return list;
  };
  const isListed = (file: string) => {
    for (let dir = dirname(file); ; dir = dirname(dir)) {
      if (listed(dir).has(relative(dir, file).split(sep).join('/')))
        return true;
      if (dir === dirname(dir)) return false;
    }
  };
  return files.filter(({ path }) => !isListed(resolve(root, path)));
}

/**
 * Refuse a path that can't be written as a file: one that goes through, or is,
 * a symbolic link (it could write outside `out`), or where something else is in the way.
 */
function requireWritable(out: string, path: string): void {
  const parts = path.split('/');
  let at = out;
  for (const [i, part] of parts.entries()) {
    if (Buffer.byteLength(part) > 255)
      throw new FormatError(`${path} is too long a name for a file`);
    at = join(at, part);
    const found = lstatSync(at, { throwIfNoEntry: false });
    if (!found) continue;
    if (found.isSymbolicLink())
      throw new FormatError(`${at} is a symbolic link; not writing to it`);
    if (i < parts.length - 1 ? !found.isDirectory() : !found.isFile())
      throw new FormatError(
        `${at} is in the way: it is ${i < parts.length - 1 ? 'not a directory' : 'not a file'}`,
      );
  }
}

/**
 * A path with links and letter case resolved, as far as it exists.
 */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
}

/**
 * Whether a path is a directory or inside it, whatever names lead there.
 */
function isWithin(path: string, dir: string): boolean {
  const rel = relative(realPath(dir), realPath(path));
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Delete a file of an export, and the directories in `out` that this leaves empty.
 */
function removeExported(out: string, path: string): void {
  unlinkSync(join(out, path));
  const parts = path.split('/').slice(0, -1);
  while (parts.length) {
    const dir = join(out, ...parts);
    if (readdirSync(dir).length) return;
    rmdirSync(dir);
    parts.pop();
  }
}

/**
 * Write an export. `make` returns its files, given those the last export
 * wrote, as they are now. Those it no longer returns are deleted. Refuses,
 * before changing anything, to overwrite a file an export didn't write, or to
 * write or delete under `keepOut`. Returns the paths that changed, deleted ones
 * included.
 */
export function writeExport(
  out: string,
  what: { format: string; namespace: string },
  make: (previous: ReadonlyMap<string, string>) => FormatFile[],
  keepOut?: string,
): string[] {
  const refuseKeptOut = (path: string) => {
    if (keepOut !== undefined && isWithin(path, keepOut))
      throw new FormatError(
        `${path} is inside ${keepOut}, where an export must not write`,
      );
  };
  refuseKeptOut(out);
  const listed = new Set(listedFiles(out, what));
  const previous = new Map<string, string>();
  for (const path of listed) {
    requireWritable(out, path);
    refuseKeptOut(join(out, path));
    if (existsSync(join(out, path)))
      previous.set(path, readFileSync(join(out, path), 'utf8'));
  }
  // by the names the disk has: where letter case doesn't count, a file may be listed under another
  const ours = new Set([...previous.keys()].map((p) => realPath(join(out, p))));
  const files = make(previous);
  const seen = new Map<string, string>();
  for (const { path } of files) {
    if (!isTreePath(path))
      throw new FormatError(
        `the format returned ${JSON.stringify(path)}, which is not a path inside the export`,
      );
    // two paths that differ only by case are one file on some systems
    const other = seen.get(path.toLowerCase());
    if (other !== undefined)
      throw new FormatError(
        `${other} and ${path} would be the same file on some systems`,
      );
    seen.set(path.toLowerCase(), path);
    requireWritable(out, path);
    refuseKeptOut(join(out, path));
    if (existsSync(join(out, path)) && !ours.has(realPath(join(out, path))))
      throw new FormatError(
        `${join(out, path)} exists and wasn't written by an export; move it, or export to another directory`,
      );
  }
  for (const { path } of files)
    for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) {
      const file = seen.get(dir.toLowerCase());
      if (file !== undefined)
        throw new FormatError(
          `the format returned ${file} as a file, and ${path} inside it`,
        );
    }
  requireWritable(out, EXPORT_MANIFEST);
  mkdirSync(out, { recursive: true });
  const list = (paths: Iterable<string>) =>
    writeFileSync(
      join(out, EXPORT_MANIFEST),
      `${JSON.stringify({ format: what.format, namespace: what.namespace, files: [...paths].sort() }, null, 2)}\n`,
    );
  const now = new Set(files.map((f) => f.path));
  const removed = [...previous.keys()].filter((p) => !now.has(p));
  // everything is listed until it is done: if a step fails, the next export can still replace or delete it
  list(new Set([...listed, ...now]));
  // deleted first: a new file may have a deleted one's name but for its letter case
  for (const path of removed)
    if (existsSync(join(out, path))) removeExported(out, path);
  const changed = files.filter(
    (f) => previous.get(f.path) !== f.text || !existsSync(join(out, f.path)),
  );
  for (const { path, text } of changed) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), text);
  }
  if ([...listed].some((p) => !now.has(p))) list(now);
  return [...changed.map((f) => f.path), ...removed];
}
