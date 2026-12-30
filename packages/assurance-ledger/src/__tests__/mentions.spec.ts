import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { checkMentions, mentionPatternProblem, mentionsIn } from '../mentions';
import { readLedger } from '../reader';

import {
  MODULES,
  content,
  decision,
  evidenceLedger,
  genesis,
  ledger,
  removeScratch,
  scratch,
  writeLedgerDir,
} from './helpers';

const CLI = join(__dirname, '..', '..', 'dist', 'cli.js');
if (!existsSync(CLI))
  throw new Error(`mentions.spec: ${CLI} is not built; run pnpm build first`);

describe('mentions', () => {
  const ids = (text: string, pattern = 'INV-\\d{3}') =>
    mentionsIn(text, pattern).map((m) => m.id);

  it('finds ids in prose, links and emphasis, with their lines', () => {
    expect(
      mentionsIn(
        'See INV-001.\r\n\r\n_INV-002_ [INV-003](claims/INV-003.md)\n',
        'INV-\\d{3}',
      ),
    ).toEqual([
      { line: 1, id: 'INV-001' },
      { line: 3, id: 'INV-002' },
      { line: 3, id: 'INV-003' },
    ]);
  });

  it('takes the letters and digits that adjoin a match as part of the id', () => {
    expect(ids('INV-0041')).toEqual(['INV-0041']);
    expect(ids('XINV-004')).toEqual(['XINV-004']);
    expect(ids('INV-004-draft')).toEqual(['INV-004']);
    expect(ids('INV-12', 'INV-\\d')).toEqual(['INV-12']);
    expect(ids('none', '(?=n)|INV')).toEqual([]);
  });

  it('prefers a longer id the ledger has, where the text has all of it', () => {
    const known = ['INV-004', 'INV-004.1', 'INV-004-B', 'OLD-INV-004'];
    const of = (text: string) =>
      mentionsIn(text, 'INV-\\d+', known).map((m) => m.id);
    expect(of('INV-004.1. INV-004-B, _OLD-INV-004_')).toEqual([
      'INV-004.1',
      'INV-004-B',
      'OLD-INV-004',
    ]);
    for (const text of ['INV-004.', 'INV-004.md', 'INV-004-Bee', 'x/INV-004'])
      expect(of(text)).toEqual(['INV-004']);
  });

  it('says why an id is not a settled claim', async () => {
    const v = await readLedger(evidenceLedger(), { modules: MODULES });
    const text = 'C-1 C-3\nC-4\nd2 P-1\nC-99\n';
    expect(
      checkMentions(v, '[A-Z]-\\d+|d\\d', [{ path: 'a.md', text }]),
    ).toEqual({
      mentions: 6,
      ids: 6,
      problems: [
        { path: 'a.md', line: 2, id: 'C-4', reason: 'is withdrawn (by d2)' },
        {
          path: 'a.md',
          line: 3,
          id: 'd2',
          reason: 'is a decision, not a claim',
        },
        {
          path: 'a.md',
          line: 3,
          id: 'P-1',
          reason: 'is a statement, not a claim',
        },
        { path: 'a.md', line: 4, id: 'C-99', reason: 'is not in the ledger' },
      ],
    });
  });

  it('does not take the decision a reviewed marker names for a claim', async () => {
    const v = await readLedger(evidenceLedger(), { modules: MODULES });
    const text = '<!-- reviewed:\r\nd2 -->\r\nC-1 d2\r\n';
    const r = checkMentions(v, '[A-Z]-\\d+|d\\d', [{ path: 'a.md', text }]);
    expect(r.mentions).toBe(2);
    expect(r.problems).toMatchObject([{ line: 3, id: 'd2' }]);
    const claim = [{ path: 'a.md', text: '<!-- reviewed: C-4 -->' }];
    expect(checkMentions(v, 'C-\\d+', claim).problems).toHaveLength(1);
  });

  it.each([
    [undefined, /must be a regex/],
    ['', /must be a regex/],
    ['(', /not a valid regex/],
    ['x*', /matches empty text/],
  ])('refuses %j as a pattern', (pattern, why) => {
    expect(mentionPatternProblem(pattern)).toMatch(why);
  });
});

describe('the mentions command', () => {
  let dir: string;
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const config = (mentions: unknown) =>
    put('.assurance/config.json', JSON.stringify({ mentions }));

  beforeEach(() => {
    dir = scratch('mentions');
    writeLedgerDir(
      dir,
      ledger(
        genesis({ sets: { roster: genesis().sets?.roster ?? {} } }),
        decision({
          id: 'D-1',
          settles: [
            { claim: 'INV-1', content: content('One.') },
            { claim: 'INV-2', content: content('Two.') },
          ],
        }),
        decision({
          id: 'D-2',
          settles: [
            {
              claim: 'INV-2',
              withdraw: true,
              supersedes: 'D-1',
              because: 'Gone.',
            },
          ],
        }),
      ),
    );
    config({ pattern: 'INV-\\d+' });
  });
  afterEach(() => removeScratch(dir));

  it('passes settled claims, and skips the export shipped beside them', () => {
    put('skills/a/SKILL.md', 'Rests on INV-1.\n');
    const out = 'skills/a/references/claims';
    expect(cli('export', '--format', 'okf', '--out', out).code).toBe(0);
    expect(cli('mentions', '--in', 'skills')).toEqual({
      code: 0,
      out: 'PASS  demo: 1 mention of 1 id in 1 file\n',
      err: '',
    });
    // with only an export there, nothing was checked: that is not a pass
    expect(cli('mentions', '--in', out).code).toBe(2);
    expect(cli('mentions', '--in', `${out}/claims`).code).toBe(2);
    // a file put beside the export's is still checked
    put(`${out}/mine.md`, '\nINV-2\n');
    expect(cli('mentions', '--in', 'skills')).toMatchObject({
      code: 1,
      out: expect.stringContaining(
        `  ${out}/mine.md:2: INV-2 is withdrawn (by D-2)\n`,
      ),
    });
  });

  it('reads files and directories, each once, and fails on one it cannot read', () => {
    put('README.md', 'INV-1 and INV-9');
    put('docs/a.md', 'INV-1');
    put('docs/a.txt', 'INV-8');
    const r = cli('mentions', '--in=README.md', '--in=docs', '--in=docs/a.md');
    expect(r).toMatchObject({ code: 1, err: '' });
    expect(r.out).toBe(
      'FAIL  demo: 3 mentions of 2 ids in 2 files\n  README.md:1: INV-9 is not in the ledger\n',
    );
    put('docs/b.md', Buffer.from([0xff, 0xfe]));
    expect(cli('mentions', '--in', 'docs')).toMatchObject({
      code: 1,
      out: expect.stringContaining('docs/b.md: not UTF-8'),
    });
  });

  it('does not pass when there is nothing to check, or no way to', () => {
    mkdirSync(join(dir, 'empty'));
    put('a.md', 'INV-1');
    const err = (...args: string[]) => {
      const r = cli('mentions', ...args);
      expect(r.code).toBe(2);
      return r.err;
    };
    expect(err()).toMatch(/--in is required/);
    expect(err('--in', 'nope')).toMatch(/does not exist/);
    expect(err('--in', 'empty')).toMatch(/no Markdown to check/);
    config({ pattern: '(' });
    expect(err('--in', 'a.md')).toMatch(/mentions\.pattern is not a valid/);
    config({ patern: 'x' });
    expect(err('--in', 'a.md')).toMatch(/mentions\.patern is not an option/);
    config([]);
    expect(err('--in', 'a.md')).toMatch(/mentions must be an object/);
    config(undefined);
    expect(err('--in', 'a.md')).toMatch(/needs a pattern/);
    put('c.mjs', "export default { mentions: { pattern: 'INV-\\\\d+' } };\n");
    expect(cli('mentions', '--in', 'a.md', '--config', 'c.mjs').code).toBe(0);
    put('.assurance/ledger/0009-bad.alr.json', 'null');
    expect(cli('mentions', '--in', 'a.md', '--config', 'c.mjs')).toMatchObject({
      code: 1,
      err: expect.stringMatching(/the ledger has problems/),
    });
  });
});
