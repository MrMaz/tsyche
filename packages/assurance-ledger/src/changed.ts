import { execFileSync } from 'node:child_process';

import type { BindingModule } from './modules';
import type { Locator } from './types';

/**
 *
 */
function gitLines(top: string, args: string[]): string[] {
  return execFileSync('git', ['-C', top, ...args], {
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
}

/**
 *
 */
function hasHead(top: string): boolean {
  try {
    execFileSync(
      'git',
      ['-C', top, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
      { stdio: 'ignore' },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * The paths changed in a repository, relative to its top level, sorted:
 * with a base, `git diff --name-only <base>...HEAD` (what the branch changed
 * since it left the base); always, the working tree's changes against HEAD,
 * staged or not, and untracked files that aren't ignored. Renames count as a
 * deletion and an addition, so both paths are listed. `base` must already be
 * a resolved commit. Read-only git commands only.
 */
export function changedPaths(top: string, base?: string): string[] {
  const out = new Set<string>();
  const head = hasHead(top);
  if (base !== undefined) {
    if (!head)
      throw new Error(
        'the repository has no commits, so there is no HEAD to compare with the base',
      );
    for (const p of gitLines(top, [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      `${base}...HEAD`,
      '--',
    ]))
      out.add(p);
  }
  const worktree = head
    ? ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--']
    : ['diff', '--name-only', '--no-renames', '-z', '--cached', '--'];
  for (const p of gitLines(top, worktree)) out.add(p);
  if (!head)
    for (const p of gitLines(top, [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      '--',
    ]))
      out.add(p);
  for (const p of gitLines(top, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
  ]))
    out.add(p);
  return [...out].sort();
}

/**
 * Map changed paths to locators with the bindings' `locatorsForPath`.
 * Returns the locators, deduplicated and sorted. A binding that throws
 * contributes nothing for that path.
 */
export function locatorsForPaths(
  bindings: readonly BindingModule[],
  paths: readonly string[],
): Locator[] {
  const out = new Set<Locator>();
  for (const b of bindings) {
    if (typeof b.locatorsForPath !== 'function') continue;
    for (const p of paths) {
      let locators: unknown;
      try {
        locators = b.locatorsForPath(p);
      } catch {
        continue;
      }
      if (!Array.isArray(locators)) continue;
      for (const l of locators)
        if (typeof l === 'string' && /^[a-z][a-z0-9+.-]*:.+$/.test(l))
          out.add(l);
    }
  }
  return [...out].sort();
}
