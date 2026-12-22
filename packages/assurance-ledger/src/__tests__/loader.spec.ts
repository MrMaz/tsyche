import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { check } from '../checker';
import { head } from '../digest';
import {
  LedgerLoadError,
  loadLedger,
  loadLedgerAtGitRev,
  loadLedgerDir,
  loadLedgerFile,
  recordFolderFor,
  recordFolderName,
  resolveGitRev,
} from '../loader';

import {
  FIXTURES,
  exampleHeads,
  exampleLedger,
  exampleModules,
  genesis,
  git,
  ledger,
  removeScratch,
  scratch,
  statement,
  writeLedgerDir,
} from './helpers';

describe('loading a ledger directory', () => {
  let dir: string;
  beforeEach(() => {
    dir = scratch('dir');
  });
  afterEach(() => removeScratch(dir));

  it('loads the example stored one record per file, with the same head', async () => {
    const a = writeLedgerDir(dir, exampleLedger());
    for (const path of [a, dir]) {
      const loaded = loadLedgerDir(path);
      expect(loaded.issues).toEqual([]);
      expect(loaded.ledger.namespace).toBe('membrane');
      expect(head(loaded.ledger)).toBe(exampleHeads().last);
      expect(loaded.files?.[0]).toBe('0001-core-d1.alr.json');
      const r = await check(loaded.ledger, {
        modules: exampleModules(),
        issues: loaded.issues,
      });
      expect(r.pass).toBe(true);
    }
  });

  it('orders records by number, not by name, and ignores dotfiles', () => {
    const l = ledger(
      genesis(),
      statement({ id: 's1', by: 'bob', stance: 'notes', content: 'one' }),
      statement({ id: 's2', by: 'bob', stance: 'notes', content: 'two' }),
    );
    const a = writeLedgerDir(dir, l, [
      '0009-z-genesis.alr.json',
      '10-a-first.alr.json',
      '0100-a-second.alr.json',
    ]);
    writeFileSync(join(a, 'ledger', '.gitkeep'), '');
    writeFileSync(join(a, 'ledger', '.DS_Store'), 'x');
    const loaded = loadLedgerDir(a);
    expect(loaded.issues).toEqual([]);
    expect(loaded.ledger.records.map((r) => r.id)).toEqual(['g', 's1', 's2']);
    expect(loaded.files).toEqual([
      '0009-z-genesis.alr.json',
      '10-a-first.alr.json',
      '0100-a-second.alr.json',
    ]);
  });

  it('reports duplicate numbers and badly named record files', async () => {
    const l = ledger(
      genesis(),
      statement({ id: 's1', by: 'bob', stance: 'notes', content: 'one' }),
      statement({ id: 's2', by: 'bob', stance: 'notes', content: 'two' }),
    );
    const a = writeLedgerDir(dir, l, [
      '0001-core-genesis.alr.json',
      '0002-a-x.alr.json',
      '002-b-y.alr.json',
    ]);
    writeFileSync(join(a, 'ledger', 'stray.alr.json'), '{}');
    const loaded = loadLedgerDir(a);
    expect(loaded.issues.map((i) => i.reason)).toEqual([
      expect.stringMatching(
        /ledger\/stray.alr.json is not a record file named <digits>-<name>.alr.json/,
      ),
      expect.stringMatching(
        /0002-a-x.alr.json and 002-b-y.alr.json have the same number/,
      ),
    ]);
    const r = await check(loaded.ledger, {
      modules: [{ kind: 'other', id: 'test', version: '1' }],
      issues: loaded.issues,
    });
    expect(r.pass).toBe(false);
    expect(r.failures.filter((f) => f.invariant === 1)).toHaveLength(2);
  });

  it('reports every other file in ledger/ as an issue, not silently skipped (review 7)', async () => {
    const a = writeLedgerDir(dir, ledger(genesis()));
    writeFileSync(join(a, 'ledger', 'README.md'), 'notes');
    writeFileSync(join(a, 'ledger', '0002-core-upper.ALR.JSON'), '{}');
    writeFileSync(join(a, 'ledger', '0003-core-draft.alr.json.bak'), '{}');
    writeFileSync(join(a, 'ledger', '0004.alr.json'), '{}');
    mkdirSync(join(a, 'ledger', 'drafts'));
    writeFileSync(join(a, 'ledger', '.gitkeep'), '');
    const loaded = loadLedgerDir(a);
    expect(loaded.ledger.records).toHaveLength(1);
    expect(loaded.issues.map((i) => i.file).sort()).toEqual([
      'ledger/0002-core-upper.ALR.JSON',
      'ledger/0003-core-draft.alr.json.bak',
      'ledger/0004.alr.json',
      'ledger/README.md',
      'ledger/drafts',
    ]);
    const r = await check(loaded.ledger, {
      modules: [{ kind: 'other', id: 'test', version: '1' }],
      issues: loaded.issues,
    });
    expect(r.failures.filter((f) => f.invariant === 1)).toHaveLength(5);
  });

  it('rejects duplicate member names in a record file', async () => {
    const a = writeLedgerDir(dir, ledger(genesis()));
    writeFileSync(
      join(a, 'ledger', '0002-core-dup.alr.json'),
      '{"type":"statement","id":"s1","at":"2026-01-01T00:00:00Z","by":"bob","stance":"notes","content":"a","content":"b"}',
    );
    const loaded = loadLedgerDir(a);
    expect(loaded.issues).toEqual([
      {
        reason: 'not I-JSON: /content duplicate member name "content"',
        file: 'ledger/0002-core-dup.alr.json',
        index: 1,
        record: 's1',
      },
    ]);
    const r = await check(loaded.ledger, {
      modules: [{ kind: 'other', id: 'test', version: '1' }],
      issues: loaded.issues,
    });
    expect(r.pass).toBe(false);
    expect(r.failures).toEqual([
      {
        invariant: 1,
        reason: expect.stringMatching(
          /duplicate member name "content".*0002-core-dup/,
        ),
        record: 's1',
      },
    ]);
  });

  it('reports unknown manifest members and an empty ledger directory loads as no records', () => {
    const a = join(dir, '.assurance');
    mkdirSync(a);
    writeFileSync(
      join(a, 'ledger.json'),
      '{"$schema":"x","$comment":"c","assuranceLedger":"0.1","namespace":"demo","extra":1}',
    );
    const loaded = loadLedgerDir(a);
    expect(loaded.ledger).toEqual({
      $schema: 'x',
      $comment: 'c',
      assuranceLedger: '0.1',
      namespace: 'demo',
      records: [],
    });
    expect(loaded.issues.map((i) => i.reason)).toEqual([
      'manifest has unknown member "extra"',
    ]);
  });

  it('throws LedgerLoadError for a missing manifest, malformed JSON or invalid UTF-8', () => {
    expect(() => loadLedgerDir(dir)).toThrow(LedgerLoadError);
    const a = writeLedgerDir(dir, ledger(genesis()));
    writeFileSync(join(a, 'ledger', '0002-core-bad.alr.json'), '{"type":');
    expect(() => loadLedgerDir(a)).toThrow(
      /0002-core-bad.alr.json: unexpected token/,
    );
    writeFileSync(
      join(a, 'ledger', '0002-core-bad.alr.json'),
      Buffer.from([0x7b, 0xff, 0x7d]),
    );
    expect(() => loadLedgerDir(a)).toThrow(/not valid UTF-8/);
    writeFileSync(join(a, 'ledger.json'), '[]');
    expect(() => loadLedgerDir(a)).toThrow(/manifest is not a JSON object/);
  });
});

describe('loading a ledger kept in range folders', () => {
  let dir: string;
  beforeEach(() => {
    dir = scratch('folders');
  });
  afterEach(() => removeScratch(dir));

  /**
   * The example's records numbered 1, 61, 121, … in their range folders.
   */
  const folderNames = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const n = 1 + i * 60;
      return `${recordFolderName(n)}/${String(n).padStart(4, '0')}-r.alr.json`;
    });

  it('names a range folder after the hundred its numbers are in', () => {
    expect(recordFolderName(1)).toBe('0000-0099');
    expect(recordFolderName(236)).toBe('0200-0299');
    expect(recordFolderName(1000)).toBe('1000-1099');
    expect(recordFolderName(7, 2)).toBe('00-99');
    expect(recordFolderFor('0236-with-core.alr.json')).toBe('0200-0299');
  });

  it('loads records across range folders in number order, with the same head as flat', () => {
    const l = exampleLedger();
    const names = folderNames(l.records.length);
    const a = writeLedgerDir(dir, l, names);
    const loaded = loadLedgerDir(a);
    expect(loaded.issues).toEqual([]);
    expect(head(loaded.ledger)).toBe(exampleHeads().last);
    expect(loaded.files).toEqual(names);
    expect(loaded.layout).toBe('folders');
    expect(loadLedgerDir(writeLedgerDir(scratch('flat'), l)).layout).toBe(
      'flat',
    );
  });

  it('reports a misplaced record, a folder not named by range, a mixed layout and duplicates across folders', () => {
    const l = ledger(
      genesis(),
      statement({ id: 's1', by: 'bob', stance: 'notes', content: 'one' }),
      statement({ id: 's2', by: 'bob', stance: 'notes', content: 'two' }),
      statement({ id: 's3', by: 'bob', stance: 'notes', content: 'three' }),
    );
    const a = writeLedgerDir(dir, l, [
      '0000-0099/0001-g.alr.json',
      '0000-0099/0150-misplaced.alr.json',
      '0100-0199/0001-twice.alr.json',
      '0005-flat.alr.json',
    ]);
    mkdirSync(join(a, 'ledger', 'misc'));
    mkdirSync(join(a, 'ledger', '0100-0150'));
    const loaded = loadLedgerDir(a);
    // a misplaced record still loads, so the base comparison sees it
    expect(loaded.ledger.records).toHaveLength(4);
    expect(loaded.issues.map((i) => i.reason).sort()).toEqual(
      [
        'ledger/0000-0099/0150-misplaced.alr.json is numbered 150, outside its folder 0000-0099; move it to ledger/0100-0199/',
        'ledger/0100-0199/0001-twice.alr.json is numbered 1, outside its folder 0100-0199; move it to ledger/0000-0099/',
        'ledger/0100-0150/ is not a range folder (0000-0099, 0100-0199, …); only record files, range folders and dotfiles may be in ledger/',
        'ledger/misc/ is not a range folder (0000-0099, 0100-0199, …); only record files, range folders and dotfiles may be in ledger/',
        'ledger/ holds record files both in range folders and directly; keep each in the range folder of its number',
        'record files 0000-0099/0001-g.alr.json and 0100-0199/0001-twice.alr.json have the same number; renumber one',
      ].sort(),
    );
  });

  it('reads range folders at a git revision, only regular files counting', () => {
    const r = scratch('git-folders');
    try {
      git(r, 'init', '-q');
      const l = exampleLedger();
      const a = writeLedgerDir(r, l, folderNames(l.records.length));
      mkdirSync(join(r, 'shadow'));
      writeFileSync(join(r, 'shadow', 'x.alr.json'), '{}');
      symlinkSync(
        '../../../shadow/x.alr.json',
        join(a, 'ledger', '0000-0099', '0099-linked.alr.json'),
      );
      git(r, 'add', '.');
      git(r, 'commit', '-q', '-m', 'folders');
      const loaded = loadLedgerAtGitRev(r, 'HEAD', '.assurance')!;
      expect(head(loaded.ledger)).toBe(exampleHeads().last);
      expect(loaded.layout).toBe('folders');
      expect(loaded.issues.map((i) => i.reason)).toEqual([
        'ledger/0000-0099/0099-linked.alr.json is a symlink; only regular files may be in ledger/',
      ]);
    } finally {
      removeScratch(r);
    }
  });
});

describe('loading a single-file ledger', () => {
  let dir: string;
  beforeEach(() => {
    dir = scratch('file');
  });
  afterEach(() => removeScratch(dir));

  it('loads the example, and loadLedger picks file or directory', () => {
    const f = join(FIXTURES, 'example.ledger.json');
    expect(loadLedgerFile(f).issues).toEqual([]);
    expect(head(loadLedger(f).ledger)).toBe(exampleHeads().last);
    writeLedgerDir(dir, exampleLedger());
    expect(head(loadLedger(dir).ledger)).toBe(exampleHeads().last);
  });

  it('maps I-JSON issues to their record', () => {
    const f = join(dir, 'l.json');
    writeFileSync(
      f,
      '{"assuranceLedger":"0.1","namespace":"demo","records":[{"type":"decision","id":"g","id":"g"}],"other":1}',
    );
    const { issues } = loadLedgerFile(f);
    expect(issues).toEqual([
      {
        reason: 'not I-JSON: /records/0/id duplicate member name "id"',
        index: 0,
        record: 'g',
      },
      { reason: 'ledger has unknown member "other"' },
    ]);
  });

  it('throws for a document that is not a ledger', () => {
    const f = join(dir, 'l.json');
    writeFileSync(f, '{"assuranceLedger":"0.1"}');
    expect(() => loadLedgerFile(f)).toThrow(/no records array/);
    writeFileSync(f, '3');
    expect(() => loadLedgerFile(f)).toThrow(/not a JSON object/);
  });
});

describe('loading a ledger at a git revision', () => {
  let repo: string;
  beforeAll(() => {
    repo = scratch('git');
    git(repo, 'init', '-q');
    const l = exampleLedger();
    writeLedgerDir(repo, { ...l, records: l.records.slice(0, 3) });
    writeFileSync(
      join(repo, 'single.json'),
      readFileSync(join(FIXTURES, 'example.ledger.json')),
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
    writeLedgerDir(repo, l);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'second');
  });
  afterAll(() => removeScratch(repo));

  it('reads the directory as it was at each revision, read-only', () => {
    const first = loadLedgerAtGitRev(repo, 'HEAD~1', '.assurance');
    const now = loadLedgerAtGitRev(repo, 'HEAD', '.assurance/');
    expect(first?.ledger.records.map((r) => r.id)).toEqual(['d1', 's2', 'd2']);
    expect(now?.ledger.records).toHaveLength(7);
    expect(head(now!.ledger)).toBe(exampleHeads().last);
    expect(loadLedgerAtGitRev(repo, 'HEAD', '.')?.ledger.records).toHaveLength(
      7,
    ); // finds .assurance under the path
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('reads a single-file ledger at a revision, and returns null for a path that does not exist there', () => {
    expect(
      loadLedgerAtGitRev(repo, 'HEAD', 'single.json')?.ledger.records,
    ).toHaveLength(7);
    expect(loadLedgerAtGitRev(repo, 'HEAD', 'nowhere')).toBeNull();
    // an unresolvable revision is an error, never an empty base (review 1)
    expect(() => loadLedgerAtGitRev(repo, 'no-such-rev', '.assurance')).toThrow(
      LedgerLoadError,
    );
    expect(() => loadLedgerAtGitRev(repo, '--output=x', '.assurance')).toThrow(
      /does not resolve/,
    );
    expect(resolveGitRev(repo, 'HEAD')).toMatch(/^[0-9a-f]{40}$/);
    expect(resolveGitRev(repo, 'HEAD:single.json')).toBeUndefined(); // a blob, not a commit
  });

  it('reads a directory with no ledger yet (only a config) and the repository root before the ledger as an empty base', () => {
    const r = scratch('git-config-only');
    try {
      git(r, 'init', '-q');
      mkdirSync(join(r, '.assurance'));
      writeFileSync(join(r, '.assurance', 'config.json'), '{"builtins":true}');
      writeFileSync(join(r, 'README.md'), 'x');
      git(r, 'add', '.');
      git(r, 'commit', '-q', '-m', 'config first');
      expect(loadLedgerAtGitRev(r, 'HEAD', '.assurance')).toBeNull();
      expect(loadLedgerAtGitRev(r, 'HEAD', '.')).toBeNull();
      // ledger/ without a manifest is not "no ledger": it still can't load
      mkdirSync(join(r, '.assurance', 'ledger'));
      writeFileSync(join(r, '.assurance', 'ledger', '0001-x.alr.json'), '{}');
      git(r, 'add', '.');
      git(r, 'commit', '-q', '-m', 'records, no manifest');
      expect(() => loadLedgerAtGitRev(r, 'HEAD', '.assurance')).toThrow(
        /ledger\.json: not found/,
      );
    } finally {
      removeScratch(r);
    }
  });

  it('counts only regular files at a revision: a symlink, directory or symlinked manifest is refused', () => {
    const r = scratch('git-links');
    try {
      git(r, 'init', '-q');
      const l = exampleLedger();
      const a = writeLedgerDir(r, { ...l, records: l.records.slice(0, 3) });
      mkdirSync(join(r, 'shadow'));
      writeFileSync(join(r, 'shadow', 'x.alr.json'), '{}');
      symlinkSync(
        '../../shadow/x.alr.json',
        join(a, 'ledger', '0004-linked.alr.json'),
      );
      mkdirSync(join(a, 'ledger', '0005-dir.alr.json'));
      writeFileSync(join(a, 'ledger', '0005-dir.alr.json', 'inner'), '{}');
      symlinkSync('../shadow', join(a, 'ledger', '.hidden-link')); // a dotfile: ignored, as on disk
      git(r, 'add', '.');
      git(r, 'commit', '-q', '-m', 'links');
      const loaded = loadLedgerAtGitRev(r, 'HEAD', '.assurance')!;
      expect(loaded.ledger.records.map((x) => x.id)).toEqual([
        'd1',
        's2',
        'd2',
      ]);
      expect(loaded.issues.map((i) => i.reason)).toEqual([
        'ledger/0004-linked.alr.json is a symlink; only regular files may be in ledger/',
        'ledger/0005-dir.alr.json/ is not a range folder (0000-0099, 0100-0199, …); only record files, range folders and dotfiles may be in ledger/',
      ]);

      // a symlinked ledger/ is an issue (no records); a symlinked manifest can't load
      git(r, 'rm', '-rq', '.assurance/ledger');
      symlinkSync('../shadow', join(a, 'ledger'));
      git(r, 'add', '.');
      git(r, 'commit', '-q', '-m', 'ledger dir is a link');
      const dirLink = loadLedgerAtGitRev(r, 'HEAD', '.assurance')!;
      expect(dirLink.ledger.records).toEqual([]);
      expect(dirLink.issues.map((i) => i.reason)).toEqual([
        'ledger is a symlink, not a directory',
      ]);
      git(r, 'rm', '-q', '.assurance/ledger.json');
      symlinkSync('../shadow/x.alr.json', join(a, 'ledger.json'));
      git(r, 'add', '.');
      git(r, 'commit', '-q', '-m', 'manifest is a link');
      expect(() => loadLedgerAtGitRev(r, 'HEAD', '.assurance')).toThrow(
        /ledger\.json: is a symlink, not a file/,
      );
    } finally {
      removeScratch(r);
    }
  });

  it('checks the working ledger against the base at a revision', async () => {
    const base = loadLedgerAtGitRev(repo, 'HEAD~1', '.assurance')!;
    const current = loadLedgerDir(repo);
    const r = await check(current.ledger, {
      base: base.ledger,
      modules: exampleModules(),
    });
    expect(r.pass).toBe(true);
    const tampered = {
      ...current.ledger,
      records: current.ledger.records.slice(1),
    };
    expect(
      (await check(tampered, { base: base.ledger, modules: exampleModules() }))
        .pass,
    ).toBe(false);
  });
});
