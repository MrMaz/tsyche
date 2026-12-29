import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

import { FormatError, type FormatFile, type FormatProblem } from './formats';
import { errorMessage, isObject } from './guards';
import { decodeUtf8 } from './json';

/**
 * Lists what an export wrote, in the directory it wrote to. A later export overwrites only those files.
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

/**
 * The files the last export to `out` wrote; none when there was no export.
 */
function readManifest(
  out: string,
  format: string,
  namespace: string,
): string[] {
  const file = join(out, EXPORT_MANIFEST);
  if (!existsSync(file)) return [];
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
  if (m.format !== format || m.namespace !== namespace)
    throw new FormatError(
      `${out} holds an export of ${String(m.namespace)} as ${String(m.format)}; export to another directory`,
    );
  return paths;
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
 * Write an export. `make` returns its files, given those the last export
 * wrote, as they are now. Refuses, before writing anything, to overwrite a file an
 * export didn't write, or to write under `keepOut`. Returns the paths that changed.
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
  const listed = new Set(readManifest(out, what.format, what.namespace));
  const previous = new Map<string, string>();
  for (const path of listed) {
    requireWritable(out, path);
    if (existsSync(join(out, path)))
      previous.set(path, readFileSync(join(out, path), 'utf8'));
  }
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
    if (!listed.has(path) && existsSync(join(out, path)))
      throw new FormatError(
        `${join(out, path)} exists and wasn't written by an export; move it, or export to another directory`,
      );
  }
  requireWritable(out, EXPORT_MANIFEST);
  mkdirSync(out, { recursive: true });
  // the list goes first: if a write fails, the next export may still replace what was written
  const all = [...new Set([...listed, ...files.map((f) => f.path)])].sort();
  writeFileSync(
    join(out, EXPORT_MANIFEST),
    `${JSON.stringify({ format: what.format, namespace: what.namespace, files: all }, null, 2)}\n`,
  );
  const changed = files.filter((f) => previous.get(f.path) !== f.text);
  for (const { path, text } of changed) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), text);
  }
  return changed.map((f) => f.path);
}
