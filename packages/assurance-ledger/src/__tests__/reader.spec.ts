import { decisionDigest, statementDigest } from '../digest';
import type { AssuranceModule } from '../modules';
import { isOpen, readLedger } from '../reader';
import type { DecisionRecord, StatementRecord } from '../types';

import {
  ALICE,
  AT,
  BOB,
  BOT,
  CI,
  MODULES,
  approve,
  content,
  decision,
  exampleLedger,
  exampleModules,
  fakeProofScheme,
  genesis,
  ledger,
  sign,
  statement,
} from './helpers';

const c1 = decision({
  id: 'd1',
  settles: [{ claim: 'c1', content: content('One.') }],
});

async function tiers(...records: StatementRecord[]) {
  const view = await readLedger(ledger(genesis(), c1, ...records), {
    modules: MODULES,
  });
  return Object.fromEntries(
    [...view.statements.values()].map((s) => [s.id, s.tier]),
  );
}

describe('tiers (core §4)', () => {
  it('reads human, autonomous, assisted and unattributed', async () => {
    const t = await tiers(
      statement({ id: 'h', by: 'alice', about: 'c1', stance: 'supports' }),
      statement({ id: 'a', by: 'bot', about: 'c1', stance: 'supports' }),
      approve(
        statement({ id: 'as', by: 'bot', about: 'c1', stance: 'supports' }),
        'bob',
      ),
      approve(
        statement({ id: 'sv', by: 'ci', about: 'c1', stance: 'supports' }),
        'alice',
      ),
      statement({
        id: 'u',
        by: 'unknown',
        via: 'ci',
        about: 'c1',
        stance: 'supports',
      }),
    );
    expect(t).toEqual({
      h: 'human',
      a: 'autonomous',
      as: 'assisted',
      sv: 'assisted',
      u: 'unattributed',
    });
  });

  it('counts only approvals by a human on the roster that carry the digest', async () => {
    const s = statement({
      id: 's',
      by: 'bot',
      about: 'c1',
      stance: 'supports',
    });
    const wrongDigest: StatementRecord = {
      ...s,
      id: 's2',
      approvedBy: [{ principal: 'alice', digest: statementDigest(s) }],
    };
    const t = await tiers(approve({ ...s, id: 's1' }, 'ci'), wrongDigest);
    expect(t).toEqual({ s1: 'autonomous', s2: 'autonomous' });
  });

  it('leaves a statement by a principal not on the roster unattributed', async () => {
    expect(
      await tiers(
        statement({ id: 'x', by: 'zed', stance: 'notes', content: 'n' }),
      ),
    ).toEqual({ x: 'unattributed' });
  });

  it('ignores approvals on a human statement', async () => {
    expect(
      await tiers(
        approve(
          statement({ id: 'h', by: 'alice', about: 'c1', stance: 'supports' }),
          'bot',
        ),
      ),
    ).toEqual({ h: 'human' });
  });

  it('a digest leaves out proof and approvedBy, so approving does not change what is approved', () => {
    const s = statement({
      id: 's',
      by: 'bot',
      about: 'c1',
      stance: 'supports',
    });
    expect(statementDigest(approve(s, 'alice'))).toBe(statementDigest(s));
    expect(statementDigest({ ...s, proof: { scheme: 'x', value: 'y' } })).toBe(
      statementDigest(s),
    );
    expect(statementDigest({ ...s, content: 'changed' })).not.toBe(
      statementDigest(s),
    );
  });

  it("drops an approval once the statement's at changes: at is in the digest", async () => {
    const approved = approve(
      statement({ id: 's', by: 'bot', about: 'c1', stance: 'supports' }),
      'alice',
    );
    expect(
      statementDigest({ ...approved, at: '2026-01-01T00:00:01Z' }),
    ).not.toBe(statementDigest(approved));
    expect(await tiers(approved)).toEqual({ s: 'assisted' });
    expect(await tiers({ ...approved, at: '2026-01-02T00:00:00Z' })).toEqual({
      s: 'autonomous',
    });
  });

  describe('with a required module the registry lacks (review 2)', () => {
    const g = decision({
      id: 'g',
      sets: {
        roster: { add: [ALICE, BOB, BOT, CI] },
        modules: { require: ['test@1', 'mystery@1'] },
      },
    });
    const recs = [
      statement({ id: 'h', by: 'alice', stance: 'notes', content: 'n' }),
      approve(
        statement({ id: 'as', by: 'bot', stance: 'notes', content: 'n' }),
        'bob',
      ),
      statement({ id: 'a', by: 'bot', stance: 'notes', content: 'n' }),
    ];
    const tiersWith = async (
      mods: AssuranceModule[],
      ...head: DecisionRecord[]
    ) => {
      const view = await readLedger(ledger(...head, ...recs), {
        modules: mods,
      });
      return Object.fromEntries(
        [...view.statements.values()].map((s) => [s.id, s.tier]),
      );
    };

    it('reads every statement as unattributed, whatever the missing module is', async () => {
      expect(await tiersWith(MODULES, g)).toEqual({
        h: 'unattributed',
        as: 'unattributed',
        a: 'unattributed',
      });
    });

    it('gives the same tiers once the module is registered, if it is not a proof scheme', async () => {
      expect(
        await tiersWith(
          [...MODULES, { kind: 'other', id: 'mystery', version: '1' }],
          g,
        ),
      ).toEqual({ h: 'human', as: 'assisted', a: 'autonomous' });
    });

    it('counts a proof that verifies by a known required proof scheme', async () => {
      const rec = {
        type: 'decision' as const,
        id: 'g',
        at: AT,
        sets: {
          roster: { add: [ALICE, BOT] },
          modules: { require: ['fake-sig@1', 'mystery@1'] },
        },
      };
      const dg = decisionDigest(rec);
      const gs = {
        ...rec,
        acceptedBy: [
          { principal: 'alice', digest: dg, proof: sign(ALICE, dg) },
        ],
      } as DecisionRecord;
      const s = statement({
        id: 'p',
        by: 'alice',
        stance: 'notes',
        content: 'n',
      });
      const view = await readLedger(
        ledger(
          gs,
          { ...s, proof: sign(ALICE, statementDigest(s)) },
          { ...s, id: 'q' },
        ),
        { modules: [fakeProofScheme()] },
      );
      expect(view.statements.get('p')?.tier).toBe('human');
      expect(view.statements.get('q')?.tier).toBe('unattributed');
    });
  });

  describe('with a required proof scheme', () => {
    const mods = [...MODULES, fakeProofScheme()];
    const g: DecisionRecord = (() => {
      const rec = {
        type: 'decision' as const,
        id: 'g',
        at: AT,
        sets: {
          roster: { add: [ALICE, BOB, BOT, CI] },
          modules: { require: ['test@1', 'fake-sig@1'] },
        },
      };
      const dg = decisionDigest(rec);
      return {
        ...rec,
        acceptedBy: [
          { principal: 'alice', digest: dg, proof: sign(ALICE, dg) },
        ],
      };
    })();
    const proven = (
      s: StatementRecord,
      p = s.by === 'alice' ? ALICE : BOT,
    ): StatementRecord => ({ ...s, proof: sign(p, statementDigest(s)) });

    async function provenTiers(...records: StatementRecord[]) {
      const view = await readLedger(ledger(g, ...records), { modules: mods });
      return Object.fromEntries(
        [...view.statements.values()].map((s) => [s.id, s.tier]),
      );
    }

    it('is unattributed without a proof that verifies, even for a human', async () => {
      const t = await provenTiers(
        statement({ id: 'h0', by: 'alice', stance: 'notes', content: 'n' }),
        proven(
          statement({ id: 'h1', by: 'alice', stance: 'notes', content: 'n' }),
        ),
        proven(
          statement({ id: 'h2', by: 'alice', stance: 'notes', content: 'n' }),
          BOB,
        ),
      );
      expect(t).toEqual({
        h0: 'unattributed',
        h1: 'human',
        h2: 'unattributed',
      });
    });

    it('counts an approval only if its proof verifies', async () => {
      const base = proven(
        statement({ id: 'a', by: 'bot', stance: 'notes', content: 'n' }),
      );
      const dg = statementDigest(base);
      const t = await provenTiers(
        { ...base, approvedBy: [{ principal: 'alice', digest: dg }] },
        {
          ...proven({ ...base, id: 'b' }),
          approvedBy: [
            {
              principal: 'alice',
              digest: statementDigest({ ...base, id: 'b' }),
              proof: sign(ALICE, statementDigest({ ...base, id: 'b' })),
            },
          ],
        },
      );
      expect(t).toEqual({ a: 'autonomous', b: 'assisted' });
    });
  });
});

describe('reading the ledger (core §5)', () => {
  it('reads settled and withdrawn claims, roster and modules', async () => {
    const w = decision({
      id: 'd2',
      settles: [
        { claim: 'c1', withdraw: true, supersedes: 'd1', because: 'gone' },
      ],
      sets: {
        roster: { remove: ['ci'] },
        modules: { require: ['test@2', 'x@1'], drop: ['x'] },
      },
    });
    const view = await readLedger(ledger(genesis(), c1, w), {
      modules: MODULES,
    });
    const c = view.claims.get('c1');
    expect(c?.withdrawn).toBe(true);
    expect(c?.content).toBeUndefined();
    expect(c?.lastContent?.text).toBe('One.');
    expect(c?.decision).toBe('d2');
    expect(c?.history.map((h) => h.decision)).toEqual(['d1', 'd2']);
    expect([...view.roster.keys()]).toEqual(['alice', 'bob', 'bot']);
    expect([...view.everOnRoster]).toEqual(['alice', 'bob', 'bot', 'ci']);
    expect([...view.modules]).toEqual([['test', '2']]);
  });

  it('tracks open, answered and replaced statements', async () => {
    const view = await readLedger(exampleLedger(), {
      modules: exampleModules(),
    });
    expect(view.statements.get('s2')?.answer).toEqual({
      decision: 'd2',
      outcome: 'declined',
      reason: expect.any(String),
    });
    expect(view.statements.get('s3')?.answer?.duplicateOf).toBe('d2');
    expect(isOpen(view.statements.get('s4')!)).toBe(true);
    expect(view.claims.get('c3')?.content?.enforced).toBe(true);
    expect([...view.claims.keys()]).toEqual(['c1', 'c2', 'c3']);
    expect(view.failures).toEqual([]);
  });
});
