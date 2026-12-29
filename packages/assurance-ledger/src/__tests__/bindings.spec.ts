import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  builtinModules,
  filesBinding,
  normalizeText,
  tsBinding,
} from '../bindings';
import {
  ModuleRegistry,
  locatorScheme,
  locatorsMatch,
  parseModuleRef,
  toRegistry,
} from '../modules';

import { git, removeScratch, scratch } from './helpers';

describe('provisional bindings do not squat the real ids (review 8)', () => {
  it('are registered under provisional ids', () => {
    expect(builtinModules().map((m) => `${m.id}@${m.version}`)).toEqual([
      'files-provisional@0.1',
      'ts-provisional@0.1',
      'okf-provisional@0.1',
    ]);
  });
});

describe('provisional ts binding', () => {
  const ts = tsBinding();
  it.each([
    ['ts:pkg#A.b', 'ts:pkg#A', true],
    ['ts:pkg#A', 'ts:pkg#A.b.c', true],
    ['ts:pkg', 'ts:pkg#A', true],
    ['ts:pkg#A', 'ts:pkg#AB', false],
    ['ts:pkg#A', 'ts:other#A', false],
    ['ts:pkg#A', 'file:pkg', false],
  ])('%s ~ %s is %s', (a, b, expected) => {
    expect(ts.matches(a, b)).toBe(expected);
  });
  it('has no mirror support', () => {
    expect(ts.readMirror).toBeUndefined();
  });
});

describe('provisional files binding', () => {
  let root: string;
  beforeAll(() => {
    root = scratch('files');
    git(root, 'init', '-q');
    writeFileSync(join(root, 'NOTE.md'), 'The   claim\ntext.');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'one');
    writeFileSync(join(root, 'NOTE.md'), 'Changed.');
  });
  afterAll(() => removeScratch(root));

  it('matches equal paths and directory prefixes', () => {
    const f = filesBinding();
    expect(f.matches('file:src/a.ts', 'file:src/')).toBe(true);
    expect(f.matches('file:src/', 'file:src/x/y.ts')).toBe(true);
    expect(f.matches('file:./a.ts', 'file:a.ts')).toBe(true);
    expect(f.matches('file:src/a.ts', 'file:src/b.ts')).toBe(false);
    expect(f.matches('file:../x', 'file:../x')).toBe(false);
    // Windows-style paths are rejected (review, low)
    expect(f.matches('file:src\\a.ts', 'file:src\\a.ts')).toBe(false);
    expect(f.matches('file:C:/a.ts', 'file:C:/')).toBe(false);
  });

  it('reads mirrors from the worktree, a directory or a git revision', async () => {
    const f = filesBinding({ root });
    expect(await f.readMirror?.('file:NOTE.md', 'worktree')).toBe('Changed.');
    expect(await f.readMirror?.('file:NOTE.md', `dir:${root}`)).toBe(
      'Changed.',
    );
    expect(await f.readMirror?.('file:NOTE.md', 'git:HEAD')).toBe(
      'The   claim\ntext.',
    );
    expect(await f.readMirror?.('file:MISSING.md', 'worktree')).toBeNull();
    expect(await f.readMirror?.('file:MISSING.md', 'git:HEAD')).toBeNull();
    expect(
      await f.readMirror?.('file:NOTE.md', 'git:no-such-rev'),
    ).toBeUndefined();
    expect(
      await f.readMirror?.('file:NOTE.md', 'something-else'),
    ).toBeUndefined();
    expect(
      await f.readMirror?.('file:/etc/passwd', 'worktree'),
    ).toBeUndefined();
    expect(await f.readMirror?.('file:', 'worktree')).toBeUndefined();
    // a fragment can't be read, so it is not-checked rather than compared with the whole file (review, low)
    expect(
      await f.readMirror?.('file:NOTE.md#intro', 'worktree'),
    ).toBeUndefined();
    expect(
      await f.readMirror?.('file:NOTE.md#intro', 'git:HEAD'),
    ).toBeUndefined();
    expect(
      await f.readMirror?.('file:sub\\NOTE.md', 'worktree'),
    ).toBeUndefined();
    expect(f.compare?.('The   claim\ntext.', 'The claim text.')).toBe(true);
    expect(f.compare?.('Changed.', 'The claim text.')).toBe(false);
  });

  it('normalizes deterministically', () => {
    expect(normalizeText(' aé \n b ')).toBe('aé b');
  });
});

describe('module helpers', () => {
  it('parses module refs and locator schemes', () => {
    expect(parseModuleRef('ts@0.1')).toEqual({ id: 'ts', version: '0.1' });
    expect(parseModuleRef('ts')).toEqual({ id: 'ts', version: '' });
    expect(locatorScheme('file:a')).toBe('file');
    expect(locatorScheme('nope')).toBe('');
  });

  it('builds registries; a later module replaces one with the same id and version', () => {
    const [files, ts] = builtinModules();
    const r = toRegistry([
      files,
      ts,
      { kind: 'other', id: 'ts-provisional', version: '0.1' },
    ]);
    expect(r.get('ts-provisional', '0.1')?.kind).toBe('other');
    expect(r.get('ts', '0.1')).toBeUndefined();
    expect(r.list()).toHaveLength(2);
    expect(toRegistry(r)).toBe(r);
    expect(toRegistry().list()).toEqual([]);
    expect(new ModuleRegistry().get('x', '1')).toBeUndefined();
  });

  it('matches equal locators without a binding, and only through a binding covering both schemes', () => {
    const bindings = [tsBinding()];
    expect(locatorsMatch([], 'x:a', 'x:a')).toBe(true);
    expect(locatorsMatch([], 'ts:p#A', 'ts:p#A.b')).toBe(false);
    expect(locatorsMatch(bindings, 'ts:p#A', 'ts:p#A.b')).toBe(true);
    expect(locatorsMatch(bindings, 'ts:p', 'file:p')).toBe(false);
  });
});
