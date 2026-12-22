import { execFileSync } from 'node:child_process';
import {
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { filesBinding, tsBinding } from '../bindings';
import { decisionDigest, statementDigest } from '../digest';
import type {
  AssuranceModule,
  BindingModule,
  ProofSchemeModule,
} from '../modules';
import type {
  ClaimContent,
  DecisionRecord,
  Ledger,
  LedgerRecord,
  Principal,
  StatementRecord,
} from '../types';

export const FIXTURES = join(__dirname, 'fixtures');

export function exampleLedger(): Ledger {
  return JSON.parse(
    readFileSync(join(FIXTURES, 'example.ledger.json'), 'utf8'),
  ) as Ledger;
}

/**
 * The heads given in the example's $comment.
 */
export function exampleHeads(): { empty: string; last: string } {
  const c = exampleLedger().$comment ?? '';
  const m =
    /empty ledger: (sha256:[0-9a-f]{64}).*after d4: (sha256:[0-9a-f]{64})/.exec(
      c,
    );
  if (!m) throw new Error('heads not found in $comment');
  return { empty: m[1], last: m[2] };
}

export const ALICE: Principal = {
  id: 'alice',
  kind: 'human',
  identity: { scheme: 'key', value: 'alice-key' },
};
export const BOB: Principal = {
  id: 'bob',
  kind: 'human',
  identity: { scheme: 'key', value: 'bob-key' },
};
export const BOT: Principal = {
  id: 'bot',
  kind: 'agent',
  identity: { scheme: 'key', value: 'bot-key' },
};
export const CI: Principal = { id: 'ci', kind: 'service' };

/**
 * The `at` the helpers give a record that doesn't name one.
 */
export const AT = '2026-01-01T00:00:00Z';

type Unaccepted = Omit<DecisionRecord, 'acceptedBy' | 'type' | 'at'> & {
  at?: string;
};

/**
 * A decision accepted by the given principals with its real digest; `at` defaults to {@link AT}.
 */
export function decision(d: Unaccepted, ...by: string[]): DecisionRecord {
  const rec = { type: 'decision' as const, ...d, at: d.at ?? AT };
  const digest = decisionDigest(rec);
  return {
    ...rec,
    acceptedBy: (by.length ? by : ['alice']).map((principal) => ({
      principal,
      digest,
    })),
  };
}

/**
 * A statement; `at` defaults to {@link AT}.
 */
export function statement(
  s: Omit<StatementRecord, 'type' | 'at'> & { at?: string },
): StatementRecord {
  return { type: 'statement', ...s, at: s.at ?? AT };
}

/**
 * An approval of a statement with its real digest.
 */
export function approve(s: StatementRecord, ...by: string[]): StatementRecord {
  const digest = statementDigest(s);
  return { ...s, approvedBy: by.map((principal) => ({ principal, digest })) };
}

export function content(
  text: string,
  subjects: string[] = ['ts:pkg#A'],
  extra: Partial<ClaimContent> = {},
): ClaimContent {
  return { text, consequence: 2, subjects, ...extra };
}

/**
 * Genesis: adds alice, bob (humans), bot (agent), ci (service); requires the test binding.
 */
export function genesis(extra: Partial<Unaccepted> = {}): DecisionRecord {
  return decision({
    id: 'g',
    sets: {
      roster: { add: [ALICE, BOB, BOT, CI] },
      modules: { require: ['test@1'] },
    },
    ...extra,
  });
}

export function ledger(...records: LedgerRecord[]): Ledger {
  return { assuranceLedger: '0.1', namespace: 'demo', records };
}

/**
 * A test binding for schemes `ts` and `src`: `x:<a>` matches `x:<a>/...`.
 * Mirrors are read from an outside state that is a JSON object of locator -> text;
 * a locator absent from it is missing; the state "unreadable" can't be read.
 */
export function testBinding(): BindingModule {
  return {
    kind: 'binding',
    id: 'test',
    version: '1',
    schemes: ['ts', 'src'],
    matches: (a, b) => a.startsWith(`${b}/`) || b.startsWith(`${a}/`),
    readMirror(locator, outside) {
      if (outside === 'unreadable') return undefined;
      if (outside === 'throws') throw new Error('boom');
      const state = JSON.parse(outside) as Record<string, string>;
      return locator in state ? state[locator] : null;
    },
    compare: (a, b) =>
      a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim(),
  };
}

/**
 * A fake proof scheme: a proof verifies if its value is `<identity value>:<digest>`.
 */
export function fakeProofScheme(
  id = 'fake-sig',
  version = '1',
): ProofSchemeModule {
  return {
    kind: 'proof-scheme',
    id,
    version,
    verify: (digest, proof, identity) =>
      !!identity && proof.value === `${identity.value}:${digest}`,
  };
}

export function sign(
  principal: Principal,
  digest: string,
  scheme = 'fake-sig',
) {
  return { scheme, value: `${principal.identity?.value}:${digest}` };
}

export const MODULES: AssuranceModule[] = [testBinding()];

/**
 * The example ledger requires ts@0.1 and files@0.1, which have no published
 * specs: register the provisional bindings under those ids, explicitly, for tests.
 */
export function exampleModules(): AssuranceModule[] {
  return [
    { ...tsBinding(), id: 'ts' },
    { ...filesBinding(), id: 'files' },
  ];
}

/**
 * A fresh scratch directory inside the package (never outside it).
 */
export function scratch(name: string): string {
  const root = join(__dirname, '..', '..', '.tmp-test');
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(root, { recursive: true });
      return mkdtempSync(join(root, `${name}-`));
    } catch (e) {
      // another worker may have removed the empty root in between
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || attempt >= 5)
        throw e;
    }
  }
}

export function removeScratch(dir: string) {
  rmSync(dir, { recursive: true, force: true });
  try {
    rmdirSync(join(__dirname, '..', '..', '.tmp-test')); // only succeeds once it is empty
  } catch {
    // other suites still have scratch directories there
  }
}

/**
 * Write a ledger as a `.assurance` directory under `dir`; returns the `.assurance` path.
 * A name may include a folder (`0000-0099/0001-x.alr.json`), which is created.
 */
export function writeLedgerDir(
  dir: string,
  l: Ledger,
  names?: string[],
): string {
  const a = join(dir, '.assurance');
  mkdirSync(join(a, 'ledger'), { recursive: true });
  writeFileSync(
    join(a, 'ledger.json'),
    `${JSON.stringify({ assuranceLedger: l.assuranceLedger, namespace: l.namespace }, null, 2)}\n`,
  );
  l.records.forEach((r, i) => {
    const name =
      names?.[i] ?? `${String(i + 1).padStart(4, '0')}-core-${r.id}.alr.json`;
    const file = join(a, 'ledger', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(r, null, 2)}\n`);
  });
  return a;
}

/**
 * Run git with a fixed identity, in `dir`.
 */
export function git(dir: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-C',
      dir,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).toString('utf8');
}

/**
 * A ledger for evidence, report and authoring tests:
 * claims C-1 (INV), C-2 (SEC), C-3 (FEAT, not enforced), C-5 (with a source),
 * C-4 (withdrawn in d2) and C-6 (accepted from P-4 in d2); open proposals P-1
 * (labelled observed) and P-2; P-3 declined in d2; a note N-1 with a
 * fingerprint, and an objection O-1 by bob.
 */
export function evidenceLedger(): Ledger {
  const kind = (k: string) => ({ ext: { acme: { kind: k } } });
  const p4 = content('Proposal four becomes C-6.', ['ts:pkg#F'], kind('FEAT'));
  return ledger(
    genesis({
      at: '2026-11-02T09:00:00-05:00',
      settles: [
        {
          claim: 'C-1',
          content: content('One holds.', ['ts:pkg#A'], kind('INV')),
        },
        {
          claim: 'C-2',
          content: content('Two is secure.', ['ts:pkg#B'], kind('SEC')),
        },
        {
          claim: 'C-3',
          content: content('Three is planned.', ['ts:pkg#C'], {
            enforced: false,
            ...kind('FEAT'),
          }),
        },
        {
          claim: 'C-4',
          content: content('Four is retired.', ['ts:pkg#D'], kind('INV')),
        },
        {
          claim: 'C-5',
          content: content('Five is mirrored.', ['ts:pkg#E'], {
            source: 'src:doc/C-5',
          }),
        },
      ],
    }),
    statement({
      id: 'P-1',
      at: '2026-11-03T10:00:00Z',
      by: 'bot',
      stance: 'proposes',
      proposal: {
        content: content('Observed one.', ['ts:pkg#G']),
        reason: 'seen in the code',
      },
      ext: { acme: { status: 'observed' } },
    }),
    statement({
      id: 'P-2',
      at: '2026-11-04T10:00:00Z',
      by: 'bot',
      stance: 'proposes',
      proposal: {
        content: content('Candidate two.', ['ts:pkg#H']),
        reason: 'would help',
      },
    }),
    statement({
      id: 'P-3',
      at: '2026-11-05T10:00:00Z',
      by: 'bot',
      stance: 'proposes',
      proposal: {
        content: content('Declined three.', ['ts:pkg#I']),
        reason: 'maybe',
      },
    }),
    statement({
      id: 'P-4',
      at: '2026-11-06T10:00:00Z',
      by: 'bot',
      stance: 'proposes',
      proposal: { content: p4, reason: 'needed' },
    }),
    statement({
      id: 'N-1',
      at: '2026-11-07T10:00:00Z',
      by: 'bot',
      stance: 'notes',
      about: 'C-1',
      content: 'The doc for C-1 is stale.',
      ext: { assurance: { fingerprint: 'C-1|stale-doc' } },
    }),
    statement({
      id: 'O-1',
      at: '2026-11-08T14:30:00-05:00',
      by: 'bob',
      stance: 'opposes',
      about: 'C-2',
      content: 'Two is not secure.',
    }),
    decision({
      id: 'd2',
      at: '2026-11-10T16:00:00Z',
      title: 'Retire four; answer proposals',
      settles: [
        {
          claim: 'C-4',
          withdraw: true,
          supersedes: 'g',
          because: 'replaced by C-1',
        },
        { claim: 'C-6', content: p4 },
      ],
      answers: [
        { statement: 'P-3', outcome: 'declined', reason: 'out of scope' },
        {
          statement: 'P-4',
          outcome: 'accepted',
          reason: 'agreed',
          claim: 'C-6',
        },
      ],
    }),
  );
}
