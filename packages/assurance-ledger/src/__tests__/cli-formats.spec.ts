import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  content,
  decision,
  genesis,
  git,
  ledger,
  removeScratch,
  scratch,
  writeLedgerDir,
} from './helpers';

const CLI = join(__dirname, '..', '..', 'dist', 'cli.js');
if (!existsSync(CLI))
  throw new Error(
    `cli-formats.spec: ${CLI} is not built; run pnpm build first`,
  );

describe('export and import', () => {
  let dir: string;
  const at = (...p: string[]) => join(dir, ...p);
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const put = (path: string, text: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  const revenue = (description: string, extra = '') =>
    put(
      'finance/metrics/revenue.md',
      `---\ntype: Metric\ntitle: Revenue\ndescription: ${description}\n${extra}---\n\nBody.\n`,
    );
  const draft = (id: string) =>
    JSON.parse(
      readFileSync(at('.assurance', 'drafts', `${id}.alr.json`), 'utf8'),
    );
  const importOkf = (...args: string[]) =>
    cli('import', '--format', 'okf', '--from', 'finance', ...args);

  beforeEach(() => {
    dir = scratch('cli-formats');
    git(dir, 'init', '-q');
    writeLedgerDir(
      dir,
      ledger(
        genesis({
          sets: {
            roster: genesis().sets?.roster ?? {},
            modules: { require: ['okf-provisional@0.1'] },
          },
        }),
        decision({
          id: 'd1',
          settles: [{ claim: 'c1', content: content('One.', ['file:a.ts']) }],
        }),
      ),
    );
    writeFileSync(at('.assurance', 'config.json'), '{"builtins":true}\n');
  });
  afterEach(() => removeScratch(dir));

  it('exports a bundle, and changes nothing the second time', () => {
    const first = cli('export', '--format', 'okf', '--out', 'docs/okf');
    expect(first).toMatchObject({ code: 0, err: '' });
    expect(first.out).toMatch(
      /exported 1 claim as okf 0\.3 to docs.okf: 2 files changed/,
    );
    expect(readFileSync(at('docs/okf/claims/c1.md'), 'utf8')).toContain(
      'description: "One."',
    );
    expect(cli('export', '--format', 'okf', '--out', 'docs/okf').out).toMatch(
      /nothing changed/,
    );
  });

  it('refuses to export over other files, into ledger/, or from a failing ledger', () => {
    put('docs/index.md', 'mine');
    expect(cli('export', '--format', 'okf', '--out', 'docs')).toMatchObject({
      code: 1,
      err: expect.stringMatching(/wasn't written by an export/),
    });
    expect(readFileSync(at('docs/index.md'), 'utf8')).toBe('mine');
    expect(
      cli('export', '--format', 'okf', '--out', '.assurance/ledger').code,
    ).toBe(1);
    expect(cli('check').code).toBe(0);
    expect(cli('export', '--format', 'nope', '--out', 'x')).toMatchObject({
      code: 2,
      err: expect.stringMatching(/not a format this ledger has \(okf\)/),
    });
    put('.assurance/ledger/0099-bad.alr.json', 'null');
    expect(cli('export', '--format', 'okf', '--out', 'x').code).toBe(1);
    expect(existsSync(at('x'))).toBe(false);
  });

  describe('of some claims', () => {
    const okf = (...args: string[]) =>
      cli('export', '--format', 'okf', '--out', 'okf', ...args);
    beforeEach(() => {
      const d2 = decision({
        id: 'd2',
        settles: [
          {
            claim: 'P-1',
            content: content('Two.', ['file:b.ts'], { dependsOn: ['c1'] }),
          },
        ],
      });
      put('.assurance/ledger/0003-d2.alr.json', JSON.stringify(d2));
    });

    it('narrows an earlier export, and says what it left out', () => {
      expect(okf().out).toMatch(/exported 2 claims as .*3 files changed\n$/);
      const r = okf('--claims', 'id:^P-', '--no-subjects');
      expect(r).toMatchObject({ code: 0, err: '' });
      expect(r.out).toMatch(/exported 1 of 2 claims as .*3 files changed/);
      expect(r.out).toMatch(
        /note: exported claims depend on 1 claim not in this export: c1\n$/,
      );
      expect(readdirSync(at('okf/claims'))).toEqual(['P-1.md']);
      const index = readFileSync(at('okf/index.md'), 'utf8');
      expect(index).not.toContain('c1');
      expect(index).toMatch(/partial.*holds 1 of the ledger's 2.*1 was left/);
      expect(index).toContain('(its subjects) was left out');
      expect(readFileSync(at('okf/claims/P-1.md'), 'utf8')).not.toMatch(
        /subjects|b\.ts/,
      );
      expect(okf('--claims', 'id:^P-', '--no-subjects').out).toMatch(
        /nothing changed/,
      );
    });

    it('narrows what a format from the config is given', () => {
      put(
        'f.mjs',
        `export default { builtins: true, formats: [{ id: 'raw', version: '1', export: (v) => [{ path: 'c.json', text: JSON.stringify([v.narrowed ?? null, ...[...v.claims.values()].map((c) => c.content)]) }] }] };\n`,
      );
      const args = ['--format', 'raw', '--config', 'f.mjs', '--out', 'raw'];
      expect(
        cli('export', ...args, '--claims', 'id:^P-', '--no-subjects').code,
      ).toBe(0);
      expect(JSON.parse(readFileSync(at('raw/c.json'), 'utf8'))).toEqual([
        { claims: 1, subjects: true },
        { text: 'Two.', consequence: 2, dependsOn: ['c1'] },
      ]);
    });

    it('refuses a filter that matches nothing, and one that is not a regex', () => {
      okf();
      expect(okf('--claims', 'id:^NOPE')).toMatchObject({
        code: 1,
        err: expect.stringMatching(/matches none of the ledger's 2 claims/),
      });
      expect(readdirSync(at('okf/claims')).sort()).toEqual(['P-1.md', 'c1.md']);
      for (const bad of ['id:(', 'id:', 'P-', ''])
        expect(okf('--claims', bad).code).toBe(2);
    });
  });

  it('takes a document from listing to claim, then sees it change', () => {
    revenue(
      'Revenue is recognized on delivery.',
      'verified: { by: "human:zoe", at: "2026-01-01" }\n',
    );
    expect(importOkf().out).toMatch(
      /okf:finance: 1 item\n {2}new\s+metrics\/revenue \(Revenue\)/,
    );
    const r = importOkf(
      '--select',
      'P-1=metrics/revenue',
      '--by',
      'bot',
      '--mirror',
    );
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toMatch(
      /edit \/proposal\/content\/consequence, \/proposal\/content\/subjects\/0/,
    );
    expect(r.out).not.toMatch(/not-checked/);
    const d = draft('P-1');
    expect(d.proposal.reason).toMatch(/verified there by "human:zoe"/);
    expect(d.ext.assurance.import).toEqual({
      format: 'okf@0.3',
      digestVersion: 1,
      blob: git(dir, 'hash-object', 'finance/metrics/revenue.md').trim(),
    });
    // only a draft: the ledger is as it was
    expect(readdirSync(at('.assurance', 'ledger')).length).toBe(2);
    const add = ['append', '--draft', '.assurance/drafts/P-1.alr.json'];
    expect(cli(...add, '--principal', 'alice').err).toMatch(/placeholders/);
    // drafting it twice is refused
    expect(
      importOkf('--select', 'P-2=metrics/revenue', '--by', 'bot').err,
    ).toMatch(/already drafted in P-1\.alr\.json/);

    d.proposal.content.consequence = 3;
    d.proposal.content.subjects = ['file:a.ts'];
    writeFileSync(at('.assurance/drafts/P-1.alr.json'), JSON.stringify(d));
    // the zoe who verified it there accepts nothing here, so an agent's import still needs a sponsor
    expect(cli(...add).err).toMatch(/needs a human sponsor/);
    expect(cli(...add, '--principal', 'alice').code).toBe(0);
    cli(
      'new',
      'decision',
      '--id',
      'd2',
      '--title',
      'Adopt',
      '--settle',
      'REV=proposal:P-1',
      '--answer',
      'P-1=accepted:Yes.',
    );
    expect(
      cli(
        'accept',
        '--draft',
        '.assurance/drafts/d2.alr.json',
        '--principal',
        'alice',
      ),
    ).toMatchObject({ code: 0 });

    const mirrors = () =>
      JSON.parse(cli('check', '--json', '--outside', 'worktree').out).mirrors;
    expect(mirrors()).toEqual([{ claim: 'REV', status: 'matches' }]);
    expect(importOkf().out).toMatch(
      /unchanged\s+metrics\/revenue \(Revenue\) {2}imported as P-1, claim REV/,
    );
    expect(
      importOkf('--select', 'P-2=metrics/revenue', '--by', 'bot'),
    ).toMatchObject({ code: 1, err: expect.stringMatching(/hasn't changed/) });

    // a new review is not a change
    revenue(
      'Revenue is recognized on delivery.',
      'verified: { by: "human:zoe", at: "2026-09-09" }\n',
    );
    expect(importOkf().out).toMatch(/unchanged/);

    revenue('Revenue is recognized on payment.');
    expect(mirrors()).toEqual([{ claim: 'REV', status: 'drifted' }]);
    expect(JSON.parse(importOkf('--json').out)).toMatchObject({
      source: 'okf:finance',
      items: [{ key: 'metrics/revenue', status: 'changed', claim: 'REV' }],
    });
    expect(
      importOkf('--select', 'P-2=metrics/revenue', '--by', 'bot').code,
    ).toBe(0);
    expect(draft('P-2')).toMatchObject({
      about: 'REV',
      proposal: {
        content: {
          text: 'Revenue is recognized on payment.',
          consequence: 3,
          subjects: ['file:a.ts'],
          mirror: 'okf:finance/metrics/revenue.md',
        },
      },
    });
    expect(
      cli(
        'append',
        '--draft',
        '.assurance/drafts/P-2.alr.json',
        '--principal',
        'alice',
      ),
    ).toMatchObject({ code: 0 });
    expect(cli('check').code).toBe(0);
  });

  it('warns about a file it cannot read, and says when a mirror will not be checked', () => {
    revenue('One.');
    put('finance/bad.md', '---\ntype: [\n---\n');
    const r = importOkf(
      '--select',
      'P-1=metrics/revenue',
      '--by',
      'alice',
      '--mirror',
      '--no-config',
    );
    expect(r.code).toBe(0);
    expect(r.err).toMatch(
      /warning: bad\.md: the frontmatter is not valid YAML.*skipped/,
    );
    expect(r.out).toMatch(
      /reads okf: mirrors, so this one will be not-checked/,
    );
  });

  it.each([
    [['--by', 'alice'], /--by needs --select/],
    [['--mirror'], /--mirror needs --select/],
    [['--select', 'P-1'], /--select takes <ID>=<item>/],
    [['--select', 'P-1=metrics/revenue'], /--by is required/],
    [
      [
        '--select',
        'P-1=metrics/revenue',
        '--by',
        'alice',
        '--consequence',
        '5',
      ],
      /must be 1, 2, 3 or 4/,
    ],
    [
      ['--select', 'P-1=metrics/revenue', '--by', 'alice', '--json'],
      /--json is for the listing/,
    ],
  ])('usage: import %j', (args, message) => {
    revenue('One.');
    expect(importOkf(...args)).toMatchObject({
      code: 2,
      err: expect.stringMatching(message),
    });
    expect(existsSync(at('.assurance', 'drafts'))).toBe(false);
  });

  it('needs a name for a directory outside the repository, and tells two apart inside it', () => {
    const doc = '---\ntype: X\ndescription: One.\n---\n';
    put('a/okf/x.md', doc);
    put('b/okf/x.md', doc);
    const list = (...a: string[]) =>
      cli('import', '--format', 'okf', '--from', ...a);
    expect(list('a/okf').out).toMatch(/^okf:a\/okf:/);
    expect(list('b/okf').out).toMatch(/^okf:b\/okf:/);
    const outside = mkdtempSync(join(tmpdir(), 'alr-okf-'));
    try {
      expect(list(outside)).toMatchObject({
        code: 2,
        err: expect.stringMatching(/--name is required/),
      });
      expect(list(outside, '--name', 'theirs').out).toMatch(
        /^okf:theirs: 0 items/,
      );
    } finally {
      rmdirSync(outside);
    }
  });

  it('lists a document imported under another digest definition as not comparable', () => {
    revenue('One.');
    const more = ['--consequence', '2', '--subject', 'file:a.ts'];
    const pick = (id: string) =>
      importOkf('--select', `${id}=metrics/revenue`, '--by', 'alice', ...more);
    const append = (id: string) =>
      cli('append', '--draft', `.assurance/drafts/${id}.alr.json`).code;
    pick('P-1');
    const old = draft('P-1');
    old.ext.assurance.import.digestVersion = 0;
    put('.assurance/drafts/P-1.alr.json', JSON.stringify(old));
    expect(append('P-1')).toBe(0);
    expect(importOkf().out).toMatch(/^ {2}not-comparable {2}metrics\/revenue/m);
    expect(pick('P-2').code).toBe(0);
    expect(append('P-2')).toBe(0);
    expect(importOkf().out).toMatch(/^ {2}unchanged +metrics\/revenue/m);
  });

  it('refuses a place that looks like one already imported, unless it is named', () => {
    revenue('One.');
    const more = ['--consequence', '2', '--subject', 'file:a.ts'];
    importOkf('--select', 'P-1=metrics/revenue', '--by', 'alice', ...more);
    expect(
      cli('append', '--draft', '.assurance/drafts/P-1.alr.json').code,
    ).toBe(0);
    const up = (...a: string[]) =>
      cli('import', '--format', 'okf', '--from', 'finance/metrics', ...a);
    const pick = ['--select', 'P-2=revenue', '--by', 'alice', ...more];
    expect(up().err).toMatch(
      /warning: nothing was imported from okf:finance\/metrics, but okf:finance was/,
    );
    expect(up(...pick)).toMatchObject({
      code: 1,
      err: expect.stringMatching(/okf:finance was/),
    });
    expect(up(...pick, '--name', 'finance/metrics').code).toBe(0);
    // the letter case typed doesn't matter where the disk ignores it
    if (existsSync(at('FINANCE')))
      expect(cli('import', '--format', 'okf', '--from', 'FINANCE').out).toMatch(
        /^okf:finance: 1 item\n {2}unchanged/,
      );
  });

  it('prints outside names without their control characters', () => {
    put('finance/a\n  new \u001b[2J.md', '---\ntype: X\n---\n');
    put('finance/b\u202e.md', '---\ntype: [\n---\n');
    const r = importOkf();
    expect(r.out).toContain('0 items');
    expect(r.err).toContain('a\\u{a}  new \\u{1b}[2J');
    expect(importOkf('--name', 'x\u001b')).toMatchObject({
      code: 2,
      err: expect.stringContaining('x\\u{1b}'),
    });
    expect(r.err).toContain('b\\u{202e}.md');
    for (const c of ['\u001b', '\u202e'])
      expect(r.out + r.err).not.toContain(c);
  });

  it('refuses an unknown item or author, and a bad subject', () => {
    revenue('One.');
    for (const [args, message] of [
      [['P-1=nope', '--by', 'alice'], /has no item nope/],
      [['P-1=metrics/revenue', '--by', 'eve'], /not on the roster/],
      [
        ['P-1=metrics/revenue', '--by', 'alice', '--subject', 'nope'],
        /not a valid claim content/,
      ],
    ] as const)
      expect(importOkf('--select', ...args)).toMatchObject({
        code: 1,
        err: expect.stringMatching(message),
      });
  });

  it('uses a format the config registers, and refuses one in config.json', () => {
    const lines = `{ id: 'lines', version: '1', export: (v) => [{ path: 'claims.txt', text: [...v.claims.keys()].join('\\n') }] }`;
    const config = (formats: string) =>
      put('f.mjs', `export default { builtins: true, formats: ${formats} };\n`);
    const run = (...a: string[]) =>
      cli(...a, '--format', 'lines', '--config', 'f.mjs');
    config(`[${lines}]`);
    expect(run('export', '--out', 'o').code).toBe(0);
    expect(readFileSync(at('o/claims.txt'), 'utf8')).toBe('c1');
    mkdirSync(at('finance'));
    expect(run('import', '--from', 'finance').err).toMatch(
      /can't be imported from/,
    );
    config('[{}]');
    expect(run('export', '--out', 'o').err).toMatch(/formats\[0\]: id must be/);
    put('.assurance/config.json', '{"formats":[]}');
    expect(cli('export', '--format', 'okf', '--out', 'o2').err).toMatch(
      /formats need code/,
    );
  });
});
