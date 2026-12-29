import { MissingModulesError, brief } from '../brief';
import { check } from '../checker';
import type { BindingModule } from '../modules';
import { validateBrief, validateCheckerResult } from '../schema';
import type { Brief } from '../types';

import {
  MODULES,
  approve,
  content,
  decision,
  exampleLedger,
  exampleModules,
  genesis,
  ledger,
  statement,
  testBinding,
} from './helpers';

const withMirror = (
  id: string,
  claim: string,
  text: string,
  mirror: string,
  subjects = ['src:app'],
) =>
  decision({
    id,
    settles: [{ claim, content: content(text, subjects, { mirror }) }],
  });

describe('mirrors (core §5)', () => {
  const l = ledger(
    genesis(),
    withMirror('d1', 'm1', 'Same text.', 'src:mirror/one'),
    withMirror('d2', 'm2', 'Original.', 'src:mirror/two'),
    withMirror('d3', 'm3', 'Gone.', 'src:mirror/three'),
    withMirror('d4', 'm4', 'Other scheme.', 'doc:readme#x'),
    decision({
      id: 'd5',
      settles: [{ claim: 'plain', content: content('No mirror.') }],
    }),
    withMirror('d6', 'w1', 'Withdrawn.', 'src:mirror/w'),
    decision({
      id: 'd7',
      settles: [
        { claim: 'w1', withdraw: true, supersedes: 'd6', because: 'retired' },
      ],
    }),
  );
  const outside = JSON.stringify({
    'src:mirror/one': '  Same\n text. ',
    'src:mirror/two': 'Edited.',
    'src:mirror/w': 'Withdrawn.',
  });

  it('reports matches, drifted, missing and not-checked for every settled claim with a mirror', async () => {
    const r = await check(l, { modules: MODULES, outsideState: outside });
    expect(r.pass).toBe(true);
    expect(r.mirrors).toEqual([
      { claim: 'm1', status: 'matches' },
      { claim: 'm2', status: 'drifted' },
      { claim: 'm3', status: 'missing' },
      { claim: 'm4', status: 'not-checked' }, // no required binding covers doc:
    ]);
    expect(validateCheckerResult(r).valid).toBe(true);
  });

  it('is not-checked without an outside state, or when the target cannot be read', async () => {
    for (const outsideState of [undefined, 'unreadable', 'throws']) {
      const r = await check(l, {
        modules: MODULES,
        ...(outsideState ? { outsideState } : {}),
      });
      expect(r.mirrors.map((m) => m.status)).toEqual([
        'not-checked',
        'not-checked',
        'not-checked',
        'not-checked',
      ]);
    }
  });

  it('is not-checked when the covering binding has no mirror support', async () => {
    const noMirror: BindingModule = {
      kind: 'binding',
      id: 'test',
      version: '1',
      schemes: ['src', 'ts'],
      matches: () => false,
    };
    const r = await check(l, { modules: [noMirror], outsideState: outside });
    expect(r.mirrors.every((m) => m.status === 'not-checked')).toBe(true);
  });

  it('uses the bindings required at the end of the ledger', async () => {
    const dropped = ledger(
      ...l.records,
      decision({ id: 'd8', sets: { modules: { drop: ['test'] } } }),
    );
    const r = await check(dropped, { modules: MODULES, outsideState: outside });
    expect(r.mirrors.every((m) => m.status === 'not-checked')).toBe(true);
  });

  it('reads mirrors with the first covering binding that can read them; matching stays first-in-order (review, low)', async () => {
    const matchOnly: BindingModule = {
      kind: 'binding',
      id: 'first',
      version: '1',
      schemes: ['src'],
      matches: () => false,
    };
    const g = genesis({
      sets: {
        roster: { add: [{ id: 'alice', kind: 'human' }] },
        modules: { require: ['first@1', 'test@1'] },
      },
    });
    const l2 = ledger(
      g,
      withMirror('d1', 'm1', 'Same text.', 'src:mirror/one'),
    );
    const r = await check(l2, {
      modules: [matchOnly, testBinding()],
      outsideState: outside,
    });
    expect(r.mirrors).toEqual([{ claim: 'm1', status: 'matches' }]);
    // matching uses the first binding covering both schemes, which matches nothing here
    const b = await brief(l2, ['src:app/x'], {
      modules: [matchOnly, testBinding()],
    });
    expect(b.claims).toEqual([]);
  });

  it('never fails the check for mirror status', async () => {
    const r = await check(l, {
      modules: MODULES,
      outsideState: JSON.stringify({}),
    });
    expect(r.pass).toBe(true);
    expect(r.mirrors.slice(0, 3).map((m) => m.status)).toEqual([
      'missing',
      'missing',
      'missing',
    ]);
  });
});

describe('the brief (core §5)', () => {
  const expectValid = (b: Brief) => expect(validateBrief(b).errors).toEqual([]);

  it('lists the example claims, the declined opt-outs and their reasons', async () => {
    const b = await brief(
      exampleLedger(),
      ['ts:@tsyche/membrane#Pipeline.run'],
      { modules: exampleModules() },
    );
    expectValid(b);
    expect(b.claims.map((c) => [c.claim, c.decision])).toEqual([
      ['c1', 'd1'],
      ['c3', 'd4'],
    ]);
    expect(b.claims[0].content?.text).toMatch(/frozen/);
    expect(
      b.declined.map((d) => [d.statement, d.decision, d.claim, d.by, d.tier]),
    ).toEqual([
      ['s2', 'd2', 'c1', 'coder', 'autonomous'],
      ['s3', 'd3', 'c1', 'coder', 'autonomous'],
    ]);
    expect(b.declined[0].reason).toMatch(/core guarantee/);
    expect(b.declined[0].proposal?.content?.text).toMatch(/opts out/);
    expect(b.open).toEqual([]);
  });

  it('gives each decision and statement listed its at, as recorded', async () => {
    const b = await brief(
      exampleLedger(),
      ['ts:@tsyche/membrane#Pipeline.run'],
      { modules: exampleModules() },
    );
    expect(b.claims.map((c) => [c.decision, c.decisionAt])).toEqual([
      ['d1', '2026-11-18T10:00:00-05:00'],
      ['d4', '2026-12-03T11:20:00-05:00'],
    ]);
    expect(
      b.declined.map((d) => [d.statement, d.at, d.decision, d.decisionAt]),
    ).toEqual([
      ['s2', '2026-11-20T09:15:00Z', 'd2', '2026-11-21T15:30:00-05:00'],
      ['s3', '2026-11-27T11:40:00Z', 'd3', '2026-11-28T14:05:00-05:00'],
    ]);
    const l = ledger(
      genesis({ at: '2026-03-01T08:00:00+01:00' }),
      decision({
        id: 'd1',
        at: '2026-03-02T08:00:00Z',
        settles: [{ claim: 'c1', content: content('One.', ['ts:pkg#A']) }],
      }),
      statement({
        id: 'o1',
        at: '2026-03-03T12:00:00-07:00',
        by: 'bob',
        about: 'c1',
        stance: 'opposes',
        content: 'no',
      }),
      statement({
        id: 'p1',
        at: '2026-03-04T00:00:00Z',
        by: 'bot',
        stance: 'proposes',
        proposal: { content: content('New.', ['ts:pkg#A']), reason: 'r' },
      }),
    );
    const withOpen = await brief(l, ['ts:pkg#A'], { modules: MODULES });
    expectValid(withOpen);
    expect(withOpen.claims[0].decisionAt).toBe('2026-03-02T08:00:00Z');
    expect(withOpen.claims[0].open?.map((o) => [o.statement, o.at])).toEqual([
      ['o1', '2026-03-03T12:00:00-07:00'],
    ]);
    expect(withOpen.open?.map((o) => [o.statement, o.at])).toEqual([
      ['p1', '2026-03-04T00:00:00Z'],
    ]);
    // a brief item without its time doesn't validate
    const { decisionAt, ...bare } = withOpen.claims[0];
    void decisionAt; // dropped on purpose
    expect(validateBrief({ ...withOpen, claims: [bare] }).valid).toBe(false);
  });

  it('matches through the binding: a type locator matches its members', async () => {
    const b = await brief(exampleLedger(), ['ts:@tsyche/membrane#Pipeline'], {
      modules: exampleModules(),
    });
    expect(b.claims.map((c) => c.claim)).toEqual(['c1', 'c3']);
    const file = await brief(exampleLedger(), ['file:package.json'], {
      modules: exampleModules(),
    });
    expect(file.claims.map((c) => c.claim)).toEqual(['c2']);
  });

  it('refuses to build a brief when required modules are missing (review 2)', async () => {
    await expect(
      brief(exampleLedger(), ['ts:@tsyche/membrane#Pipeline.run']),
    ).rejects.toThrow(MissingModulesError);
    await expect(
      brief(exampleLedger(), ['x:y'], { modules: [exampleModules()[0]] }),
    ).rejects.toThrow(/files@0.1/);
  });

  it('with allowMissingModules, matches only equal locators and reads statements as unattributed', async () => {
    const none = await brief(
      exampleLedger(),
      ['ts:@tsyche/membrane#Pipeline'],
      { allowMissingModules: true },
    );
    expect(none.claims).toEqual([]);
    const equal = await brief(
      exampleLedger(),
      ['ts:@tsyche/membrane#Pipeline.run'],
      { allowMissingModules: true },
    );
    expect(equal.declined.map((d) => d.tier)).toEqual([
      'unattributed',
      'unattributed',
    ]);
    expect(equal.claims.map((c) => c.claim)).toEqual(['c1', 'c3']);
  });

  const l = ledger(
    genesis(),
    decision({
      id: 'd1',
      settles: [
        {
          claim: 'c1',
          content: content('One.', ['src:app/one'], {
            mirror: 'src:mirror/one',
          }),
        },
        { claim: 'c2', content: content('Two.', ['src:app/two']) },
      ],
    }),
    decision({
      id: 'd2',
      settles: [
        { claim: 'c2', withdraw: true, supersedes: 'd1', because: 'retired' },
      ],
    }),
    statement({
      id: 'o1',
      by: 'bot',
      about: 'c1',
      stance: 'opposes',
      content: 'It fails on Tuesdays.',
    }),
    approve(
      statement({
        id: 'p1',
        by: 'bot',
        about: 'c1',
        stance: 'proposes',
        proposal: {
          content: content('One, relaxed.', ['src:app/one', 'src:lib/y']),
          reason: 'speed',
        },
      }),
      'alice',
    ),
    statement({
      id: 'p2',
      by: 'unknown',
      via: 'ci',
      stance: 'proposes',
      proposal: {
        content: content('New claim.', ['src:lib/x']),
        reason: 'imported',
      },
    }),
    statement({
      id: 'p3',
      by: 'bot',
      stance: 'proposes',
      proposal: {
        content: content('Elsewhere.', ['src:other']),
        reason: 'n/a',
      },
    }),
    statement({
      id: 'p4',
      by: 'bot',
      about: 'c1',
      stance: 'proposes',
      proposal: { withdraw: true, reason: 'first try' },
    }),
    statement({
      id: 'p5',
      by: 'bot',
      about: 'c1',
      stance: 'proposes',
      proposal: { withdraw: true, reason: 'second try' },
      replaces: 'p4',
    }),
    statement({
      id: 'n1',
      by: 'alice',
      about: 'c1',
      stance: 'notes',
      content: 'FYI',
    }),
    statement({
      id: 'p6',
      by: 'bob',
      about: 'c2',
      stance: 'proposes',
      proposal: {
        content: content('Two again.', ['src:app/two']),
        reason: 'needed',
      },
    }),
    decision({
      id: 'd3',
      answers: [
        { statement: 'p6', outcome: 'declined', reason: 'still retired' },
      ],
    }),
  );

  it('lists withdrawn claims by their last subjects, and open items under their claim or on their own', async () => {
    const b = await brief(l, ['src:app', 'src:lib/x'], { modules: MODULES });
    expectValid(b);
    expect(
      b.claims.map((c) => ({
        claim: c.claim,
        decision: c.decision,
        withdrawn: c.withdrawn,
        mirrorStatus: c.mirrorStatus,
      })),
    ).toEqual([
      {
        claim: 'c1',
        decision: 'd1',
        withdrawn: undefined,
        mirrorStatus: 'not-checked',
      },
      { claim: 'c2', decision: 'd2', withdrawn: true, mirrorStatus: undefined },
    ]);
    expect(b.claims[1].content).toBeUndefined();
    expect(
      b.claims[0].open?.map((o) => [o.statement, o.stance, o.by, o.tier]),
    ).toEqual([
      ['o1', 'opposes', 'bot', 'autonomous'],
      ['p1', 'proposes', 'bot', 'assisted'],
      ['p5', 'proposes', 'bot', 'autonomous'],
    ]);
    expect(b.open?.map((o) => [o.statement, o.by, o.tier])).toEqual([
      ['p2', 'unknown', 'unattributed'],
    ]);
    expect(
      b.declined.map((d) => [d.statement, d.decision, d.claim, d.reason]),
    ).toEqual([['p6', 'd3', 'c2', 'still retired']]);
  });

  it('lists a proposal whose claim is not listed but whose proposed subjects match on its own', async () => {
    const b = await brief(l, ['src:lib'], { modules: MODULES });
    expectValid(b);
    expect(b.claims).toEqual([]);
    expect(b.open?.map((o) => o.statement)).toEqual(['p1', 'p2']);
  });

  it('gives mirror status from the outside state when given one', async () => {
    const b = await brief(l, ['src:app/one'], {
      modules: MODULES,
      outsideState: JSON.stringify({ 'src:mirror/one': 'One.' }),
    });
    expect(b.claims[0].mirrorStatus).toBe('matches');
    const drifted = await brief(l, ['src:app/one'], {
      modules: [testBinding()],
      outsideState: JSON.stringify({ 'src:mirror/one': 'Uno.' }),
    });
    expect(drifted.claims[0].mirrorStatus).toBe('drifted');
  });

  it('is empty for locators nothing matches', async () => {
    const b = await brief(l, ['src:nowhere'], { modules: MODULES });
    expectValid(b);
    expect(b).toEqual({
      locators: ['src:nowhere'],
      claims: [],
      declined: [],
      open: [],
    });
  });

  it('survives a binding whose matches throws', async () => {
    const bad: BindingModule = {
      ...testBinding(),
      matches: () => {
        throw new Error('boom');
      },
    };
    const b = await brief(l, ['src:app'], { modules: [bad] });
    expect(b.claims).toEqual([]);
  });
});
