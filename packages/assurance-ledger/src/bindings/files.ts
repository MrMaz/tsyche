import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { isObject } from '../guards';
import type { BindingModule } from '../modules';

export interface FilesBindingOptions {
  /**
   * Repository root that `file:` paths are relative to. Default: the process's working directory.
   */
  root?: string;
}

/**
 * Collapse runs of whitespace and trim, after Unicode NFC. Deterministic.
 */
export function normalizeText(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 *
 */
function pathOf(locator: string): string | undefined {
  if (!locator.startsWith('file:')) return undefined;
  const p = locator.slice('file:'.length).split('#')[0];
  // repo-relative POSIX paths only: no absolute paths, no .., no Windows-style backslashes
  if (
    !p ||
    p.includes('\\') ||
    isAbsolute(p) ||
    /^[A-Za-z]:/.test(p) ||
    p.split('/').includes('..')
  )
    return undefined;
  return p.replace(/^\.\//, '');
}

/**
 * PROVISIONAL stand-in for the planned Files binding, registered as
 * `files-provisional@0.1` so it never claims the real module's id. There is
 * no published module specification yet, so these rules are this package's
 * choice, not a spec's.
 *
 * - Scheme `file`: `file:<repo-relative POSIX path>`; backslashes are rejected.
 * - Matching: equal paths, or a directory locator ending in `/` matches every
 *   path under it.
 * - Mirror: the whole file's text, compared after {@link normalizeText}. A
 *   locator with a `#fragment` is `not-checked`: this binding can't read one.
 *   Outside states: `worktree` (files under the root), `dir:<path>`, or
 *   `git:<rev>` (read with `git show` in the root).
 * - Changed paths (`brief --changed`): a path maps to `file:<path>`.
 */
export function filesBinding(options: FilesBindingOptions = {}): BindingModule {
  const root = () => resolve(options.root ?? process.cwd());
  return {
    kind: 'binding',
    id: 'files-provisional',
    version: '0.1',
    schemes: ['file'],
    matches(a, b) {
      const pa = pathOf(a);
      const pb = pathOf(b);
      if (pa === undefined || pb === undefined) return false;
      if (pa === pb) return true;
      return (
        (pa.endsWith('/') && pb.startsWith(pa)) ||
        (pb.endsWith('/') && pa.startsWith(pb))
      );
    },
    readMirror(locator, outsideState) {
      const p = pathOf(locator);
      if (p === undefined || p.endsWith('/') || locator.includes('#'))
        return undefined;
      const fromFs = (dir: string): string | null | undefined => {
        try {
          return readFileSync(join(dir, p), 'utf8');
        } catch (e) {
          return isObject(e) && e.code === 'ENOENT' ? null : undefined;
        }
      };
      if (outsideState === 'worktree') return fromFs(root());
      if (outsideState.startsWith('dir:'))
        return fromFs(resolve(root(), outsideState.slice(4)));
      if (outsideState.startsWith('git:')) {
        const rev = outsideState.slice(4);
        try {
          execFileSync(
            'git',
            [
              '-C',
              root(),
              'rev-parse',
              '--verify',
              '--quiet',
              `${rev}^{commit}`,
            ],
            { stdio: 'ignore' },
          );
        } catch {
          return undefined; // the revision itself can't be read
        }
        try {
          return execFileSync('git', ['-C', root(), 'show', `${rev}:${p}`], {
            stdio: ['ignore', 'pipe', 'ignore'],
          }).toString('utf8');
        } catch {
          return null; // the revision exists but the path doesn't
        }
      }
      return undefined;
    },
    compare(mirrorText, claimText) {
      return normalizeText(mirrorText) === normalizeText(claimText);
    },
    locatorsForPath(path) {
      const p = pathOf(`file:${path.split('\\').join('/')}`);
      return p ? [`file:${p}`] : [];
    },
    resolves(locator) {
      const p = pathOf(locator);
      if (p === undefined)
        return {
          status: 'unresolved',
          reason: 'not a repo-relative file: locator',
        };
      let isDir: boolean;
      try {
        isDir = statSync(join(root(), p)).isDirectory();
      } catch {
        return { status: 'unresolved', reason: `${p} doesn't exist` };
      }
      if (p.endsWith('/') && !isDir)
        return { status: 'unresolved', reason: `${p} is not a directory` };
      if (locator.includes('#'))
        return {
          status: 'not-checked',
          reason: `${p} exists; its #fragment isn't checked`,
        };
      return { status: 'resolves' };
    },
  };
}
