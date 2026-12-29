import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  AuthoringError,
  DuplicateFindingError,
  PLACEHOLDER,
  draftDecision,
  draftFinding,
  draftProposal,
  draftRejection,
  localTimestamp,
  placeholderPaths,
  proposalContent,
  recordFileName,
  recordTime,
  slugOf,
  sponsorStatement,
} from '../authoring';
import { filesBinding, tsBinding } from '../bindings';
import { changedPaths, locatorsForPaths } from '../changed';
import { statementDigest } from '../digest';
import { loadLedgerAtGitRev, loadLedgerDir } from '../loader';
import { readLedger } from '../reader';
import { validateTimestamp } from '../schema';

import {
  MODULES,
  content,
  evidenceLedger,
  git,
  removeScratch,
  scratch,
  statement,
  writeLedgerDir,
} from './helpers';

const view = () => readLedger(evidenceLedger(), { modules: MODULES });

describe('draftDecision', () => {
  it('settles a new claim with no supersedes or because', async () => {
    const d = draftDecision(await view(), {
      id: 'd3',
      at: '2026-12-01T09:00:00-05:00',
      title: 'New',
      settle: [{ claim: 'C-7', content: content('Seven.') }],
    });
    expect(d).toEqual({
      type: 'decision',
      id: 'd3',
      at: '2026-12-01T09:00:00-05:00',
      title: 'New',
      settles: [{ claim: 'C-7', content: content('Seven.') }],
    });
    expect(d).not.toHaveProperty('acceptedBy');
  });

  it('fills supersedes from the ledger for a re-settled or withdrawn claim, with a placeholder because', async () => {
    const d = draftDecision(await view(), {
      id: 'd3',
      title: 'Change',
      settle: [{ claim: 'C-6', content: content('Six, changed.') }],
      withdraw: ['C-1'],
    });
    expect(d.settles).toEqual([
      {
        claim: 'C-6',
        content: content('Six, changed.'),
        supersedes: 'd2',
        because: expect.stringContaining(PLACEHOLDER),
      },
      {
        claim: 'C-1',
        withdraw: true,
        supersedes: 'g',
        because: expect.stringContaining(PLACEHOLDER),
      },
    ]);
    expect(placeholderPaths(d)).toEqual([
      '/settles/0/because',
      '/settles/1/because',
    ]);
    const given = draftDecision(await view(), {
      id: 'd3',
      title: 'Change',
      withdraw: ['C-1'],
      because: 'superseded by C-6',
    });
    expect(given.settles?.[0].because).toBe('superseded by C-6');
    expect(placeholderPaths(given)).toEqual([]);
  });

  it('re-settles a withdrawn claim, superseding the decision that withdrew it', async () => {
    const d = draftDecision(await view(), {
      id: 'd3',
      title: 'Back',
      settle: [{ claim: 'C-4', content: content('Four is back.') }],
      because: 'needed again',
    });
    expect(d.settles?.[0]).toMatchObject({
      supersedes: 'd2',
      because: 'needed again',
    });
  });

  it('answers statements; an accepted proposal names the claim settled with its content', async () => {
    const v = await view();
    const d = draftDecision(v, {
      id: 'd3',
      title: 'Answers',
      settle: [{ claim: 'C-7', content: proposalContent(v, 'P-1') }],
      answers: [
        {
          statement: 'P-1',
          outcome: 'accepted',
          reason: 'observed and agreed',
        },
        { statement: 'P-2', outcome: 'declined' },
        { statement: 'O-1', outcome: 'declined', reason: 'it is secure' },
      ],
    });
    expect(d.answers).toEqual([
      {
        statement: 'P-1',
        outcome: 'accepted',
        reason: 'observed and agreed',
        claim: 'C-7',
      },
      {
        statement: 'P-2',
        outcome: 'declined',
        reason: expect.stringContaining(PLACEHOLDER),
      },
      { statement: 'O-1', outcome: 'declined', reason: 'it is secure' },
    ]);
  });

  it('refuses what the checker would refuse, with a reason', async () => {
    const v = await view();
    const bad = (input: Parameters<typeof draftDecision>[1], msg: RegExp) =>
      expect(() => draftDecision(v, input)).toThrow(msg);
    bad(
      { id: 'C-1', title: 't', withdraw: ['C-2'] },
      /already used by a claim/,
    );
    bad({ id: 'bad id', title: 't', withdraw: ['C-2'] }, /not a valid id/);
    bad({ id: 'd3', title: ' ', withdraw: ['C-2'] }, /needs a title/);
    bad({ id: 'd3', title: 't' }, /something to settle/);
    bad({ id: 'd3', title: 't', withdraw: ['C-4'] }, /already withdrawn/);
    bad(
      { id: 'd3', title: 't', withdraw: ['C-99'] },
      /not a claim in the ledger/,
    );
    bad(
      {
        id: 'd3',
        title: 't',
        withdraw: ['C-1'],
        settle: [{ claim: 'C-1', content: content('x') }],
      },
      /named twice/,
    );
    bad(
      {
        id: 'd3',
        title: 't',
        settle: [{ claim: 'P-1', content: content('x') }],
      },
      /already used by a statement/,
    );
    bad(
      {
        id: 'd3',
        title: 't',
        settle: [{ claim: 'C-7', content: { text: 'no consequence' } }],
      },
      /not a valid claim content/,
    );
    bad(
      {
        id: 'd3',
        title: 't',
        answers: [{ statement: 'P-3', outcome: 'declined' }],
      },
      /not open \(answered in d2\)/,
    );
    bad(
      {
        id: 'd3',
        title: 't',
        answers: [{ statement: 'C-1', outcome: 'declined' }],
      },
      /not a statement/,
    );
    bad(
      {
        id: 'd3',
        title: 't',
        answers: [{ statement: 'P-1', outcome: 'accepted' }],
      },
      /can't tell which claim proposal P-1 became/,
    );
    expect(() => proposalContent(v, 'C-1')).toThrow(AuthoringError);
  });
});

describe('draftProposal and draftFinding', () => {
  it('drafts a proposal', async () => {
    const v = await view();
    const p = draftProposal(v, {
      id: 'P-9',
      by: 'bot',
      about: 'C-1',
      content: content('One, better.'),
      reason: 'clearer',
    });
    expect(p).toEqual({
      type: 'statement',
      id: 'P-9',
      at: expect.any(String),
      by: 'bot',
      about: 'C-1',
      stance: 'proposes',
      proposal: { content: content('One, better.'), reason: 'clearer' },
    });
    expect(() =>
      draftProposal(v, {
        id: 'P-9',
        by: 'mallory',
        content: content('x'),
        reason: 'r',
      }),
    ).toThrow(/not on the roster/);
    expect(() =>
      draftProposal(v, {
        id: 'P-9',
        by: 'bot',
        about: 'P-1',
        content: content('x'),
        reason: 'r',
      }),
    ).toThrow(/not a claim/);
    expect(() =>
      draftProposal(v, {
        id: 'P-9',
        by: 'bot',
        content: content('x'),
        reason: '',
      }),
    ).toThrow(/needs a reason/);
  });

  it('drafts a finding with its fingerprint under ext.assurance', async () => {
    const v = await view();
    const f = draftFinding(v, {
      id: 'F-1',
      by: 'bot',
      stance: 'opposes',
      about: 'C-2',
      content: 'It leaks.',
      fingerprint: 'C-2|leak',
    });
    expect(f).toEqual({
      type: 'statement',
      id: 'F-1',
      at: expect.any(String),
      by: 'bot',
      about: 'C-2',
      stance: 'opposes',
      content: 'It leaks.',
      ext: { assurance: { fingerprint: 'C-2|leak' } },
    });
    expect(() =>
      draftFinding(v, {
        id: 'F-1',
        by: 'bot',
        stance: 'opposes',
        content: 'x',
      }),
    ).toThrow(/needs --about/);
  });

  it('refuses a duplicate of an open statement or a draft with the same fingerprint, naming it', async () => {
    const v = await view();
    const input = {
      id: 'F-2',
      by: 'bot',
      stance: 'notes' as const,
      content: 'Stale again.',
      fingerprint: 'C-1|stale-doc',
    };
    expect(() => draftFinding(v, input)).toThrow(DuplicateFindingError);
    try {
      draftFinding(v, input);
    } catch (e) {
      expect((e as DuplicateFindingError).existing).toBe('N-1');
    }
    const draft = {
      type: 'statement',
      id: 'F-3',
      ext: { assurance: { fingerprint: 'new|fp' } },
    };
    expect(() =>
      draftFinding(v, { ...input, fingerprint: 'new|fp' }, [draft]),
    ).toThrow(/among the drafts: F-3/);
    // an answered statement with the fingerprint is no longer open: not a duplicate
    const n1 = v.statements.get('N-1');
    if (n1)
      n1.answer = { decision: 'd2', outcome: 'accepted', reason: 'fixed' };
    expect(draftFinding(v, input).id).toBe('F-2');
  });
});

describe('record times (at)', () => {
  it('localTimestamp writes the local time to the second, with the local offset', () => {
    const date = new Date('2026-11-28T19:05:07.890Z');
    const at = localTimestamp(date);
    expect(validateTimestamp(at).valid).toBe(true);
    expect(at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/,
    );
    expect(Date.parse(at)).toBe(Date.parse('2026-11-28T19:05:07Z'));
    const off = -date.getTimezoneOffset();
    if (off === 0) expect(at.endsWith('Z')).toBe(true);
    else
      expect(at.slice(-6)).toBe(
        `${off < 0 ? '-' : '+'}${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}:${String(Math.abs(off) % 60).padStart(2, '0')}`,
      );
  });

  it('every draft gets a valid at for now, unless one is given', async () => {
    const v = await view();
    const before = Math.floor(Date.now() / 1000) * 1000;
    const drafts = [
      draftDecision(v, {
        id: 'd3',
        title: 'New',
        settle: [{ claim: 'C-7', content: content('Seven.') }],
      }),
      draftProposal(v, {
        id: 'P-9',
        by: 'bot',
        content: content('Nine.'),
        reason: 'r',
      }),
      draftFinding(v, { id: 'F-1', by: 'bot', stance: 'notes', content: 'n' }),
    ];
    const after = Date.now();
    for (const d of drafts) {
      expect(validateTimestamp(d.at).valid).toBe(true);
      expect(Date.parse(d.at)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(d.at)).toBeLessThanOrEqual(after);
    }
    const at = '2026-11-28T14:05:00-05:00';
    expect(
      draftDecision(v, {
        id: 'd3',
        at,
        title: 'New',
        settle: [{ claim: 'C-7', content: content('Seven.') }],
      }).at,
    ).toBe(at);
    expect(
      draftProposal(v, {
        id: 'P-9',
        at,
        by: 'bot',
        content: content('Nine.'),
        reason: 'r',
      }).at,
    ).toBe(at);
    expect(
      draftFinding(v, {
        id: 'F-1',
        at,
        by: 'bot',
        stance: 'notes',
        content: 'n',
      }).at,
    ).toBe(at);
  });

  it('refuses a given at that is not a date-time with an offset', async () => {
    const v = await view();
    for (const at of [
      '2026-11-28T14:05:00',
      '2026-11-28',
      'yesterday',
      '2026-02-30T00:00:00Z',
    ]) {
      expect(() => recordTime(at)).toThrow(AuthoringError);
      expect(() =>
        draftDecision(v, { id: 'd3', at, title: 'New', withdraw: ['C-2'] }),
      ).toThrow(/not an RFC 3339 date-time with an offset/);
      expect(() =>
        draftProposal(v, {
          id: 'P-9',
          at,
          by: 'bot',
          content: content('Nine.'),
          reason: 'r',
        }),
      ).toThrow(/not an RFC 3339/);
      expect(() =>
        draftFinding(v, {
          id: 'F-1',
          at,
          by: 'bot',
          stance: 'notes',
          content: 'n',
        }),
      ).toThrow(/not an RFC 3339/);
    }
  });
});

describe('file names and slugs', () => {
  it('numbers the next file after the highest, keeping the existing width', () => {
    const rec = {
      type: 'decision',
      id: 'REPOSITORY-DEC-012',
      title: "Transactions: join, don't nest!",
    };
    expect(
      recordFileName(
        ['0001-core-a.alr.json', '0009-core-b.alr.json', '.gitkeep'],
        rec,
      ),
    ).toBe('0010-transactions-join-don-t-nest.alr.json');
    expect(recordFileName(['000001-core-a.alr.json'], rec)).toBe(
      '000002-transactions-join-don-t-nest.alr.json',
    );
    expect(recordFileName([], rec)).toBe(
      '0001-transactions-join-don-t-nest.alr.json',
    );
    expect(
      recordFileName(['9999-x-y.alr.json'], {
        type: 'statement',
        id: 'F1',
        content: 'The doc is stale',
      }),
    ).toBe('10000-the-doc-is-stale.alr.json');
    expect(
      recordFileName([], {
        type: 'statement',
        id: 'P-1',
        proposal: { content: { text: 'Één ding' }, reason: 'r' },
      }),
    ).toBe('0001-een-ding.alr.json');
    // no title or text to slug: the id's slug
    expect(
      recordFileName([], { type: 'decision', id: 'd5', title: '!!!' }),
    ).toBe('0001-d5.alr.json');
  });

  it('slugOf cuts at a word boundary', () => {
    expect(slugOf('a'.repeat(10) + ' ' + 'b'.repeat(10), 15)).toBe(
      'aaaaaaaaaa',
    );
    expect(slugOf('x'.repeat(60), 48)).toHaveLength(48);
  });

  it('placeholderPaths escapes JSON pointer segments', () => {
    expect(placeholderPaths({ 'a/b': [`x ${PLACEHOLDER}`] })).toEqual([
      '/a~1b/0',
    ]);
  });
});

describe('the loader ignores drafts/', () => {
  it('in a directory and at a git revision', () => {
    const tmp = scratch('drafts');
    try {
      const dir = writeLedgerDir(tmp, evidenceLedger());
      mkdirSync(join(dir, 'drafts'));
      writeFileSync(
        join(dir, 'drafts', 'd3.alr.json'),
        '{"type":"decision","id":"d3"}',
      );
      writeFileSync(join(dir, 'drafts', 'notes.txt'), 'not json');
      const loaded = loadLedgerDir(dir);
      expect(loaded.issues).toEqual([]);
      expect(loaded.ledger.records).toHaveLength(
        evidenceLedger().records.length,
      );
      git(tmp, 'init', '-q');
      git(tmp, 'add', '.');
      git(tmp, 'commit', '-q', '-m', 'x');
      const atRev = loadLedgerAtGitRev(tmp, 'HEAD', '.assurance');
      expect(atRev?.issues).toEqual([]);
      expect(atRev?.ledger.records).toHaveLength(
        evidenceLedger().records.length,
      );
    } finally {
      removeScratch(tmp);
    }
  });
});

describe('changed paths and locators', () => {
  let repo: string;
  beforeAll(() => {
    repo = scratch('changed');
    const write = (rel: string, text: string) => {
      mkdirSync(join(repo, rel, '..'), { recursive: true });
      writeFileSync(join(repo, rel), text);
    };
    write('package.json', '{"name":"root","private":true}');
    write('packages/core/package.json', '{"name":"@demo/core"}');
    write('packages/core/src/a.ts', 'export const a = 1;\n');
    write('packages/core/src/old.ts', 'export const old = 1;\n');
    write('docs/guide.md', '# guide\n');
    write('.gitignore', 'ignored.txt\n');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'checkout', '-q', '-b', 'work');
    write('packages/core/src/a.ts', 'export const a = 2;\n');
    git(repo, 'mv', 'packages/core/src/old.ts', 'packages/core/src/new.ts');
    git(repo, 'commit', '-q', '-am', 'change');
    write('docs/guide.md', '# guide, edited\n');
    write('packages/core/src/untracked.ts', 'x');
    write('ignored.txt', 'x');
    write('staged.md', 'x');
    git(repo, 'add', 'staged.md');
  });
  afterAll(() => removeScratch(repo));

  it('lists the branch changes since the base, plus the working tree (staged, unstaged, untracked)', () => {
    expect(changedPaths(repo, git(repo, 'rev-parse', 'main').trim())).toEqual([
      'docs/guide.md',
      'packages/core/src/a.ts',
      'packages/core/src/new.ts',
      'packages/core/src/old.ts',
      'packages/core/src/untracked.ts',
      'staged.md',
    ]);
    expect(changedPaths(repo)).toEqual([
      'docs/guide.md',
      'packages/core/src/untracked.ts',
      'staged.md',
    ]);
  });

  it("maps paths to locators with the bindings' locatorsForPath", () => {
    const paths = [
      'docs/guide.md',
      'packages/core/src/a.ts',
      'packages/core/package.json',
    ];
    expect(
      locatorsForPaths(
        [filesBinding({ root: repo }), tsBinding({ root: repo })],
        paths,
      ),
    ).toEqual([
      'file:docs/guide.md',
      'file:packages/core/package.json',
      'file:packages/core/src/a.ts',
      'ts:@demo/core',
      'ts:packages/core',
      'ts:packages/core/src/a.ts',
      'ts:root',
    ]);
    const noMapping = {
      kind: 'binding' as const,
      id: 'x',
      version: '1',
      schemes: ['x'],
      matches: () => false,
    };
    const throwing = {
      ...noMapping,
      locatorsForPath: () => {
        throw new Error('no');
      },
    };
    const junk = {
      ...noMapping,
      locatorsForPath: () => ['not a locator', 'x:ok'],
    };
    expect(locatorsForPaths([noMapping, throwing, junk], ['a'])).toEqual([
      'x:ok',
    ]);
    expect(
      tsBinding({ root: repo }).locatorsForPath?.('../outside.ts'),
    ).toEqual([]);
    expect(filesBinding({ root: repo }).locatorsForPath?.('/abs')).toEqual([]);
  });
});

describe('sponsorStatement', () => {
  const proposal = (by: string) =>
    statement({
      id: 'P-9',
      by,
      stance: 'proposes',
      proposal: { content: content('Nine.'), reason: 'useful' },
    });

  it("adds a human's approval of the digest, without changing its input", async () => {
    const p = proposal('bot');
    const before = structuredClone(p);
    expect(sponsorStatement(await view(), p, 'alice')).toEqual({
      ...p,
      approvedBy: [{ principal: 'alice', digest: statementDigest(p) }],
    });
    expect(p).toEqual(before);
    expect(
      sponsorStatement(await view(), proposal('ci'), 'bob').approvedBy,
    ).toHaveLength(1);
  });

  it('refuses a sponsor who is not a human on the roster', async () => {
    const v = await view();
    expect(() => sponsorStatement(v, proposal('bot'), 'ci')).toThrow(
      /ci is a service, not a human/,
    );
    expect(() => sponsorStatement(v, proposal('bot'), 'carol')).toThrow(
      /carol is not on the roster/,
    );
  });

  it('refuses where a sponsor means nothing', async () => {
    const v = await view();
    expect(() => sponsorStatement(v, proposal('bob'), 'alice')).toThrow(
      /by a human, bob/,
    );
    expect(() => sponsorStatement(v, proposal('unknown'), 'alice')).toThrow(
      /unknown is not on the roster/,
    );
    expect(() =>
      sponsorStatement(
        v,
        statement({ id: 'N-9', by: 'bot', stance: 'notes', content: 'n' }),
        'alice',
      ),
    ).toThrow(/only a proposal/);
    expect(() =>
      sponsorStatement(v, sponsorStatement(v, proposal('bot'), 'alice'), 'bob'),
    ).toThrow(/already has approvedBy/);
  });
});

describe('draftRejection', () => {
  const at = '2026-12-01T09:00:00Z';

  it('declines every proposal named, with one reason and a default title', async () => {
    expect(
      draftRejection(await view(), {
        id: 'd3',
        at,
        statements: ['P-1', 'P-2'],
        reason: 'not now',
      }),
    ).toEqual({
      type: 'decision',
      id: 'd3',
      at,
      title: 'Reject P-1, P-2',
      answers: [
        { statement: 'P-1', outcome: 'declined', reason: 'not now' },
        { statement: 'P-2', outcome: 'declined', reason: 'not now' },
      ],
    });
  });

  it.each([
    [['P-1', 'P-404'], /P-404 is not a statement/],
    [['P-3'], /P-3 is not open/],
    [['O-1'], /O-1 is not a proposal/],
    [['P-1', 'P-1'], /P-1 is answered twice/],
    [[], /at least one proposal/],
  ])('refuses %j', async (statements, message) => {
    const v = await view();
    expect(() =>
      draftRejection(v, { id: 'd3', statements, reason: 'no' }),
    ).toThrow(message);
  });

  it('needs a reason', async () => {
    const v = await view();
    expect(() =>
      draftRejection(v, { id: 'd3', statements: ['P-1'], reason: ' ' }),
    ).toThrow(/needs a reason/);
  });
});
