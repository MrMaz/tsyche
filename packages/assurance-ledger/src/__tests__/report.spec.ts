import type { CoversRun } from '../covers-run';
import { readLedger } from '../reader';
import { buildReport, extLabels, renderReportMarkdown } from '../report';

import { MODULES, decision, evidenceLedger } from './helpers';

const view = () => readLedger(evidenceLedger(), { modules: MODULES });
const run: CoversRun = {
  runId: 'r1',
  time: '2026-01-01T00:00:00.000Z',
  cases: [
    {
      file: 'b.spec.ts',
      name: 'one again',
      covers: ['C-1'],
      outcome: 'failed',
    },
    {
      file: 'a.spec.ts',
      name: 'one',
      covers: ['C-1', 'P-1'],
      outcome: 'passed',
    },
    { file: 'a.spec.ts', name: 'skipped', covers: ['C-2'], outcome: 'skipped' },
    {
      file: 'a.e2e-spec.ts',
      name: 'two',
      project: 'e2e',
      covers: ['C-2'],
      outcome: 'passed',
    },
  ],
};

describe('buildReport', () => {
  it('lists every claim sorted by id, with status, decision, enforced flag and content', async () => {
    const r = await buildReport(await view());
    expect(
      r.claims.map((c) => [
        c.id,
        c.status,
        c.decision,
        c.decisionAt,
        c.enforced,
      ]),
    ).toEqual([
      ['C-1', 'settled', 'g', '2026-11-02T09:00:00-05:00', true],
      ['C-2', 'settled', 'g', '2026-11-02T09:00:00-05:00', true],
      ['C-3', 'settled', 'g', '2026-11-02T09:00:00-05:00', false],
      ['C-4', 'withdrawn', 'd2', '2026-11-10T16:00:00Z', undefined],
      ['C-5', 'settled', 'g', '2026-11-02T09:00:00-05:00', true],
      ['C-6', 'settled', 'd2', '2026-11-10T16:00:00Z', true],
    ]);
    expect(r.claims[0]).toMatchObject({
      text: 'One holds.',
      consequence: 2,
      subjects: ['ts:pkg#A'],
    });
    expect(r.claims[0].covers).toBeUndefined();
    expect(r.claims[4]).toMatchObject({ mirror: 'src:doc/C-5' });
    expect(r.claims[4].mirrorStatus).toBeUndefined();
  });

  it('groups claims by a dot path into the content, claims without a value last', async () => {
    const r = await buildReport(await view(), { groupBy: 'ext.acme.kind' });
    expect(r.claims.map((c) => [c.group, c.id])).toEqual([
      ['FEAT', 'C-3'],
      ['FEAT', 'C-6'],
      ['INV', 'C-1'],
      ['INV', 'C-4'],
      ['SEC', 'C-2'],
      [undefined, 'C-5'],
    ]);
  });

  it("with a run, lists each claim's and open proposal's covers with outcomes, skipping skipped cases", async () => {
    const r = await buildReport(await view(), { run });
    expect(r.claims[0].covers).toEqual([
      { file: 'a.spec.ts', name: 'one', outcome: 'passed' },
      { file: 'b.spec.ts', name: 'one again', outcome: 'failed' },
    ]);
    expect(r.claims[1].covers).toEqual([
      { file: 'a.e2e-spec.ts', name: 'two', project: 'e2e', outcome: 'passed' },
    ]);
    expect(r.claims[2].covers).toEqual([]);
    expect(r.open.find((p) => p.id === 'P-1')?.covers).toEqual([
      { file: 'a.spec.ts', name: 'one', outcome: 'passed' },
    ]);
  });

  it('reads mirrors with an outside state', async () => {
    const r = await buildReport(await view(), {
      modules: MODULES,
      outsideState: JSON.stringify({ 'src:doc/C-5': 'Five is   mirrored.' }),
    });
    expect(r.claims.find((c) => c.id === 'C-5')?.mirrorStatus).toBe('matches');
    const drifted = await buildReport(await view(), {
      modules: MODULES,
      outsideState: JSON.stringify({ 'src:doc/C-5': 'Six.' }),
    });
    expect(drifted.claims.find((c) => c.id === 'C-5')?.mirrorStatus).toBe(
      'drifted',
    );
  });

  it('lists open proposals with labels, declined proposals with the decision and reason, and notes and objections', async () => {
    const r = await buildReport(await view());
    expect(r.open).toEqual([
      {
        id: 'P-1',
        at: '2026-11-03T10:00:00Z',
        by: 'bot',
        tier: 'autonomous',
        text: 'Observed one.',
        reason: 'seen in the code',
        labels: ['acme.status=observed'],
      },
      {
        id: 'P-2',
        at: '2026-11-04T10:00:00Z',
        by: 'bot',
        tier: 'autonomous',
        text: 'Candidate two.',
        reason: 'would help',
        labels: [],
      },
    ]);
    expect(r.declined).toEqual([
      {
        id: 'P-3',
        at: '2026-11-05T10:00:00Z',
        by: 'bot',
        tier: 'autonomous',
        text: 'Declined three.',
        decision: 'd2',
        decisionAt: '2026-11-10T16:00:00Z',
        reason: 'out of scope',
      },
    ]);
    expect(r.notes).toEqual([
      {
        id: 'N-1',
        at: '2026-11-07T10:00:00Z',
        stance: 'notes',
        by: 'bot',
        tier: 'autonomous',
        about: 'C-1',
        content: 'The doc for C-1 is stale.',
        fingerprint: 'C-1|stale-doc',
        labels: [],
        status: 'open',
      },
      {
        id: 'O-1',
        at: '2026-11-08T14:30:00-05:00',
        stance: 'opposes',
        by: 'bob',
        tier: 'human',
        about: 'C-2',
        content: 'Two is not secure.',
        labels: [],
        status: 'open',
      },
    ]);
  });

  it('gives an answered note the answering decision and its at, in JSON and markdown', async () => {
    const l = evidenceLedger();
    l.records.push(
      decision({
        id: 'd3',
        at: '2026-11-12T08:15:00-05:00',
        title: 'Answer O-1',
        answers: [
          { statement: 'O-1', outcome: 'declined', reason: 'it is secure' },
        ],
      }),
    );
    const r = await buildReport(await readLedger(l, { modules: MODULES }));
    expect(r.notes.find((n) => n.id === 'O-1')).toMatchObject({
      at: '2026-11-08T14:30:00-05:00',
      status: 'declined',
      decision: 'd3',
      decisionAt: '2026-11-12T08:15:00-05:00',
    });
    expect(r.notes.find((n) => n.id === 'N-1')).not.toHaveProperty(
      'decisionAt',
    );
    expect(renderReportMarkdown(r)).toContain(
      '### O-1\n\n- opposes · by: bob (human) · at: 2026-11-08T14:30:00-05:00 · about: C-2\n- status: declined in d3 (2026-11-12T08:15:00-05:00): it is secure',
    );
  });

  it('extLabels flattens ext', () => {
    expect(extLabels({ b: { x: [1, 'a'] }, a: { y: { z: true } } })).toEqual([
      'a.y.z=true',
      'b.x=1,a',
    ]);
    expect(extLabels(undefined)).toEqual([]);
  });
});

describe('renderReportMarkdown', () => {
  it('renders a deterministic document: the same for any run order, with no run id or time', async () => {
    const a = renderReportMarkdown(
      await buildReport(await view(), { run, groupBy: 'ext.acme.kind' }),
      { run: true },
    );
    const b = renderReportMarkdown(
      await buildReport(await view(), {
        run: {
          ...run,
          runId: 'other',
          time: '2027-01-01T00:00:00Z',
          cases: [...run.cases].reverse(),
        },
        groupBy: 'ext.acme.kind',
      }),
      { run: true },
    );
    expect(b).toBe(a);
    expect(a).not.toContain('r1');
    expect(a).not.toContain('2026-01-01');
    // the records' own times are ledger data, written as recorded
    expect(a).toContain('2026-11-08T14:30:00-05:00');
  });

  it('shows each section', async () => {
    const md = renderReportMarkdown(
      await buildReport(await view(), { run, groupBy: 'ext.acme.kind' }),
      { run: true },
    );
    expect(md).toMatch(
      /^# demo assurance report\n\nGenerated by `assurance-ledger report` from the ledger and a covers run\. Do not edit\./,
    );
    expect(md).toContain(
      '- claims: 5 settled, 1 withdrawn · open proposals: 2 · declined proposals: 1 · notes and objections: 2',
    );
    expect(md).toContain(
      [
        '### ext.acme.kind: INV',
        '',
        '#### C-1',
        '',
        '- status: settled · enforced: true · decision: g (2026-11-02T09:00:00-05:00) · consequence: 2',
        '- subjects: `ts:pkg#A`',
        '- covers:',
        '  - a.spec.ts › one (passed)',
        '  - b.spec.ts › one again (failed)',
        '',
        '> One holds.',
        '',
        '#### C-4',
        '',
        '- status: withdrawn · decision: d2 (2026-11-10T16:00:00Z)',
      ].join('\n'),
    );
    expect(md).toContain(
      '#### C-3\n\n- status: settled · enforced: false · decision: g (2026-11-02T09:00:00-05:00) · consequence: 2\n- subjects: `ts:pkg#C`\n- covers: none',
    );
    expect(md).toContain('### ext.acme.kind: (none)\n\n#### C-5');
    expect(md).toContain(
      '## Open proposals\n\n### P-1\n\n- by: bot (autonomous) · at: 2026-11-03T10:00:00Z\n- labels: `acme.status=observed`\n- reason: seen in the code\n- covers:\n  - a.spec.ts › one (passed)\n\n> Observed one.',
    );
    expect(md).toContain(
      '## Declined proposals\n\n### P-3\n\n- by: bot (autonomous) · at: 2026-11-05T10:00:00Z\n- declined in d2 (2026-11-10T16:00:00Z): out of scope\n\n> Declined three.',
    );
    expect(md).toContain(
      '### N-1\n\n- notes · by: bot (autonomous) · at: 2026-11-07T10:00:00Z · about: C-1\n- status: open\n- fingerprint: `C-1|stale-doc`\n\n> The doc for C-1 is stale.',
    );
    expect(md.endsWith('> Two is not secure.\n')).toBe(true);
  });

  it('without a run, shows no covers; without groups, claims are level 3', async () => {
    const md = renderReportMarkdown(await buildReport(await view()));
    expect(md).not.toContain('covers');
    expect(md).toContain('## Claims\n\n### C-1\n');
    expect(md).toContain('from the ledger. Do not edit.');
  });
});
