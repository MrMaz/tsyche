import { check, checkLedger } from '../checker';
import {
  changeDigest,
  decisionDigest,
  digest,
  emptyHead,
  heads,
} from '../digest';
import { idOf } from '../guards';
import { coreSchema, validateCheckerResult } from '../schema';
import type {
  CheckerResult,
  DecisionRecord,
  Ledger,
  LedgerRecord,
} from '../types';

import {
  ALICE,
  AT,
  BOB,
  BOT,
  MODULES,
  approve,
  content,
  decision,
  exampleHeads,
  exampleLedger,
  exampleModules,
  fakeProofScheme,
  genesis,
  ledger,
  sign,
  statement,
} from './helpers';

const run = (l: Ledger, opts: Parameters<typeof check>[1] = {}) =>
  check(l, { modules: MODULES, ...opts });

function expectPass(r: CheckerResult) {
  expect(r.failures).toEqual([]);
  expect(r.pass).toBe(true);
  expect(validateCheckerResult(r).errors).toEqual([]);
}

function expectFailure(
  r: CheckerResult,
  invariant: number,
  reason: RegExp,
  record?: string,
) {
  expect(r.pass).toBe(false);
  expect(validateCheckerResult(r).errors).toEqual([]);
  const hit = r.failures.find(
    (f) =>
      f.invariant === invariant &&
      reason.test(f.reason) &&
      (record === undefined || f.record === record),
  );
  if (!hit)
    throw new Error(
      `expected invariant ${invariant} failure ${reason}${record ? ` on ${record}` : ''}; got ${JSON.stringify(r.failures, null, 2)}`,
    );
}

const c1 = decision({
  id: 'd1',
  settles: [{ claim: 'c1', content: content('One.') }],
});

describe('names replaced to match OKF', () => {
  // a record as parsed from JSON, with one member the types no longer allow
  const withMember = (record: LedgerRecord, member: object): LedgerRecord =>
    Object.assign(structuredClone(record), member);

  it('refuses a claim with `source`', async () => {
    const old = { ...content('One.'), source: 'src:doc/one' };
    const d = decision({ id: 'd1', settles: [{ claim: 'c1', content: old }] });
    expectFailure(await run(ledger(genesis(), d)), 1, /source/, 'd1');
  });

  it('accepts a claim with `mirror`', async () => {
    const now = { ...content('One.'), mirror: 'src:doc/one' };
    const d = decision({ id: 'd1', settles: [{ claim: 'c1', content: now }] });
    const r = await run(ledger(genesis(), d));
    expectPass(r);
    expect(r.mirrors).toEqual([{ claim: 'c1', status: 'not-checked' }]);
  });

  it('refuses a principal of kind `service`', async () => {
    const add: object = { id: 'old-ci', kind: 'service' };
    const d = withMember(decision({ id: 'd1' }), {
      sets: { roster: { add: [add] } },
    });
    expectFailure(await run(ledger(genesis(), d)), 1, /kind/, 'd1');
  });

  it('refuses a statement with `until`', async () => {
    const s = withMember(
      statement({ id: 's1', by: 'alice', stance: 'notes', content: 'Hm.' }),
      { until: '2027-01-01' },
    );
    expectFailure(await run(ledger(genesis(), s)), 1, /until/, 's1');
  });
});

describe('the example ledger', () => {
  it('passes, with the heads from its $comment', async () => {
    const l = exampleLedger();
    const r = await check(l, { modules: exampleModules() });
    expectPass(r);
    const { empty, last } = exampleHeads();
    expect(r.inputs.baseHead).toBe(empty);
    expect(r.inputs.head).toBe(last);
    expect(r.inputs.change).toBe(changeDigest(l.records));
    expect(r.mirrors).toEqual([]);
  });

  it('passes as a change from a base of its first records', async () => {
    const l = exampleLedger();
    const base = { ...l, records: l.records.slice(0, 3) };
    const { result, change } = await checkLedger(l, {
      base,
      modules: exampleModules(),
    });
    expectPass(result);
    expect(result.inputs.baseHead).toBe(heads(l)[3]);
    expect(change.map(idOf)).toEqual(['s3', 'd3', 's4', 'd4']);
    expect(result.inputs.change).toBe(digest(l.records.slice(3)));
  });

  it('fails without the modules it requires, naming each', async () => {
    const r = await check(exampleLedger());
    expect(r.pass).toBe(false);
    expect(r.failures.map((f) => f.module).sort()).toEqual([
      'files@0.1',
      'ts@0.1',
    ]);
    expect(validateCheckerResult(r).valid).toBe(true);
  });
});

describe('heads and the base (invariant 1)', () => {
  const l = exampleLedger();
  const mods = exampleModules();

  it('accepts an expected head and takes the base from it', async () => {
    const h = heads(l);
    const { result, change } = await checkLedger(l, {
      expectedHead: h[5],
      modules: mods,
    });
    expectPass(result);
    expect(result.inputs.expectedHead).toBe(h[5]);
    expect(result.inputs.baseHead).toBe(h[5]);
    expect(change.map(idOf)).toEqual(['s4', 'd4']);
  });

  it('accepts the empty ledger head as an expected head', async () => {
    const r = await check(l, { expectedHead: heads(l)[0], modules: mods });
    expectPass(r);
  });

  it('fails when no point has the expected head', async () => {
    const r = await check(l, {
      expectedHead: `sha256:${'0'.repeat(64)}`,
      modules: mods,
    });
    expectFailure(r, 1, /expected head/);
    expect(r.inputs.baseHead).toBeUndefined();
  });

  it('detects truncation against an expected head', async () => {
    const recorded = heads(l)[l.records.length];
    const truncated = { ...l, records: l.records.slice(0, -1) };
    expectFailure(
      await check(truncated, { expectedHead: recorded, modules: mods }),
      1,
      /expected head/,
    );
  });

  it('detects truncation against a base', async () => {
    const truncated = { ...l, records: l.records.slice(0, -1) };
    expectFailure(
      await check(truncated, { base: l, modules: mods }),
      1,
      /missing; the ledger was truncated/,
      'd4',
    );
  });

  it('detects an edited base record', async () => {
    const edited = structuredClone(l);
    (edited.records[0] as DecisionRecord).title = 'Rewritten';
    expectFailure(
      await check(edited, { base: l, modules: mods }),
      1,
      /altered/,
      'd1',
    );
    // and against an expected head recorded before the edit
    expectFailure(
      await check(edited, { expectedHead: heads(l)[7], modules: mods }),
      1,
      /expected head/,
    );
  });

  it('detects a removed base record', async () => {
    const removed = { ...l, records: l.records.filter((r) => r.id !== 's3') };
    expectFailure(
      await check(removed, { base: l, modules: mods }),
      1,
      /base record 3 \(s3\) is missing/,
      's3',
    );
  });

  it('detects reordered base records', async () => {
    const r = [...l.records];
    [r[1], r[2]] = [r[2], r[1]];
    expectFailure(
      await check({ ...l, records: r }, { base: l, modules: mods }),
      1,
      /original order/,
    );
  });

  it('detects a record inserted into the base', async () => {
    const extra = statement({
      id: 'x1',
      by: 'coder',
      stance: 'notes',
      content: 'inserted',
    });
    const r = [...l.records];
    r.splice(2, 0, extra);
    expectFailure(
      await check({ ...l, records: r }, { base: l, modules: mods }),
      1,
      /original order|inserted/,
    );
  });

  it('detects a changed namespace', async () => {
    const renamed = { ...l, namespace: 'other' };
    expectFailure(
      await check(renamed, { base: l, modules: mods }),
      1,
      /namespace changed/,
    );
    expectFailure(
      await check(renamed, { expectedHead: heads(l)[3], modules: mods }),
      1,
      /expected head/,
    );
  });

  it('accepts a base given as records only', async () => {
    expectPass(await check(l, { base: l.records.slice(0, 2), modules: mods }));
  });

  it('does not check base acceptances again', async () => {
    const bad: DecisionRecord = {
      ...c1,
      acceptedBy: [{ principal: 'alice', digest: `sha256:${'a'.repeat(64)}` }],
    };
    const base = ledger(genesis(), bad);
    const after = ledger(
      genesis(),
      bad,
      statement({ id: 's1', by: 'bob', about: 'c1', stance: 'supports' }),
    );
    expectPass(await run(after, { base }));
    expectFailure(await run(after), 2, /carries sha256:a+/, 'd1');
  });

  it('rejects another assuranceLedger version', async () => {
    expectFailure(
      await run({ ...ledger(genesis()), assuranceLedger: '0.2' }),
      1,
      /assuranceLedger/,
    );
  });

  it('accepts a decision with none of settles, answers and sets; it binds nothing (spec update 1)', async () => {
    const principle = decision({
      id: 'd1',
      title: 'Prefer composition over inheritance',
      context: 'A principle that guides judgment.',
    });
    const { result, view } = await checkLedger(ledger(genesis(), principle), {
      modules: MODULES,
    });
    expectPass(result);
    expect(view.decisions.has('d1')).toBe(true);
    expect(view.claims.size).toBe(0);
    // it still needs an acceptance by a human
    expectFailure(
      await run(ledger(genesis(), decision({ id: 'd1', title: 'x' }, 'bot'))),
      2,
      /acceptor bot is an agent/,
      'd1',
    );
  });

  it('passes an empty ledger, whose head is the empty head (spec update 7)', async () => {
    const r = await run(ledger());
    expectPass(r);
    expect(r.inputs.head).toBe(emptyHead('0.1', 'demo'));
  });

  it('records the outside state among its inputs', async () => {
    const r = await run(ledger(genesis()), { outsideState: 'git:abc123' });
    expect(r.inputs.outsideState).toBe('git:abc123');
  });
});

describe('well-formed records (invariant 1)', () => {
  it('lists the records that do not validate, and only counts what comes after them', async () => {
    const settle = (id: string, claim: string) =>
      decision({ id, settles: [{ claim, content: content('One.') }] });
    const invalid = (id: string): LedgerRecord =>
      Object.assign(settle(id, 'c9'), { extra: 1 });
    const first: LedgerRecord = Object.assign(genesis(), { extra: 1 });
    const r = await run(
      ledger(first, settle('d1', 'c1'), invalid('d2'), settle('d3', 'c3')),
    );
    expect(r.pass).toBe(false);
    expect(r.failures.map((f) => f.reason)).toEqual([
      expect.stringMatching(/^record 0 does not validate/),
      expect.stringMatching(/^record 2 does not validate/),
      expect.stringMatching(
        /^\d+ more problems after record 0, which may follow from it/,
      ),
    ]);
  });

  it('still lists what was wrong before the first invalid record', async () => {
    const bad = decision({
      id: 'd1',
      settles: [
        {
          claim: 'c1',
          supersedes: 'g1',
          because: 'x',
          content: content('One.'),
        },
      ],
    });
    const last: LedgerRecord = Object.assign(decision({ id: 'd2' }), {
      extra: 1,
    });
    const alone = await run(ledger(genesis(), bad));
    expect(alone.failures.length).toBeGreaterThan(0);
    const r = await run(ledger(genesis(), bad, last));
    expect(r.failures).toEqual([
      ...alone.failures,
      expect.objectContaining({
        reason: expect.stringMatching(/^record 2 does not validate/),
      }),
    ]);
  });

  it('fails a record that does not validate against the schema', async () => {
    const bad = {
      type: 'statement',
      id: 's1',
      by: 'bob',
      stance: 'supports',
    } as LedgerRecord; // supports needs about
    expectFailure(
      await run(ledger(genesis(), bad)),
      1,
      /does not validate/,
      's1',
    );
  });

  it('fails a record that is not I-JSON', async () => {
    const r = await run(
      ledger(
        genesis(),
        statement({
          id: 's1',
          by: 'bob',
          stance: 'notes',
          content: 'bad \ud800 text',
        }),
      ),
    );
    expectFailure(r, 1, /not I-JSON.*unpaired surrogate/, 's1');
    const inf = statement({
      id: 's2',
      by: 'bob',
      stance: 'notes',
      content: 'x',
      ext: { m: { n: Infinity } },
    });
    expectFailure(await run(ledger(genesis(), inf)), 1, /not finite/, 's2');
    // integers beyond 2^53-1 aren't exact as doubles (review, low)
    const big = statement({
      id: 's3',
      by: 'bob',
      stance: 'notes',
      content: 'x',
      ext: { m: { n: 2 ** 53 } },
    });
    expectFailure(
      await run(ledger(genesis(), big)),
      1,
      /record 1 is not I-JSON: \/ext\/m\/n integer is outside/,
      's3',
    );
    expectPass(
      await run(
        ledger(
          genesis(),
          statement({
            id: 's4',
            by: 'bob',
            stance: 'notes',
            content: 'x',
            ext: { m: { n: 2 ** 53 - 1, f: 1.5 } },
          }),
        ),
      ),
    );
    // 1.5e300 is an integral value beyond 2^53 too, so it is reported the same way
    expectFailure(
      await run(
        ledger(
          genesis(),
          statement({
            id: 's5',
            by: 'bob',
            stance: 'notes',
            content: 'x',
            ext: { m: { e: 1.5e300 } },
          }),
        ),
      ),
      1,
      /integer is outside/,
      's5',
    );
  });

  it('reports loader issues as invariant 1 failures', async () => {
    const r = await run(ledger(genesis()), {
      issues: [
        {
          reason: 'not I-JSON: /id duplicate member name "id"',
          record: 'g',
          file: 'ledger/0001-a-b.alr.json',
        },
      ],
    });
    expectFailure(r, 1, /duplicate member name.*0001-a-b/, 'g');
  });

  it('fails a duplicate record id', async () => {
    const s = statement({ id: 's1', by: 'bob', stance: 'notes', content: 'a' });
    expectFailure(
      await run(ledger(genesis(), s, { ...s, content: 'b' })),
      1,
      /id s1 is already used by a statement/,
      's1',
    );
  });

  it('fails a claim id that reuses a record id, and a record id that reuses a claim id', async () => {
    const s = statement({ id: 's1', by: 'bob', stance: 'notes', content: 'a' });
    const d = decision({
      id: 'd1',
      settles: [{ claim: 's1', content: content('x') }],
    });
    expectFailure(
      await run(ledger(genesis(), s, d)),
      1,
      /settles s1, an id already used by a statement/,
      'd1',
    );
    const d2 = decision({
      id: 'c1',
      settles: [{ claim: 'c2', content: content('y') }],
    });
    expectFailure(
      await run(ledger(genesis(), c1, d2)),
      1,
      /id c1 is already used by a claim/,
      'c1',
    );
    const self = decision({
      id: 'd9',
      settles: [{ claim: 'd9', content: content('z') }],
    });
    expectFailure(
      await run(ledger(genesis(), self)),
      1,
      /settles d9, an id already used by a decision/,
      'd9',
    );
  });

  it('fails a reused principal id, even after removal', async () => {
    const remove = decision({
      id: 'd1',
      sets: { roster: { remove: ['bot'] } },
    });
    const readd = decision({ id: 'd2', sets: { roster: { add: [BOT] } } });
    expectFailure(
      await run(ledger(genesis(), remove, readd)),
      1,
      /principal bot, which has been on the roster before/,
      'd2',
    );
  });

  it('fails removing a principal not on the roster, and dropping a module not required', async () => {
    expectFailure(
      await run(
        ledger(
          genesis(),
          decision({ id: 'd1', sets: { roster: { remove: ['zed'] } } }),
        ),
      ),
      1,
      /removes principal zed/,
      'd1',
    );
    expectFailure(
      await run(
        ledger(
          genesis(),
          decision({ id: 'd1', sets: { modules: { drop: ['nope'] } } }),
        ),
      ),
      1,
      /drops module nope/,
      'd1',
    );
  });

  it('fails adding and removing the same principal, or requiring and dropping the same module, in one decision (spec update 2)', async () => {
    const carol = { id: 'carol', kind: 'human' as const };
    expectFailure(
      await run(
        ledger(
          genesis(),
          decision({
            id: 'd1',
            sets: { roster: { add: [carol], remove: ['carol'] } },
          }),
        ),
      ),
      1,
      /both adds and removes principal carol/,
      'd1',
    );
    expectFailure(
      await run(
        ledger(
          genesis(),
          decision({
            id: 'd1',
            sets: { modules: { require: ['test@2'], drop: ['test'] } },
          }),
        ),
      ),
      1,
      /both requires and drops module test/,
      'd1',
    );
    // in separate decisions it is fine
    const r = await run(
      ledger(
        genesis(),
        decision({ id: 'd1', sets: { modules: { require: ['x@1'] } } }),
        decision({ id: 'd2', sets: { modules: { drop: ['x'] } } }),
      ),
    );
    expect(r.failures.filter((f) => f.invariant)).toEqual([]);
  });

  it('allows requiring a module again, which replaces its version', async () => {
    const r = await run(
      ledger(
        genesis(),
        decision({ id: 'd1', sets: { modules: { require: ['test@2'] } } }),
      ),
    );
    expect(r.failures).toEqual([
      { module: 'test@2', reason: 'the checker lacks required module test@2' },
    ]);
  });
});

describe('record times: at (invariant 1)', () => {
  describe('the timestamp pattern alone, without the format check', () => {
    const def = (coreSchema() as { $defs: { timestamp: { pattern: string } } })
      .$defs.timestamp;
    const pattern = new RegExp(def.pattern, 'u');

    it.each([
      '2026-13-01T00:00:00Z',
      '2026-00-10T00:00:00Z',
      '2026-11-00T00:00:00Z',
      '2026-11-32T00:00:00Z',
      '2026-11-28T24:00:00Z',
      '2026-11-28T25:00:00Z',
      '2026-11-28T14:60:00Z',
      '2026-11-28T14:05:61Z',
      '2026-11-28T14:05:00+24:00',
      '2026-11-28T14:05:00-05:60',
      '2026-11-28T14:05:00',
      '2026-11-28',
    ])('rejects %s', (at) => {
      expect(pattern.test(at)).toBe(false);
    });

    it.each([
      '2026-11-28T00:00:00Z',
      '2026-12-31T23:59:59.999-23:59',
      '2016-12-31T23:59:60Z',
      '2026-11-28T14:05:00+05:30',
    ])('accepts %s', (at) => {
      expect(pattern.test(at)).toBe(true);
    });

    it('leaves a day that its month lacks to the format check', async () => {
      expect(pattern.test('2026-02-30T00:00:00Z')).toBe(true);
      expectFailure(
        await run(
          ledger(
            genesis(),
            decision({
              id: 'd1',
              at: '2026-02-30T00:00:00Z',
              settles: c1.settles,
            }),
          ),
        ),
        1,
        /\/at must match format "date-time"/,
        'd1',
      );
    });
  });

  /**
   * `rec` without `at`, re-accepted with its real digest, so the schema is the only failure.
   */
  function withoutAt(rec: DecisionRecord): DecisionRecord {
    const { at, acceptedBy, ...rest } = rec;
    void at; // dropped on purpose
    const dg = decisionDigest(rest);
    return {
      ...rest,
      acceptedBy: acceptedBy.map((a) => ({ ...a, digest: dg })),
    } as unknown as DecisionRecord;
  }

  it('fails a decision without at, the genesis decision included', async () => {
    const r = await run(ledger(genesis(), withoutAt(c1)));
    expectFailure(
      r,
      1,
      /does not validate against the schema: \/ must have required property 'at'/,
      'd1',
    );
    expect(r.failures.filter((f) => f.invariant === 2)).toEqual([]);
    expectFailure(
      await run(ledger(withoutAt(genesis()))),
      1,
      /must have required property 'at'/,
      'g',
    );
  });

  it('fails a statement without at', async () => {
    const { at, ...s } = statement({
      id: 's1',
      by: 'bob',
      stance: 'notes',
      content: 'n',
    });
    void at; // dropped on purpose
    expectFailure(
      await run(ledger(genesis(), s as LedgerRecord)),
      1,
      /must have required property 'at'/,
      's1',
    );
  });

  it.each([
    ['no offset', '2026-11-28T14:05:00'],
    ['a date only', '2026-11-28'],
    ['a space for T', '2026-11-28 14:05:00Z'],
    ['an offset without a colon', '2026-11-28T14:05:00-0500'],
    ['an impossible month', '2026-13-01T00:00:00Z'],
    ['an impossible hour', '2026-11-28T25:00:00Z'],
    ['a number', 1764356700],
    ['an empty string', ''],
  ])('fails a malformed at: %s', async (_what, at) => {
    const d = decision({ id: 'd1', at: at as string, settles: c1.settles });
    expectFailure(
      await run(ledger(genesis(), d)),
      1,
      /does not validate against the schema: \/at/,
      'd1',
    );
    const s = statement({
      id: 's1',
      at: at as string,
      by: 'bob',
      stance: 'notes',
      content: 'n',
    });
    expectFailure(
      await run(ledger(genesis(), s)),
      1,
      /does not validate against the schema: \/at/,
      's1',
    );
  });

  it.each([
    '2026-11-28T14:05:00Z',
    '2026-11-28T14:05:00-05:00',
    '2026-11-28T19:35:00+05:30',
    '2026-11-28T14:05:00.123Z',
    '2026-11-28T14:05:00+00:00',
  ])('accepts at %s', async (at) => {
    expectPass(
      await run(
        ledger(
          genesis({ at }),
          decision({ id: 'd1', at, settles: c1.settles }),
          statement({
            id: 's1',
            at,
            by: 'bob',
            about: 'c1',
            stance: 'supports',
          }),
        ),
      ),
    );
  });

  it('passes records whose at goes backwards, or lies far ahead: position is the order', async () => {
    const l = ledger(
      genesis({ at: '2026-12-01T10:00:00-05:00' }),
      decision({
        id: 'd1',
        at: '2026-11-01T10:00:00-05:00',
        settles: c1.settles,
      }),
      statement({
        id: 's1',
        at: '2020-01-01T00:00:00Z',
        by: 'bob',
        about: 'c1',
        stance: 'supports',
      }),
      statement({
        id: 's2',
        at: '2999-12-31T23:59:59+14:00',
        by: 'bob',
        about: 'c1',
        stance: 'supports',
      }),
      decision({
        id: 'd2',
        at: '2026-11-15T10:00:00Z',
        answers: [{ statement: 's1', outcome: 'declined', reason: 'old' }],
      }),
    );
    expectPass(await run(l));
    // and as a change on a base whose last record is later than every record the change adds
    expectPass(
      await run(l, { base: { ...l, records: l.records.slice(0, 1) } }),
    );
  });

  it("fails an acceptance once the decision's at changes: at is in the digest", async () => {
    expect(decisionDigest({ ...c1, at: '2026-01-01T00:00:01Z' })).not.toBe(
      decisionDigest(c1),
    );
    const moved: DecisionRecord = { ...c1, at: '2026-01-02T00:00:00Z' };
    expectFailure(
      await run(ledger(genesis(), moved)),
      2,
      /but the decision's digest is/,
      'd1',
    );
    // the same instant written with another offset is another string, so another digest
    const sameInstant: DecisionRecord = {
      ...c1,
      at: '2025-12-31T19:00:00-05:00',
    };
    expectFailure(
      await run(ledger(genesis(), sameInstant)),
      2,
      /but the decision's digest is/,
      'd1',
    );
  });

  it('detects an at changed in a base record, even with its acceptance recomputed', async () => {
    const base = ledger(genesis(), c1);
    const redated = decision({
      id: 'd1',
      at: '2025-06-01T00:00:00Z',
      settles: c1.settles,
    });
    expectFailure(
      await run(ledger(genesis(), redated), { base }),
      1,
      /altered/,
      'd1',
    );
  });
});

describe('only humans accept (invariant 2)', () => {
  it('fails a decision without an acceptance', async () => {
    const d = { ...c1, acceptedBy: [] };
    expectFailure(await run(ledger(genesis(), d)), 2, /no acceptance/, 'd1');
  });

  it('fails an acceptance by a principal that is not human', async () => {
    expectFailure(
      await run(
        ledger(genesis(), decision({ id: 'd1', settles: c1.settles }, 'bot')),
      ),
      2,
      /acceptor bot is an agent, not a human/,
      'd1',
    );
    expectFailure(
      await run(
        ledger(genesis(), decision({ id: 'd1', settles: c1.settles }, 'ci')),
      ),
      2,
      /acceptor ci is a process/,
      'd1',
    );
  });

  it('fails an acceptance by someone not on the roster at the decision', async () => {
    expectFailure(
      await run(
        ledger(
          genesis(),
          decision({ id: 'd1', settles: c1.settles }, 'mallory'),
        ),
      ),
      2,
      /acceptor mallory is not on the roster/,
      'd1',
    );
    // a human removed earlier
    const remove = decision({
      id: 'd0',
      sets: { roster: { remove: ['bob'] } },
    });
    expectFailure(
      await run(
        ledger(
          genesis(),
          remove,
          decision({ id: 'd1', settles: c1.settles }, 'bob'),
        ),
      ),
      2,
      /acceptor bob is not on the roster/,
      'd1',
    );
  });

  it("judges a decision's acceptances against the roster before its own sets", async () => {
    const carol = { id: 'carol', kind: 'human' as const };
    const d = decision(
      { id: 'd1', sets: { roster: { add: [carol] } } },
      'carol',
    );
    expectFailure(
      await run(ledger(genesis(), d)),
      2,
      /acceptor carol is not on the roster/,
      'd1',
    );
  });

  it("fails an acceptance that doesn't carry the decision's digest", async () => {
    const d: DecisionRecord = { ...c1, title: 'edited after acceptance' };
    expectFailure(
      await run(ledger(genesis(), d)),
      2,
      /but the decision's digest is/,
      'd1',
    );
  });

  it('requires the first record to be the genesis decision', async () => {
    const s = statement({
      id: 's0',
      by: 'unknown',
      stance: 'notes',
      content: 'early',
    });
    const r = await run(ledger(s, genesis()));
    expectFailure(r, 2, /first record must be the genesis decision/, 's0');
  });

  it('requires the genesis decision to add a human, and checks its acceptances against what it sets', async () => {
    const noHuman = decision(
      { id: 'g', sets: { roster: { add: [BOT] } } },
      'bot',
    );
    const r = await run(ledger(noHuman));
    expectFailure(r, 2, /genesis decision must add a human/, 'g');
    expectFailure(r, 2, /acceptor bot is an agent/, 'g');
    expectFailure(r, 2, /roster has no human/, 'g');
    const strangerAccepts = decision(
      { id: 'g', sets: { roster: { add: [ALICE] } } },
      'bob',
    );
    expectFailure(
      await run(ledger(strangerAccepts)),
      2,
      /acceptor bob is not on the roster/,
      'g',
    );
    expectPass(
      await run(
        ledger(
          decision({
            id: 'g',
            sets: {
              roster: { add: [ALICE] },
              modules: { require: ['test@1'] },
            },
          }),
        ),
      ),
    );
  });

  it('fails when a decision leaves the roster without a human', async () => {
    const d = decision({
      id: 'd1',
      sets: { roster: { remove: ['alice', 'bob'] } },
    });
    expectFailure(
      await run(ledger(genesis(), d)),
      2,
      /roster has no human after this decision/,
      'd1',
    );
  });

  describe('with a required proof scheme', () => {
    const mods = [...MODULES, fakeProofScheme()];
    const g = (() => {
      const rec = {
        type: 'decision' as const,
        id: 'g',
        at: AT,
        sets: {
          roster: { add: [ALICE, BOB, BOT] },
          modules: { require: ['test@1', 'fake-sig@1'] },
        },
      };
      const dg = decisionDigest(rec);
      return {
        ...rec,
        acceptedBy: [
          { principal: 'alice', digest: dg, proof: sign(ALICE, dg) },
        ],
      } as DecisionRecord;
    })();
    const signed = (
      d: Omit<DecisionRecord, 'acceptedBy'>,
      proof?: (dg: string) => { scheme: string; value: string },
    ): DecisionRecord => {
      const dg = decisionDigest(d);
      return {
        ...d,
        acceptedBy: [
          {
            principal: 'alice',
            digest: dg,
            ...(proof ? { proof: proof(dg) } : {}),
          },
        ],
      };
    };
    const body = {
      type: 'decision' as const,
      id: 'd1',
      at: AT,
      settles: [{ claim: 'c1', content: content('One.') }],
    };

    it('passes acceptances whose proofs verify', async () => {
      expectPass(
        await run(
          ledger(
            g,
            signed(body, (dg) => sign(ALICE, dg)),
          ),
          { modules: mods },
        ),
      );
    });

    it('fails an acceptance without a proof, with a bad proof, or by another scheme', async () => {
      expectFailure(
        await run(ledger(g, signed(body)), { modules: mods }),
        2,
        /has no proof/,
        'd1',
      );
      expectFailure(
        await run(
          ledger(
            g,
            signed(body, (dg) => sign(BOB, dg)),
          ),
          { modules: mods },
        ),
        2,
        /proof does not verify/,
        'd1',
      );
      expectFailure(
        await run(
          ledger(
            g,
            signed(body, () => ({ scheme: 'other', value: 'x' })),
          ),
          { modules: mods },
        ),
        2,
        /not a required proof scheme/,
        'd1',
      );
    });

    it('verifies the genesis acceptances against the scheme it requires', async () => {
      const unsigned = {
        ...g,
        acceptedBy: g.acceptedBy.map(({ principal, digest: dg }) => ({
          principal,
          digest: dg,
        })),
      };
      expectFailure(
        await run(ledger(unsigned), { modules: mods }),
        2,
        /has no proof/,
        'g',
      );
    });

    it('fails with a module failure when the checker lacks the proof scheme', async () => {
      const r = await run(
        ledger(
          g,
          signed(body, (dg) => sign(ALICE, dg)),
        ),
      );
      expect(r.failures).toEqual([
        {
          module: 'fake-sig@1',
          reason: 'the checker lacks required module fake-sig@1',
        },
      ]);
    });
  });
});

describe('required modules', () => {
  it('fails, naming the module, when the checker lacks one the ledger requires', async () => {
    const r = await run(
      ledger(
        genesis(),
        decision({ id: 'd1', sets: { modules: { require: ['vocab@0.1'] } } }),
      ),
    );
    expect(r.pass).toBe(false);
    expect(r.failures).toEqual([
      {
        module: 'vocab@0.1',
        reason: 'the checker lacks required module vocab@0.1',
      },
    ]);
    expect(validateCheckerResult(r).valid).toBe(true);
  });

  it('fails for a module required during the change even if dropped by its end', async () => {
    const req = decision({
      id: 'd1',
      sets: { modules: { require: ['sig@1'] } },
    });
    const s = statement({
      id: 's1',
      by: 'bob',
      stance: 'notes',
      content: 'between',
    });
    const drop = decision({ id: 'd2', sets: { modules: { drop: ['sig'] } } });
    const r = await run(ledger(genesis(), req, s, drop));
    expect(r.failures.map((f) => f.module)).toEqual(['sig@1']);
  });

  it('needs every module required at any position, even one the base dropped before the change (review 2)', async () => {
    const req = decision({
      id: 'd1',
      sets: { modules: { require: ['sig@1'] } },
    });
    const drop = decision({ id: 'd2', sets: { modules: { drop: ['sig'] } } });
    const base = ledger(genesis(), req, drop);
    const after = ledger(
      genesis(),
      req,
      drop,
      statement({ id: 's1', by: 'bob', stance: 'notes', content: 'later' }),
    );
    const r = await run(after, { base });
    expect(r.failures).toEqual([
      { module: 'sig@1', reason: 'the checker lacks required module sig@1' },
    ]);
    expect(validateCheckerResult(r).valid).toBe(true);
  });

  it('needs every version a module was required at', async () => {
    const r = await run(
      ledger(
        genesis(),
        decision({ id: 'd1', sets: { modules: { require: ['test@2'] } } }),
        decision({ id: 'd2', sets: { modules: { require: ['test@1'] } } }),
      ),
    );
    expect(r.failures.map((f) => f.module)).toEqual(['test@2']);
  });

  it('accepts a module registered as present only', async () => {
    const l = ledger(
      genesis(),
      decision({ id: 'd1', sets: { modules: { require: ['vocab@0.1'] } } }),
    );
    expectPass(
      await run(l, {
        modules: [...MODULES, { kind: 'other', id: 'vocab', version: '0.1' }],
      }),
    );
  });
});

describe('settling is explicit (invariant 3)', () => {
  const resettle = (extra: object) =>
    decision({
      id: 'd2',
      settles: [{ claim: 'c1', content: content('One, changed.'), ...extra }],
    });

  it('passes a supersession that names the latest settling decision', async () => {
    expectPass(
      await run(
        ledger(
          genesis(),
          c1,
          resettle({ supersedes: 'd1', because: 'new information' }),
        ),
      ),
    );
  });

  it('fails a claim settled twice in one decision', async () => {
    const d = decision({
      id: 'd1',
      settles: [
        { claim: 'c1', content: content('a') },
        { claim: 'c1', content: content('b') },
      ],
    });
    expectFailure(
      await run(ledger(genesis(), d)),
      3,
      /settles claim c1 more than once/,
      'd1',
    );
  });

  it('fails a resettlement without supersedes', async () => {
    expectFailure(
      await run(ledger(genesis(), c1, resettle({}))),
      3,
      /names no supersedes, but its latest settling decision is d1/,
      'd2',
    );
  });

  it('fails a supersedes that is not the latest settling decision', async () => {
    const d2 = resettle({ supersedes: 'd1', because: 'x' });
    const d3 = decision({
      id: 'd3',
      settles: [
        {
          claim: 'c1',
          content: content('Third.'),
          supersedes: 'd1',
          because: 'y',
        },
      ],
    });
    expectFailure(
      await run(ledger(genesis(), c1, d2, d3)),
      3,
      /supersedes d1, but its latest settling decision is d2/,
      'd3',
    );
  });

  it('fails supersedes on a claim never settled', async () => {
    const d = decision({
      id: 'd2',
      settles: [
        { claim: 'c9', content: content('x'), supersedes: 'd1', because: 'x' },
      ],
    });
    expectFailure(
      await run(ledger(genesis(), c1, d)),
      3,
      /c9, which was never settled/,
      'd2',
    );
  });

  it('fails a supersedes that does not name an earlier decision (invariant 4)', async () => {
    const s = statement({
      id: 's1',
      by: 'bob',
      about: 'c1',
      stance: 'supports',
    });
    expectFailure(
      await run(
        ledger(genesis(), c1, s, resettle({ supersedes: 's1', because: 'x' })),
      ),
      4,
      /supersedes s1, which is not an earlier decision/,
      'd2',
    );
  });

  it('fails withdrawing a claim never settled, or already withdrawn', async () => {
    expectFailure(
      await run(
        ledger(
          genesis(),
          decision({ id: 'd1', settles: [{ claim: 'c9', withdraw: true }] }),
        ),
      ),
      3,
      /only a settled claim can be withdrawn/,
      'd1',
    );
    const w1 = decision({
      id: 'd2',
      settles: [
        { claim: 'c1', withdraw: true, supersedes: 'd1', because: 'obsolete' },
      ],
    });
    const w2 = decision({
      id: 'd3',
      settles: [
        { claim: 'c1', withdraw: true, supersedes: 'd2', because: 'again' },
      ],
    });
    expectPass(await run(ledger(genesis(), c1, w1)));
    expectFailure(
      await run(ledger(genesis(), c1, w1, w2)),
      3,
      /withdraws c1, which is already withdrawn/,
      'd3',
    );
  });

  it('settles a withdrawn claim again by naming the withdrawing decision', async () => {
    const w1 = decision({
      id: 'd2',
      settles: [
        { claim: 'c1', withdraw: true, supersedes: 'd1', because: 'obsolete' },
      ],
    });
    const back = decision({
      id: 'd3',
      settles: [
        {
          claim: 'c1',
          content: content('Back.'),
          supersedes: 'd2',
          because: 'needed after all',
        },
      ],
    });
    expectPass(await run(ledger(genesis(), c1, w1, back)));
  });
});

describe('references resolve (invariant 4)', () => {
  it('fails a statement about a missing claim or a record that is not a claim', async () => {
    expectFailure(
      await run(
        ledger(
          genesis(),
          statement({ id: 's1', by: 'bob', about: 'c9', stance: 'supports' }),
        ),
      ),
      4,
      /about names c9, which does not exist/,
      's1',
    );
    const r = await run(
      ledger(
        genesis(),
        c1,
        statement({ id: 's1', by: 'bob', about: 'd1', stance: 'supports' }),
      ),
    );
    expectFailure(
      r,
      4,
      /about names d1, which is a decision, not a claim/,
      's1',
    );
  });

  it('fails a reference to a claim settled only later', async () => {
    const s = statement({
      id: 's1',
      by: 'bob',
      about: 'c1',
      stance: 'opposes',
    });
    expectFailure(
      await run(ledger(genesis(), s, c1)),
      4,
      /about names c1, which does not exist earlier/,
      's1',
    );
  });

  it('fails answers to a missing statement or to a record that is not a statement', async () => {
    const a = (statementId: string) =>
      decision({
        id: 'd2',
        answers: [
          { statement: statementId, outcome: 'declined', reason: 'no' },
        ],
      });
    expectFailure(
      await run(ledger(genesis(), c1, a('s9'))),
      4,
      /answers s9, which does not exist/,
      'd2',
    );
    expectFailure(
      await run(ledger(genesis(), c1, a('d1'))),
      4,
      /answers d1, which is a decision, not a statement/,
      'd2',
    );
  });

  it('fails a duplicateOf that is not an earlier decision', async () => {
    const s = statement({
      id: 's1',
      by: 'bob',
      about: 'c1',
      stance: 'opposes',
    });
    const d = decision({
      id: 'd2',
      answers: [
        {
          statement: 's1',
          outcome: 'declined',
          reason: 'no',
          duplicateOf: 's1',
        },
      ],
    });
    expectFailure(
      await run(ledger(genesis(), c1, s, d)),
      4,
      /duplicateOf s1, which is not an earlier decision/,
      'd2',
    );
  });

  it('fails by, via and approvers not on the roster, except by unknown', async () => {
    expectFailure(
      await run(
        ledger(
          genesis(),
          statement({ id: 's1', by: 'zed', stance: 'notes', content: 'x' }),
        ),
      ),
      4,
      /by zed is not on the roster/,
      's1',
    );
    expectFailure(
      await run(
        ledger(
          genesis(),
          statement({
            id: 's1',
            by: 'unknown',
            via: 'zed',
            stance: 'notes',
            content: 'x',
          }),
        ),
      ),
      4,
      /via zed/,
      's1',
    );
    const approved = approve(
      statement({ id: 's1', by: 'bot', stance: 'notes', content: 'x' }),
      'zed',
    );
    expectFailure(
      await run(ledger(genesis(), approved)),
      4,
      /approver zed is not on the roster/,
      's1',
    );
    expectPass(
      await run(
        ledger(
          genesis(),
          statement({
            id: 's1',
            by: 'unknown',
            via: 'ci',
            stance: 'notes',
            content: 'x',
          }),
        ),
      ),
    );
  });

  describe('dependsOn', () => {
    const dep = (deps: string[], id = 'd2', claim = 'c2') =>
      decision({
        id,
        settles: [
          { claim, content: content('Two.', undefined, { dependsOn: deps }) },
        ],
      });

    it('resolves to earlier claims or claims settled in the same decision', async () => {
      expectPass(await run(ledger(genesis(), c1, dep(['c1']))));
      const both = decision({
        id: 'd2',
        settles: [
          {
            claim: 'c3',
            content: content('Three.', undefined, { dependsOn: ['c4'] }),
          },
          { claim: 'c4', content: content('Four.') },
        ],
      });
      expectPass(await run(ledger(genesis(), both)));
    });

    it('fails a missing claim or a record of another kind', async () => {
      expectFailure(
        await run(ledger(genesis(), dep(['c9']))),
        4,
        /dependsOn names c9, which does not exist/,
        'd2',
      );
      expectFailure(
        await run(ledger(genesis(), c1, dep(['d1']))),
        4,
        /dependsOn names d1, which is a decision/,
        'd2',
      );
    });

    it("records another ledger's claim unresolved but refuses its own namespace", async () => {
      expectPass(await run(ledger(genesis(), dep(['other-ledger/x1']))));
      expectFailure(
        await run(ledger(genesis(), c1, dep(['demo/c1']))),
        4,
        /own namespace/,
        'd2',
      );
    });

    it("does not check a proposal's dependsOn at all, only when its claim is settled (spec update 5)", async () => {
      const p = statement({
        id: 's1',
        by: 'bot',
        stance: 'proposes',
        proposal: {
          content: content('New.', undefined, {
            dependsOn: ['nope', 'demo/x', 's2'],
          }),
          reason: 'r',
        },
      });
      const q = statement({
        id: 's2',
        by: 'bot',
        stance: 'proposes',
        proposal: {
          content: content('Other.', undefined, { dependsOn: ['s1'] }),
          reason: 'r',
        },
      });
      expectPass(await run(ledger(genesis(), p, q)));
      const accept = decision({
        id: 'd1',
        answers: [
          { statement: 's1', outcome: 'accepted', reason: 'ok', claim: 'c7' },
        ],
        settles: [
          {
            claim: 'c7',
            content: content('New.', undefined, { dependsOn: ['nope'] }),
          },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), p, q, accept)),
        4,
        /settles c7: dependsOn names nope, which does not exist/,
        'd1',
      );
    });

    it('fails a settled dependsOn that names a withdrawn claim (spec update 5)', async () => {
      const w = decision({
        id: 'd2',
        settles: [
          { claim: 'c1', withdraw: true, supersedes: 'd1', because: 'gone' },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), c1, w, dep(['c1'], 'd3'))),
        4,
        /settles c2: dependsOn names c1, which is withdrawn/,
        'd3',
      );
      // withdrawn in the same decision
      const both = decision({
        id: 'd2',
        settles: [
          { claim: 'c1', withdraw: true, supersedes: 'd1', because: 'gone' },
          {
            claim: 'c2',
            content: content('Two.', undefined, { dependsOn: ['c1'] }),
          },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), c1, both)),
        4,
        /dependsOn names c1, which is withdrawn/,
        'd2',
      );
      // settled again after withdrawal: fine
      const back = decision({
        id: 'd3',
        settles: [
          {
            claim: 'c1',
            content: content('Back.'),
            supersedes: 'd2',
            because: 'b',
          },
        ],
      });
      expectPass(await run(ledger(genesis(), c1, w, back, dep(['c1'], 'd4'))));
    });

    it('fails a cycle within one decision and across decisions', async () => {
      const cyc = decision({
        id: 'd1',
        settles: [
          {
            claim: 'a',
            content: content('A.', undefined, { dependsOn: ['b'] }),
          },
          {
            claim: 'b',
            content: content('B.', undefined, { dependsOn: ['a'] }),
          },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), cyc)),
        4,
        /dependsOn forms a cycle/,
        'd1',
      );
      const self = decision({
        id: 'd1',
        settles: [
          {
            claim: 'a',
            content: content('A.', undefined, { dependsOn: ['a'] }),
          },
        ],
      });
      expectFailure(await run(ledger(genesis(), self)), 4, /cycle/, 'd1');
      const a = decision({
        id: 'd1',
        settles: [{ claim: 'a', content: content('A.') }],
      });
      const b = decision({
        id: 'd2',
        settles: [
          {
            claim: 'b',
            content: content('B.', undefined, { dependsOn: ['a'] }),
          },
        ],
      });
      const a2 = decision({
        id: 'd3',
        settles: [
          {
            claim: 'a',
            content: content('A.', undefined, { dependsOn: ['b'] }),
            supersedes: 'd1',
            because: 'x',
          },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), a, b, a2)),
        4,
        /settles a: its dependsOn forms a cycle/,
        'd3',
      );
    });
  });

  describe('replaces', () => {
    const p1 = statement({
      id: 's1',
      by: 'bot',
      about: 'c1',
      stance: 'opposes',
      content: 'first',
    });

    it('replaces an open statement by the same principal', async () => {
      const { result, view } = await checkLedger(
        ledger(
          genesis(),
          c1,
          p1,
          statement({
            id: 's2',
            by: 'bot',
            about: 'c1',
            stance: 'opposes',
            replaces: 's1',
          }),
        ),
        { modules: MODULES },
      );
      expectPass(result);
      expect(view.statements.get('s1')?.replacedBy).toBe('s2');
    });

    it('fails replacing a statement by another principal, by unknown, or something missing', async () => {
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            p1,
            statement({
              id: 's2',
              by: 'bob',
              about: 'c1',
              stance: 'opposes',
              replaces: 's1',
            }),
          ),
        ),
        4,
        /by bot, not bob/,
        's2',
      );
      const u1 = statement({
        id: 'u1',
        by: 'unknown',
        stance: 'notes',
        content: 'a',
      });
      expectFailure(
        await run(
          ledger(
            genesis(),
            u1,
            statement({
              id: 'u2',
              by: 'unknown',
              stance: 'notes',
              content: 'b',
              replaces: 'u1',
            }),
          ),
        ),
        4,
        /by unknown replaces nothing/,
        'u2',
      );
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            statement({
              id: 's2',
              by: 'bot',
              stance: 'notes',
              content: 'b',
              replaces: 's9',
            }),
          ),
        ),
        4,
        /replaces s9, which does not exist/,
        's2',
      );
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            statement({
              id: 's2',
              by: 'bot',
              stance: 'notes',
              content: 'b',
              replaces: 'd1',
            }),
          ),
        ),
        4,
        /replaces d1, which is a decision/,
        's2',
      );
    });

    it('fails replacing an answered or already replaced statement', async () => {
      const ans = decision({
        id: 'd2',
        answers: [{ statement: 's1', outcome: 'declined', reason: 'no' }],
      });
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            p1,
            ans,
            statement({
              id: 's2',
              by: 'bot',
              stance: 'notes',
              content: 'x',
              replaces: 's1',
            }),
          ),
        ),
        4,
        /already answered by d2/,
        's2',
      );
      const r1 = statement({
        id: 's2',
        by: 'bot',
        stance: 'notes',
        content: 'x',
        replaces: 's1',
      });
      const r2 = statement({
        id: 's3',
        by: 'bot',
        stance: 'notes',
        content: 'y',
        replaces: 's1',
      });
      expectFailure(
        await run(ledger(genesis(), c1, p1, r1, r2)),
        4,
        /already replaced by s2/,
        's3',
      );
    });
  });

  describe('answers', () => {
    const obj = statement({
      id: 's1',
      by: 'bot',
      about: 'c1',
      stance: 'opposes',
      content: 'wrong',
    });

    it('fails a statement answered twice, in two decisions or one', async () => {
      const a = (id: string) =>
        decision({
          id,
          answers: [{ statement: 's1', outcome: 'declined', reason: 'no' }],
        });
      expectFailure(
        await run(ledger(genesis(), c1, obj, a('d2'), a('d3'))),
        4,
        /answers s1, which is already answered by d2/,
        'd3',
      );
      const twice = decision({
        id: 'd2',
        answers: [
          { statement: 's1', outcome: 'declined', reason: 'no' },
          { statement: 's1', outcome: 'accepted', reason: 'yes' },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), c1, obj, twice)),
        4,
        /already answered/,
        'd2',
      );
    });

    it('fails answering a replaced statement', async () => {
      const r = statement({
        id: 's2',
        by: 'bot',
        about: 'c1',
        stance: 'opposes',
        replaces: 's1',
      });
      const a = decision({
        id: 'd2',
        answers: [{ statement: 's1', outcome: 'declined', reason: 'no' }],
      });
      expectFailure(
        await run(ledger(genesis(), c1, obj, r, a)),
        4,
        /answers s1, which was replaced by s2/,
        'd2',
      );
    });

    it('accepts an objection without naming a claim, but fails one that names a claim', async () => {
      expectPass(
        await run(
          ledger(
            genesis(),
            c1,
            obj,
            decision({
              id: 'd2',
              answers: [
                { statement: 's1', outcome: 'accepted', reason: 'fair' },
              ],
            }),
          ),
        ),
      );
      const named = decision({
        id: 'd2',
        answers: [
          { statement: 's1', outcome: 'accepted', reason: 'fair', claim: 'c1' },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), c1, obj, named)),
        4,
        /only an answer that accepts a proposal names a claim/,
        'd2',
      );
    });
  });

  describe('accepted proposals', () => {
    const change = statement({
      id: 's1',
      by: 'bot',
      about: 'c1',
      stance: 'proposes',
      proposal: { content: content('One, better.'), reason: 'clearer' },
    });
    const withdraw = statement({
      id: 's1',
      by: 'bot',
      about: 'c1',
      stance: 'proposes',
      proposal: { withdraw: true, reason: 'obsolete' },
    });
    const fresh = statement({
      id: 's1',
      by: 'bot',
      stance: 'proposes',
      proposal: { content: content('Brand new.'), reason: 'needed' },
    });
    const accept = (answer: object, settles: DecisionRecord['settles']) =>
      decision({
        id: 'd2',
        answers: [
          { statement: 's1', outcome: 'accepted', reason: 'ok', ...answer },
        ],
        ...(settles ? { settles } : {}),
      });

    it('passes when the same decision settles the claim, with proposed or amended content', async () => {
      expectPass(
        await run(
          ledger(
            genesis(),
            c1,
            change,
            accept({ claim: 'c1' }, [
              {
                claim: 'c1',
                content: content('One, better.'),
                supersedes: 'd1',
                because: 's1',
              },
            ]),
          ),
        ),
      );
      expectPass(
        await run(
          ledger(
            genesis(),
            c1,
            change,
            accept({ claim: 'c1' }, [
              {
                claim: 'c1',
                content: content('One, amended.'),
                supersedes: 'd1',
                because: 's1',
              },
            ]),
          ),
        ),
      );
      expectPass(
        await run(
          ledger(
            genesis(),
            c1,
            withdraw,
            accept({ claim: 'c1' }, [
              { claim: 'c1', withdraw: true, supersedes: 'd1', because: 's1' },
            ]),
          ),
        ),
      );
      expectPass(
        await run(
          ledger(
            genesis(),
            fresh,
            accept({ claim: 'c7' }, [
              { claim: 'c7', content: content('Brand new.') },
            ]),
          ),
        ),
      );
    });

    it('requires a proposal with no about to become a new claim (spec update 4)', async () => {
      const reused = accept({ claim: 'c1' }, [
        {
          claim: 'c1',
          content: content('Brand new.'),
          supersedes: 'd1',
          because: 'b',
        },
      ]);
      expectFailure(
        await run(ledger(genesis(), c1, fresh, reused)),
        4,
        /has no about, as claim c1, an id used before/,
        'd2',
      );
      // an id withdrawn earlier is still used
      const w = decision({
        id: 'd0',
        settles: [
          { claim: 'c1', withdraw: true, supersedes: 'd1', because: 'gone' },
        ],
      });
      const again = accept({ claim: 'c1' }, [
        {
          claim: 'c1',
          content: content('Brand new.'),
          supersedes: 'd0',
          because: 'b',
        },
      ]);
      expectFailure(
        await run(ledger(genesis(), c1, w, fresh, again)),
        4,
        /an id used before/,
        'd2',
      );
    });

    it('fails an accepted proposal that names no claim, or not its about', async () => {
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            change,
            accept({}, [
              {
                claim: 'c1',
                content: content('x'),
                supersedes: 'd1',
                because: 'b',
              },
            ]),
          ),
        ),
        4,
        /names no claim/,
        'd2',
      );
      const other = decision({
        id: 'd0',
        settles: [{ claim: 'c2', content: content('Two.') }],
      });
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            other,
            change,
            accept({ claim: 'c2' }, [
              {
                claim: 'c2',
                content: content('x'),
                supersedes: 'd0',
                because: 'b',
              },
            ]),
          ),
        ),
        4,
        /about c1, but names claim c2/,
        'd2',
      );
    });

    it('fails when the decision does not settle the claim, or settles it the wrong way', async () => {
      expectFailure(
        await run(
          ledger(genesis(), c1, change, accept({ claim: 'c1' }, undefined)),
        ),
        4,
        /which this decision does not settle/,
        'd2',
      );
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            withdraw,
            accept({ claim: 'c1' }, [
              {
                claim: 'c1',
                content: content('kept'),
                supersedes: 'd1',
                because: 'b',
              },
            ]),
          ),
        ),
        4,
        /to withdraw c1, but does not withdraw it/,
        'd2',
      );
      expectFailure(
        await run(
          ledger(
            genesis(),
            c1,
            change,
            accept({ claim: 'c1' }, [
              { claim: 'c1', withdraw: true, supersedes: 'd1', because: 'b' },
            ]),
          ),
        ),
        4,
        /proposes content, but withdraws c1/,
        'd2',
      );
    });

    it('fails a declined answer that names a claim (schema) ', async () => {
      const d = decision({
        id: 'd2',
        answers: [
          { statement: 's1', outcome: 'declined', reason: 'no', claim: 'c1' },
        ],
      });
      expectFailure(
        await run(ledger(genesis(), c1, change, d)),
        1,
        /does not validate/,
        'd2',
      );
    });
  });
});

describe('statements by agents', () => {
  it('passes an approved agent statement', async () => {
    expectPass(
      await run(
        ledger(
          genesis(),
          c1,
          approve(
            statement({ id: 's1', by: 'bot', about: 'c1', stance: 'supports' }),
            'alice',
          ),
        ),
      ),
    );
  });

  it("ignores approvals on a human's statement entirely, without a roster check (spec update 6)", async () => {
    const s = approve(
      statement({ id: 's1', by: 'alice', about: 'c1', stance: 'supports' }),
      'zed',
    );
    expectPass(await run(ledger(genesis(), c1, s)));
    const byAgent = approve(
      statement({ id: 's2', by: 'bot', about: 'c1', stance: 'supports' }),
      'zed',
    );
    expectFailure(
      await run(ledger(genesis(), c1, byAgent)),
      4,
      /approver zed is not on the roster/,
      's2',
    );
  });

  it('never fails a statement for an approval that does not count', async () => {
    const s = statement({
      id: 's1',
      by: 'bot',
      about: 'c1',
      stance: 'supports',
    });
    const wrong = {
      ...s,
      approvedBy: [{ principal: 'alice', digest: `sha256:${'b'.repeat(64)}` }],
    };
    expectPass(await run(ledger(genesis(), c1, wrong)));
    expectPass(await run(ledger(genesis(), c1, approve(s, 'ci'))));
  });
});
