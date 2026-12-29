import type { CoversCase, CoversRun } from '../covers-run';
import {
  type EvidenceProfile,
  checkEvidence,
  invalidCoverReason,
  profileProblems,
  renderEvidence,
} from '../evidence';
import { readLedger } from '../reader';
import { buildReport } from '../report';
import { validateEvidenceResult } from '../schemas-extra';

import {
  MODULES,
  content,
  evidenceLedger,
  genesis,
  ledger,
  statement,
} from './helpers';

const view = () => readLedger(evidenceLedger(), { modules: MODULES });
const c = (
  file: string,
  name: string,
  covers: string[],
  outcome: CoversCase['outcome'] = 'passed',
): CoversCase => ({ file, name, covers, outcome });
const run = (...cases: CoversCase[]): CoversRun => ({
  runId: 'r1',
  time: '2026-01-01T00:00:00.000Z',
  cases,
});

/**
 * Every enforced claim covered by a passing case.
 */
const allCovered = () => [
  c('a.spec.ts', 'one', ['C-1']),
  c('a.e2e-spec.ts', 'two', ['C-2']),
  c('a.spec.ts', 'five', ['C-5']),
  c('a.spec.ts', 'six', ['C-6']),
];

describe('checkEvidence: the default rule', () => {
  it('passes when every settled, enforced claim has a passing cover; lists the rest as untested', async () => {
    expect((await view()).failures).toEqual([]);
    const r = await checkEvidence(await view(), run(...allCovered()));
    expect(validateEvidenceResult(r).errors).toEqual([]);
    expect(r.pass).toBe(true);
    expect(r.findings).toEqual([]);
    expect(r.subjects.map((s) => [s.kind, s.id, s.required, s.status])).toEqual(
      [
        ['claim', 'C-1', true, 'covered'],
        ['claim', 'C-2', true, 'covered'],
        ['claim', 'C-3', false, 'untested'],
        ['claim', 'C-5', true, 'covered'],
        ['claim', 'C-6', true, 'covered'],
        ['proposal', 'P-1', false, 'untested'],
        ['proposal', 'P-2', false, 'untested'],
      ],
    );
    expect(r.subjects[0]).toMatchObject({
      decision: 'g',
      passing: [{ file: 'a.spec.ts', name: 'one' }],
      failing: [],
    });
    expect(r.inputs).toMatchObject({ runId: 'r1', cases: 4, profiles: [] });
    expect(r.inputs.head).toMatch(/^sha256:/);
  });

  it('reports an enforced claim without a passing cover as uncovered', async () => {
    const r = await checkEvidence(
      await view(),
      run(...allCovered().filter((x) => x.name !== 'two')),
    );
    expect(r.pass).toBe(false);
    expect(r.findings).toEqual([
      {
        kind: 'uncovered',
        subject: 'C-2',
        reason: 'claim C-2 requires a passing cover and has none',
      },
    ]);
  });

  it('reports a failing cover of an enforced claim, even next to a passing one', async () => {
    const r = await checkEvidence(
      await view(),
      run(...allCovered(), c('b.spec.ts', 'one breaks', ['C-1'], 'failed')),
    );
    expect(r.subjects[0]).toMatchObject({ id: 'C-1', status: 'failing' });
    expect(r.findings).toEqual([
      {
        kind: 'failing',
        subject: 'C-1',
        case: { file: 'b.spec.ts', name: 'one breaks' },
        reason: 'claim C-1: covering case failed: b.spec.ts › one breaks',
      },
    ]);
  });

  it('ignores skipped cases', async () => {
    const r = await checkEvidence(
      await view(),
      run(
        ...allCovered().filter((x) => x.name !== 'one'),
        c('a.spec.ts', 'one', ['C-1'], 'skipped'),
      ),
    );
    expect(r.findings.map((f) => [f.kind, f.subject])).toEqual([
      ['uncovered', 'C-1'],
    ]);
  });

  it('a failing cover of a claim that needs none shows in its status, without a finding', async () => {
    const r = await checkEvidence(
      await view(),
      run(...allCovered(), c('a.spec.ts', 'three', ['C-3'], 'failed')),
    );
    expect(r.subjects.find((s) => s.id === 'C-3')).toMatchObject({
      required: false,
      status: 'failing',
    });
    expect(r.pass).toBe(true);
  });

  it('allows a cover naming an open proposal', async () => {
    const r = await checkEvidence(
      await view(),
      run(...allCovered(), c('a.spec.ts', 'p2', ['P-2'])),
    );
    expect(r.pass).toBe(true);
    expect(r.subjects.find((s) => s.id === 'P-2')).toMatchObject({
      status: 'covered',
    });
  });

  it('reports invalid covers once per id: withdrawn, unknown, a decision, answered proposals, a note', async () => {
    const r = await checkEvidence(
      await view(),
      run(
        ...allCovered(),
        c('x.spec.ts', 'a', ['C-4', 'NOPE']),
        c('x.spec.ts', 'b', ['C-4']),
        c('x.spec.ts', 'c', ['d2', 'P-3', 'P-4', 'N-1'], 'failed'),
      ),
    );
    expect(
      r.findings
        .filter((f) => f.kind === 'invalid-cover')
        .map((f) => [f.subject, f.reason]),
    ).toEqual([
      ['C-4', 'covers C-4, but C-4 was withdrawn in d2 (2 cases)'],
      ['N-1', 'covers N-1, but N-1 is a note, not a proposal'],
      [
        'NOPE',
        'covers NOPE, but NOPE is not in the ledger: not a settled claim or an open proposal',
      ],
      ['P-3', 'covers P-3, but proposal P-3 was declined in d2'],
      [
        'P-4',
        'covers P-4, but proposal P-4 was accepted in d2 as claim C-6; cover C-6',
      ],
      [
        'd2',
        'covers d2, but d2 is a decision, not a claim or an open proposal',
      ],
    ]);
    expect(r.findings.find((f) => f.subject === 'C-4')?.case).toEqual({
      file: 'x.spec.ts',
      name: 'a',
    });
    expect(validateEvidenceResult(r).errors).toEqual([]);
  });

  it('is deterministic: the order of the run does not matter', async () => {
    const cases = [
      ...allCovered(),
      c('z.spec.ts', 'z', ['NOPE']),
      c('b.spec.ts', 'f', ['C-1'], 'failed'),
    ];
    const a = await checkEvidence(await view(), run(...cases));
    const b = await checkEvidence(await view(), run(...[...cases].reverse()));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('invalidCoverReason names a replaced proposal', async () => {
    const v = await view();
    const s = v.statements.get('P-2');
    if (s) s.replacedBy = 'P-9';
    expect(invalidCoverReason(v, 'P-2')).toBe(
      'proposal P-2 was replaced by P-9; cover P-9',
    );
    expect(invalidCoverReason(v, 'C-1')).toBeUndefined();
    expect(invalidCoverReason(v, 'P-1')).toBeUndefined();
  });
});

/**
 * The README's example: observed proposals need covers; a SEC claim's cover must come from an e2e spec.
 */
const acme: EvidenceProfile = {
  id: 'acme',
  version: '0.1',
  requiresCover: (s) =>
    s.kind === 'proposal' &&
    (s.ext?.acme as { status?: string } | undefined)?.status === 'observed'
      ? true
      : undefined,
  check(view, r) {
    const out = [];
    for (const k of r.cases) {
      if (k.outcome !== 'passed') continue;
      for (const id of k.covers) {
        const kind = (
          view.claims.get(id)?.content?.ext?.acme as
            | { kind?: string }
            | undefined
        )?.kind;
        if (kind === 'SEC' && !k.file.endsWith('.e2e-spec.ts'))
          out.push({
            subject: id,
            case: { file: k.file, name: k.name },
            reason: `a SEC claim counts only covers from an .e2e-spec.ts file`,
          });
      }
    }
    return out;
  },
};

describe('checkEvidence: profiles', () => {
  it('a profile can require covers on labelled proposals', async () => {
    const r = await checkEvidence(await view(), run(...allCovered()), {
      profiles: [acme],
    });
    expect(r.subjects.find((s) => s.id === 'P-1')).toMatchObject({
      required: true,
      status: 'uncovered',
    });
    expect(r.subjects.find((s) => s.id === 'P-2')).toMatchObject({
      required: false,
      status: 'untested',
    });
    expect(r.findings).toEqual([
      {
        kind: 'uncovered',
        subject: 'P-1',
        reason: 'proposal P-1 requires a passing cover and has none',
      },
    ]);
    expect(r.inputs.profiles).toEqual(['acme@0.1']);
    const ok = await checkEvidence(
      await view(),
      run(...allCovered(), c('a.spec.ts', 'p1', ['P-1'])),
      { profiles: [acme] },
    );
    expect(ok.pass).toBe(true);
  });

  it('a profile adds its own findings', async () => {
    const r = await checkEvidence(
      await view(),
      run(
        ...allCovered(),
        c('a.spec.ts', 'p1', ['P-1']),
        c('unit.spec.ts', 'two in a unit test', ['C-2']),
      ),
      { profiles: [acme] },
    );
    expect(r.pass).toBe(false);
    expect(r.findings).toEqual([
      {
        kind: 'profile',
        profile: 'acme@0.1',
        subject: 'C-2',
        case: { file: 'unit.spec.ts', name: 'two in a unit test' },
        reason: 'a SEC claim counts only covers from an .e2e-spec.ts file',
      },
    ]);
    expect(validateEvidenceResult(r).errors).toEqual([]);
    expect(renderEvidence(r)).toMatch(
      /profile acme@0\.1 \[C-2\]: a SEC claim counts only covers from an \.e2e-spec\.ts file \(unit\.spec\.ts › two in a unit test\)/,
    );
  });

  it('requiresCover can only add a requirement: false never waives an enforced claim; true from any profile adds one', async () => {
    const waive: EvidenceProfile = {
      id: 'waive',
      version: '1',
      requiresCover: (s) =>
        s.id === 'C-2' || s.id === 'P-1' ? false : undefined,
    };
    const r = await checkEvidence(
      await view(),
      run(...allCovered().filter((x) => x.name !== 'two')),
      { profiles: [waive] },
    );
    expect(r.subjects.find((s) => s.id === 'C-2')).toMatchObject({
      required: true,
      status: 'uncovered',
    });
    expect(r.findings).toContainEqual(
      expect.objectContaining({ kind: 'uncovered', subject: 'C-2' }),
    );
    expect(r.pass).toBe(false);
    const both = await checkEvidence(await view(), run(...allCovered()), {
      profiles: [waive, acme],
    });
    expect(both.subjects.find((s) => s.id === 'P-1')).toMatchObject({
      required: true,
    });
  });

  it('gives requiresCover the subject: kind, id, content, ext, and for a proposal its author', async () => {
    const seen: unknown[] = [];
    await checkEvidence(await view(), run(), {
      profiles: [
        { id: 'spy', version: '1', requiresCover: (s) => void seen.push(s) },
      ],
    });
    expect(seen).toContainEqual(
      expect.objectContaining({
        kind: 'claim',
        id: 'C-2',
        decision: 'g',
        ext: { acme: { kind: 'SEC' } },
        content: expect.objectContaining({ text: 'Two is secure.' }),
      }),
    );
    expect(seen).toContainEqual(
      expect.objectContaining({
        kind: 'proposal',
        id: 'P-1',
        by: 'bot',
        ext: { acme: { status: 'observed' } },
        content: expect.objectContaining({ text: 'Observed one.' }),
      }),
    );
  });

  it('gives check the result so far, and turns a throwing or malformed profile into a finding', async () => {
    let snapshot: unknown;
    const spy: EvidenceProfile = {
      id: 'spy',
      version: '1',
      check: (_v, _r, report) => ((snapshot = report), []),
    };
    const broken: EvidenceProfile = {
      id: 'broken',
      version: '1',
      requiresCover: () => {
        throw new Error('nope');
      },
      check: () => {
        throw new Error('bad');
      },
    };
    const odd: EvidenceProfile = {
      id: 'odd',
      version: '1',
      check: () => [
        { subject: 'not an id!', case: { file: '', name: 'x' }, reason: 'odd' },
      ],
    };
    const r = await checkEvidence(await view(), run(...allCovered()), {
      profiles: [spy, broken, odd],
    });
    expect(snapshot).toMatchObject({
      pass: false,
      subjects: expect.any(Array),
    });
    expect(r.findings.map((f) => [f.profile, f.reason.split(':')[0]])).toEqual([
      ...Array(7).fill(['broken@1', 'requiresCover threw']),
      ['broken@1', 'check threw'],
      ['odd@1', 'not an id!'],
    ]);
    expect(validateEvidenceResult(r).errors).toEqual([]);
  });

  it('profileProblems checks the shape and refuses an id given twice', () => {
    expect(profileProblems([acme])).toEqual([]);
    expect(profileProblems('x')).toEqual(['profiles must be an array']);
    expect(
      profileProblems([
        null,
        { id: 'Bad', version: 'x' },
        { id: 'a', version: '1', check: 1, requiresCover: 'no' },
        { id: 'a', version: '2' },
      ]),
    ).toEqual([
      'profiles[0] is not an object',
      'profiles[1]: id must be a name such as my-project',
      'profiles[1]: version must be a version such as 0.1',
      'profiles[2]: requiresCover must be a function',
      'profiles[2]: check must be a function',
      'profiles[3]: profile a is given twice',
    ]);
  });
});

describe('checkEvidence: problems', () => {
  const tampered = async () => {
    const l = JSON.parse(
      JSON.stringify(evidenceLedger()).replace('One holds.', 'One may not.'),
    );
    return readLedger(l, { modules: MODULES });
  };

  it('fails when the view has failures, and says which', async () => {
    const v = await tampered();
    expect(v.failures.length).toBeGreaterThan(0);
    const r = await checkEvidence(v, run(...allCovered()));
    expect(r.pass).toBe(false);
    expect(r.findings).toEqual([]);
    expect(r.problems).toEqual(
      v.failures.map((f) => ({ kind: 'ledger', ...f })),
    );
    expect(validateEvidenceResult(r).errors).toEqual([]);
    expect(renderEvidence(r)).toMatch(/^FAIL .*[\s\S]*^problems {2}ledger \d/m);
  });

  it('fails when the modules given lack one the ledger requires', async () => {
    const r = await checkEvidence(await view(), run(...allCovered()), {
      modules: [],
      resolveSubjects: false,
    });
    expect(r.pass).toBe(false);
    expect(r.problems).toEqual([
      expect.objectContaining({ kind: 'ledger', module: 'test@1' }),
    ]);
  });

  it("fails on the caller's problems, and shows them to profiles", async () => {
    const seen: unknown[] = [];
    const spy: EvidenceProfile = {
      id: 'spy',
      version: '1',
      check: (_v, _r, report) => {
        seen.push(report.pass, report.problems);
        return [];
      },
    };
    const problems = [{ kind: 'command' as const, reason: 'It failed.' }];
    const r = await checkEvidence(await view(), run(...allCovered()), {
      problems,
      profiles: [spy],
    });
    expect(r).toMatchObject({ pass: false, findings: [], problems });
    expect(seen).toEqual([false, problems]);
    expect(validateEvidenceResult(r).errors).toEqual([]);
  });
});

describe('renderEvidence', () => {
  it('summarizes the result', async () => {
    const r = await checkEvidence(
      await view(),
      run(...allCovered().slice(1), c('x.spec.ts', 'x', ['C-4'])),
    );
    const text = renderEvidence(r, 'demo');
    expect(text).toMatch(
      /^FAIL {2}evidence for demo: 5 claims \(4 require covers\), 2 open proposals \(0 require covers\)/,
    );
    expect(text).toContain(
      'covers    covered 3, failing 0, uncovered 1, untested 3',
    );
    expect(text).toContain(
      '  uncovered [C-1]: claim C-1 requires a passing cover and has none',
    );
    expect(text).toContain(
      '  invalid-cover [C-4]: covers C-4, but C-4 was withdrawn in d2 (x.spec.ts › x)',
    );
    expect(text).toContain('untested  C-3, P-1, P-2');
  });
});

describe('checkEvidence: a cover names a settled claim or an open proposal', () => {
  const FUTURE = 'C-9';
  const PROPOSAL = 'P-9';
  const base = () => [
    genesis({ settles: [{ claim: 'C-1', content: content('One.') }] }),
    statement({
      id: PROPOSAL,
      by: 'bot',
      stance: 'proposes',
      proposal: { content: content('Nine.'), reason: 'observed' },
    }),
  ];
  const coverRun = (id: string) =>
    run(c('a.spec.ts', 'one', ['C-1']), c('t.spec.ts', 'nine', [id]));

  it('a cover of an id that is neither (a claim not settled yet) is invalid; covering the proposal itself counts', async () => {
    const v = await readLedger(ledger(...base()), { modules: MODULES });
    expect(v.failures).toEqual([]);
    const r = await checkEvidence(v, coverRun(FUTURE));
    expect(r.findings.map((f) => [f.kind, f.subject])).toEqual([
      ['invalid-cover', FUTURE],
    ]);
    const ok = await checkEvidence(v, coverRun(PROPOSAL));
    expect(ok.pass).toBe(true);
    expect(ok.subjects.find((x) => x.id === PROPOSAL)).toMatchObject({
      kind: 'proposal',
      status: 'covered',
      passing: [{ file: 't.spec.ts', name: 'nine' }],
    });
    const report = await buildReport(v, { run: coverRun(PROPOSAL) });
    expect(report.open[0].covers).toEqual([
      { file: 't.spec.ts', name: 'nine', outcome: 'passed' },
    ]);
  });

  it('refuses a profile with a resolveCover: there is no such hook', () => {
    expect(
      profileProblems([
        { id: 'x', version: '1', resolveCover: () => undefined },
      ]),
    ).toEqual([
      'profiles[0]: resolveCover is not supported; a cover must name a settled claim or an open proposal',
    ]);
  });
});
