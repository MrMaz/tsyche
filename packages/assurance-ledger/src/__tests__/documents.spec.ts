import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { declarationsIn } from '../declarations';
import { checkDocument } from '../documents';
import { readLedger } from '../reader';
import type { LedgerRecord } from '../types';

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
  throw new Error(`documents.spec: ${CLI} is not built; run pnpm build first`);

const start = () => genesis({ sets: { roster: genesis().sets?.roster ?? {} } });
const settle = (
  id: string,
  claim: string,
  what: ReturnType<typeof content>,
  supersedes?: string,
) =>
  decision({
    id,
    settles: [
      {
        claim,
        content: what,
        ...(supersedes ? { supersedes, because: 'Changed.' } : {}),
      },
    ],
  });
const withdraw = (id: string, claim: string, supersedes: string) =>
  decision({
    id,
    settles: [{ claim, withdraw: true, supersedes, because: 'Gone.' }],
  });
/**
 * INV-1, INV-2 and OTHER-1 are settled; INV-3 is withdrawn.
 */
const base = () => [
  start(),
  settle('D-1', 'INV-1', content('One.')),
  settle('D-2', 'INV-2', content('Two.')),
  settle('D-3', 'INV-3', content('Three.')),
  withdraw('D-4', 'INV-3', 'D-3'),
  settle('D-5', 'OTHER-1', content('Other.')),
];

describe('declarationsIn', () => {
  it('reads each kind, over several lines, with the line it starts on', () => {
    expect(
      declarationsIn(
        '<!-- reviewed: D-1 -->\r\n\r\n<!--explains: A-1,\r\n  A-2-->\r\n<!-- omits: A-3, A-4\r\n  Internal: `x` only -->',
      ),
    ).toEqual([
      { kind: 'reviewed', line: 1, ids: ['D-1'] },
      { kind: 'explains', line: 3, ids: ['A-1', 'A-2'] },
      {
        kind: 'omits',
        line: 5,
        ids: ['A-3', 'A-4'],
        reason: 'Internal: `x` only',
      },
    ]);
  });

  it('ignores other comments, and code', () => {
    const c = '<!-- explains: A-1 -->';
    for (const text of [
      '<!-- explains A-1 -->',
      '<!-- note: A-1 -->',
      `\`${c}\``,
      `\`\` ${c} \` \`\``,
      `\`\`\`md\n${c}\n\`\`\``,
      `- ~~~\n  ${c}\n  ~~~`,
      `\`\`\`\n${c}`,
      `\`\`\`\`\n\`\`\`\n${c}\n\`\`\`\``,
      // not at the start of a line: may be an example
      `    ${c}`,
      `\t${c}`,
      `  ${c}`,
      `text ${c}`,
      `\\${c}`,
      `- a \` key\n- \`${c}\``,
      // lines that look like the end of a fence but aren't
      `\`\`\`\nx\n    \`\`\`\n${c}\n\`\`\``,
      `\`\`\`\n> \`\`\`\n${c}\n\`\`\``,
      `\`\`\`\n\`\`\`md\n${c}\n\`\`\``,
      `~~~\n\`\`\`\n${c}\n~~~`,
      `  \`\`\`\n${c}\n  \`\`\``,
      // a list item's fence, whose end doesn't start another
      `- \`\`\`\n  x\n  \`\`\`\n\n\`\`\`\n${c}\n\`\`\``,
      `1.  a\n\n\t\`\`\`\n\tx\n\t\`\`\`\n\`\`\`\n${c}\n\`\`\``,
      `* * *\n  \`\`\`\n${c}\n  \`\`\``,
      // inside another comment, or after one that never ends
      `<!-- draft\n${c}`,
      `<!-- draft\n\n${c.slice(0, -3)}`,
    ])
      expect(declarationsIn(text)).toEqual([]);
    expect(declarationsIn(`\`\`\`\nx\n\`\`\`\n${c}`)).toMatchObject([
      { line: 4, ids: ['A-1'] },
    ]);
    for (const text of [
      `a \` b\n${c}\nc \` d`,
      `> \`\`\`\n> a\n\n${c}`,
      `- \`\`\`\n  a\n${c}`,
      `<!--\n\`\`\`\n-->\n${c}`,
      `\`\`\`a\`\`\`\n${c}`,
    ])
      expect(declarationsIn(text)).toHaveLength(1);
  });

  it('reads very large files', () => {
    const fence = `\`\`\`\n${'x\n'.repeat(4_000_000)}\`\`\`\n<!-- explains: A-1 -->`;
    expect(declarationsIn(fence)).toHaveLength(1);
    expect(declarationsIn('<!--\n'.repeat(200_000))).toEqual([]);
  });

  it.each([
    '<!-- explains: -->',
    '<!-- explains: A-1, -->',
    '<!-- explains: A-1 A-2 -->',
    '<!-- omits: -->',
    '<!-- omits: A-1: why -->',
    '<!-- omits: A-1 , A-2: why -->',
    '<!-- reviewed: D-1, D-2 -->',
    '<!-- reviewed: yesterday, mostly -->',
  ])('says that %s is malformed', (text) => {
    const [d] = declarationsIn(text);
    expect(d.problem).toMatch(/must be/);
    expect(d.ids).toEqual([]);
  });

  it('needs a reason with words in it', () => {
    for (const text of ['<!-- omits: A-1 -->', '<!-- omits: A-1 - -->'])
      expect(declarationsIn(text)).toMatchObject([
        { ids: ['A-1'], problem: expect.stringMatching(/reason/) },
      ]);
  });
});

describe('checkDocument', () => {
  const run = async (
    texts: string | string[],
    records: LedgerRecord[] = base(),
    claims = (id: string) => id.startsWith('INV-'),
  ) => {
    const view = await readLedger(ledger(...records));
    expect(view.failures).toEqual([]);
    const r = checkDocument(
      view,
      claims,
      [texts].flat().map((text, i) => ({ path: `${i}.md`, text })),
    );
    return {
      counts: [r.explained, r.omitted, r.notConsidered],
      problems: r.problems.map((p) =>
        [p.path, p.line, p.reason].filter((x) => x !== undefined).join(':'),
      ),
    };
  };
  const all = '<!-- reviewed: D-5 -->\n<!-- explains: INV-1, INV-2 -->';

  it('passes when each claim is explained or omitted, in any of the files', async () => {
    expect(
      await run([
        '<!-- reviewed: D-2 -->\n<!-- explains: INV-1 -->',
        '<!-- reviewed: D-5 -->\n<!-- omits: INV-2 Internal. -->',
      ]),
    ).toEqual({ counts: [1, 1, 0], problems: [] });
  });

  it('fails on a claim nobody considered, also one only named', async () => {
    expect(
      await run('INV-2\n<!-- reviewed: D-5 -->\n<!-- explains: INV-1 -->'),
    ).toEqual({
      counts: [1, 0, 1],
      problems: ['INV-2 is neither explained nor omitted'],
    });
    expect((await run('')).counts).toEqual([0, 0, 2]);
  });

  it('fails on a claim added later, until it is declared', async () => {
    const more = [
      ...base(),
      settle('D-6', 'INV-6', content('Six.', [], { enforced: false })),
    ];
    expect((await run(all, more)).problems).toEqual([
      'INV-6 is neither explained nor omitted',
    ]);
    expect(
      (await run(all.replace('D-5', 'D-6').replace('-2', '-2, INV-6'), more))
        .problems,
    ).toEqual([]);
    expect((await run(all.replace('-2', '-2, INV-6'), more)).problems).toEqual([
      '0.md:2:INV-6 was settled by D-6, after the review at D-5',
    ]);
  });

  it('fails on a claim whose text or enforcement changed since the review', async () => {
    const changed = [
      ...base(),
      settle('D-6', 'INV-1', content('One, but new.'), 'D-1'),
      settle('D-7', 'INV-1', content('One, but new.', ['ts:pkg#Z']), 'D-6'),
      settle('D-8', 'INV-2', content('Two.', [], { enforced: false }), 'D-2'),
    ];
    expect((await run(all, changed)).problems).toEqual([
      '0.md:2:INV-1 was changed by D-6, after the review at D-5',
      '0.md:2:INV-2 was changed by D-8, after the review at D-5',
    ]);
    expect((await run(all.replace('D-5', 'D-8'), changed)).problems).toEqual(
      [],
    );
    expect(
      (
        await run(
          '<!-- reviewed: D-5 -->\n<!-- omits: INV-1, INV-2 No. -->',
          changed,
        )
      ).problems,
    ).toHaveLength(2);
  });

  it('does not ask for a review when only the subjects changed', async () => {
    const records = [
      ...base(),
      settle('D-6', 'INV-1', content('One.', ['ts:pkg#Z']), 'D-1'),
    ];
    expect((await run(all, records)).problems).toEqual([]);
  });

  it('fails on what is not a settled claim, whatever the filter', async () => {
    expect(
      (
        await run(
          `${all}\n<!-- explains: INV-3, OTHER-1 -->\n<!-- omits: INV-9, D-1 Why. -->`,
        )
      ).problems,
    ).toEqual([
      '0.md:3:INV-3 is withdrawn (by D-4)',
      '0.md:4:INV-9 is not in the ledger',
      '0.md:4:D-1 is a decision, not a claim',
    ]);
  });

  it('fails on a claim both explained and omitted', async () => {
    expect(
      (await run([all, '<!-- reviewed: D-5 -->\n<!-- omits: INV-1 No. -->']))
        .problems,
    ).toEqual(['1.md:2:INV-1 is both explained and omitted']);
  });

  it('needs one reviewed marker in each file that declares, naming a decision', async () => {
    const explains = '<!-- explains: INV-1, INV-2 -->';
    expect((await run(explains)).problems).toEqual([
      expect.stringMatching(/^0\.md:1:.*no reviewed/),
    ]);
    expect((await run(`<!-- reviewed: D-1 -->\n${all}`)).problems).toEqual([
      expect.stringMatching(/^0\.md:2:.*more than one reviewed/),
    ]);
    expect((await run(all.replace('D-5', 'D-9'))).problems).toEqual([
      '0.md:1:reviewed names D-9, which is not a decision in the ledger',
    ]);
    expect((await run(`<!-- reviewed: -->\n${explains}`)).problems).toEqual([
      expect.stringMatching(/^0\.md:1:reviewed must be/),
    ]);
  });

  it('counts an omission without a reason once, as that', async () => {
    const r = await run('<!-- reviewed: D-5 -->\n<!-- omits: INV-1, INV-2 -->');
    expect(r.counts).toEqual([0, 2, 0]);
    expect(r.problems).toEqual([expect.stringMatching(/^0\.md:2:.*reason/)]);
  });

  it('fails when the filter matches no settled claim', async () => {
    expect((await run('', base(), (id) => id === 'INV-3')).problems).toEqual([
      'its claims filter matches no settled claim',
    ]);
  });
});

describe('the documents command', () => {
  let dir: string;
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const cliIn = (cwd: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, 'documents', ...args], {
      cwd,
      encoding: 'utf8',
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const cli = (...args: string[]) => cliIn(dir, ...args);
  const config = (documents: unknown) =>
    put('.assurance/config.json', JSON.stringify({ documents }));

  beforeEach(() => {
    dir = scratch('documents');
    // its own repository: paths in the config start at the top level
    git(dir, 'init', '-q');
    writeLedgerDir(dir, ledger(...base()));
    config([{ claims: 'id:^INV-', in: ['skills/a'] }]);
    put(
      'skills/a/SKILL.md',
      '<!-- reviewed: D-5 -->\n<!-- explains: INV-1 -->\n<!-- omits: INV-2 No. -->\n',
    );
  });
  afterEach(() => removeScratch(dir));

  it('passes, from any directory of the repository', () => {
    const pass = {
      code: 0,
      out: 'PASS  demo (skills/a): 1 explained, 1 omitted, 0 not considered\n',
      err: '',
    };
    expect(cli()).toEqual(pass);
    expect(cliIn(join(dir, 'skills'), '--ledger', '../.assurance')).toEqual(
      pass,
    );
  });

  it('checks each document, and fails if one does', () => {
    config([
      { claims: 'id:^INV-', in: ['skills/a'] },
      { claims: 'id:.', in: ['README.md', 'skills/a'] },
    ]);
    put('README.md', 'Hello.');
    expect(cli()).toEqual({
      code: 1,
      out: [
        'PASS  demo (skills/a): 1 explained, 1 omitted, 0 not considered',
        'FAIL  demo (README.md, skills/a): 1 explained, 1 omitted, 1 not considered',
        '  OTHER-1 is neither explained nor omitted',
        '',
      ].join('\n'),
      err: '',
    });
  });

  it('prints the file and line of a problem, and files it cannot read', () => {
    put('skills/a/b.md', Buffer.from([0xff, 0xfe]));
    put('skills/a/c.md', '\n<!-- reviewed: D-5 -->\n<!-- explains: INV-9 -->');
    const r = cli();
    expect(r.code).toBe(1);
    expect(r.out).toContain('\n  skills/a/b.md: not UTF-8\n');
    expect(r.out).toContain(
      '\n  skills/a/c.md:3: INV-9 is not in the ledger\n',
    );
  });

  it('refuses a config it cannot use', () => {
    const err = (documents: unknown) => {
      config(documents);
      const r = cli();
      expect(r.code).toBe(2);
      return r.err;
    };
    const ok = { claims: 'id:^INV-', in: ['skills'] };
    expect(err(undefined)).toMatch(/needs documents in the config/);
    expect(err([])).toMatch(/needs documents in the config/);
    expect(err({})).toMatch(/documents must be an array/);
    expect(err([1])).toMatch(/documents\[0\] must be an object/);
    expect(err([ok, { ...ok, inn: 1 }])).toMatch(/documents\[1\]\.inn is not/);
    expect(err([{ in: ['a'] }])).toMatch(/documents\[0\]\.claims/);
    expect(err([{ ...ok, claims: '^INV-' }])).toMatch(/documents\[0\]\.claims/);
    expect(err([{ ...ok, claims: 'id:(' }])).toMatch(/not a valid regex/);
    for (const paths of [undefined, 'skills', [], [''], [1]])
      expect(err([{ ...ok, in: paths }])).toMatch(/documents\[0\]\.in must/);
    expect(err([{ ...ok, in: ['nope'] }])).toMatch(/nope does not exist/);
    mkdirSync(join(dir, 'empty'));
    expect(err([{ ...ok, in: ['empty'] }])).toMatch(/no Markdown to check/);
  });

  it('reads config.mjs, and refuses a ledger with problems', () => {
    put(
      'c.mjs',
      "export default { documents: [{ claims: 'id:^INV-', in: ['skills/a'] }] };\n",
    );
    expect(cli('--config', 'c.mjs').code).toBe(0);
    put('.assurance/ledger/0009-bad.alr.json', 'null');
    expect(cli()).toMatchObject({
      code: 1,
      err: expect.stringMatching(/the ledger has problems/),
    });
  });
});
