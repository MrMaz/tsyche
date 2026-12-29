import { existsSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';

import { isObject } from '../guards';
import type { BindingModule } from '../modules';

import { tsResolver } from './ts-symbols';

export interface TsBindingOptions {
  /**
   * Repository root that locators and changed paths are relative to. Default: the process's working directory.
   */
  root?: string;
}

const SOURCE = /\.(?:[cm]?tsx?|[cm]?jsx?)$/;

/**
 * The nearest directory at or above `dir` (repo-relative, '' for the root) that has a package.json.
 */
function nearestPackage(
  root: string,
  dir: string,
): { dir: string; name?: string } | undefined {
  for (let d = dir; ; d = posix.dirname(d)) {
    const rel = d === '.' ? '' : d;
    const file = join(root, rel, 'package.json');
    if (existsSync(file)) {
      let name: string | undefined;
      try {
        const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (isObject(pkg) && typeof pkg.name === 'string' && pkg.name)
          name = pkg.name;
      } catch {
        // an unreadable package.json still marks the package directory
      }
      return { dir: rel, ...(name ? { name } : {}) };
    }
    if (rel === '') return undefined;
  }
}

/**
 *
 */
function parts(
  locator: string,
): { target: string; symbol?: string } | undefined {
  const m = /^ts:([^#]+)(?:#(.+))?$/.exec(locator);
  return m ? { target: m[1], ...(m[2] ? { symbol: m[2] } : {}) } : undefined;
}

/**
 * PROVISIONAL stand-in for the planned TypeScript binding, registered as
 * `ts-provisional@0.1` so it never claims the real module's id. There is no
 * published module specification yet, so these rules are this package's
 * choice, not a spec's.
 *
 * - Scheme `ts`: `ts:<package or file>[#<Symbol[.member...]>]`.
 * - Matching: same package or file, and either side has no symbol (the whole
 *   target), or one symbol path is a dotted prefix of the other
 *   (`#Pipeline` matches `#Pipeline.run`).
 * - No mirror support: a `ts:` mirror is always `not-checked`.
 * - Changed paths (`brief --changed`): a TS/JS source file maps to
 *   `ts:<path>`; any file inside a package maps to `ts:<package dir>` (the
 *   nearest directory with a package.json, unless that is the root) and to
 *   `ts:<package name>` when the package.json has a name.
 * - Resolving (the evidence check): a file or directory under the root, or
 *   a package name; `#Name[.member]` on a file names a top-level declaration
 *   (and a class or interface member, one level), read with the
 *   repository's own TypeScript, an optional peer dependency.
 */
export function tsBinding(options: TsBindingOptions = {}): BindingModule {
  let resolver:
    | ((locator: string) => ReturnType<ReturnType<typeof tsResolver>>)
    | undefined;
  return {
    kind: 'binding',
    id: 'ts-provisional',
    version: '0.1',
    schemes: ['ts'],
    matches(a, b) {
      const pa = parts(a);
      const pb = parts(b);
      if (!pa || !pb || pa.target !== pb.target) return false;
      if (!pa.symbol || !pb.symbol) return true;
      const prefix = (x: string, y: string) => x === y || y.startsWith(`${x}.`);
      return prefix(pa.symbol, pb.symbol) || prefix(pb.symbol, pa.symbol);
    },
    locatorsForPath(path) {
      const p = path.split('\\').join('/').replace(/^\.\//, '');
      if (!p || p.startsWith('/') || p.split('/').includes('..')) return [];
      const out: string[] = [];
      if (SOURCE.test(p)) out.push(`ts:${p}`);
      const pkg = nearestPackage(
        resolve(options.root ?? process.cwd()),
        posix.dirname(p),
      );
      if (pkg?.dir) out.push(`ts:${pkg.dir}`);
      if (pkg?.name) out.push(`ts:${pkg.name}`);
      return out;
    },
    resolves(locator) {
      resolver ??= tsResolver(resolve(options.root ?? process.cwd()));
      return resolver(locator);
    },
  };
}
