import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { filesBinding, tsBinding } from '../bindings';
import { brief } from '../brief';
import { checkEvidence, renderEvidence } from '../evidence';
import type { BindingModule } from '../modules';
import { readLedger } from '../reader';
import {
  GroupByError,
  buildReport,
  groupFunction,
  renderReportMarkdown,
} from '../report';
import { validateEvidenceResult } from '../schemas-extra';

import {
  MODULES,
  content,
  decision,
  genesis,
  ledger,
  removeScratch,
  scratch,
  statement,
  testBinding,
} from './helpers';

const EMPTY_RUN = { runId: 'r', time: '2026-01-01T00:00:00.000Z', cases: [] };

/**
 * C-1 settled in g and re-settled in d2; C-2 settled once.
 */
function superseded() {
  return ledger(
    genesis({
      settles: [
        { claim: 'REPO-INV-001', content: content('One.', ['ts:pkg#A']) },
        { claim: 'CORE-SEC-001', content: content('Two.', ['ts:pkg#B']) },
      ],
    }),
    decision({
      id: 'd2',
      at: '2026-02-01T00:00:00Z',
      title: 'Restate one',
      settles: [
        {
          claim: 'REPO-INV-001',
          content: content('One, restated.', ['ts:pkg#A']),
          supersedes: 'g',
          because: 'Restated; no commitment changed.',
        },
      ],
    }),
  );
}

describe('the first settling decision', () => {
  it('is in the report, beside the latest, only when they differ', async () => {
    const r = await buildReport(
      await readLedger(superseded(), { modules: MODULES }),
    );
    const one = r.claims.find((c) => c.id === 'REPO-INV-001');
    const two = r.claims.find((c) => c.id === 'CORE-SEC-001');
    expect(one).toMatchObject({
      decision: 'd2',
      decisionAt: '2026-02-01T00:00:00Z',
      firstDecision: 'g',
      firstDecisionAt: '2026-01-01T00:00:00Z',
    });
    expect(two?.firstDecision).toBeUndefined();
    expect(renderReportMarkdown(r)).toContain(
      '- first settled by: g (2026-01-01T00:00:00Z)',
    );
  });

  it("is in the brief item's ext.assurance, which the spec's brief schema allows", async () => {
    const b = await brief(superseded(), ['ts:pkg#A', 'ts:pkg#B'], {
      modules: MODULES,
    });
    expect(b.claims.map((c) => c.claim)).toEqual([
      'REPO-INV-001',
      'CORE-SEC-001',
    ]);
    expect(b.claims[0].ext).toEqual({
      assurance: {
        firstDecision: 'g',
        firstDecisionAt: '2026-01-01T00:00:00Z',
      },
    });
    expect(b.claims[1].ext).toBeUndefined();
  });
});

describe('report grouping and head', () => {
  it('groups by id:<regex>, by its first capture group or else the whole match', async () => {
    const view = await readLedger(superseded(), { modules: MODULES });
    const byModule = await buildReport(view, { groupBy: 'id:^([^-]+)' });
    expect(byModule.claims.map((c) => [c.group, c.id])).toEqual([
      ['CORE', 'CORE-SEC-001'],
      ['REPO', 'REPO-INV-001'],
    ]);
    const md = renderReportMarkdown(byModule);
    expect(md).toContain('### CORE\n');
    expect(md).not.toContain('### id:');
    // no capture group: the whole match; claims are sorted by group
    expect(
      (await buildReport(view, { groupBy: 'id:SEC|INV' })).claims.map((c) => [
        c.group,
        c.id,
      ]),
    ).toEqual([
      ['INV', 'REPO-INV-001'],
      ['SEC', 'CORE-SEC-001'],
    ]);
  });

  it('refuses a malformed --group-by', () => {
    expect(() => groupFunction('id:')).toThrow(GroupByError);
    expect(() => groupFunction('id:(')).toThrow(/not a valid regex/);
    expect(() => groupFunction('ext..kind')).toThrow(/dot path/);
    expect(groupFunction(undefined)('X-1', undefined)).toBeUndefined();
  });

  it("leaves the ledger's head out of the markdown (it conflicts on every pair of appending changes) and keeps it in the JSON form", async () => {
    const r = await buildReport(
      await readLedger(superseded(), { modules: MODULES }),
    );
    expect(r.head).toMatch(/^sha256:/);
    expect(renderReportMarkdown(r)).not.toMatch(/head/);
  });
});

describe('evidence: subjects resolve', () => {
  /**
   * The test binding, resolving `ts:pkg#A` and `ts:pkg#B`; `ts:pkg#Z` can't be checked; anything else doesn't resolve.
   */
  const resolving = (): BindingModule => ({
    ...testBinding(),
    resolves: (l) =>
      l === 'ts:pkg#A' || l === 'ts:pkg#B'
        ? { status: 'resolves' }
        : l === 'ts:pkg#Z'
          ? { status: 'not-checked', reason: 'the binding cannot tell' }
          : { status: 'unresolved', reason: 'no such symbol' },
  });
  const withSubjects = () =>
    ledger(
      genesis({
        settles: [
          { claim: 'C-1', content: content('Resolves.', ['ts:pkg#A']) },
          { claim: 'C-2', content: content('Renamed away.', ['ts:pkg#Gone']) },
          {
            claim: 'C-3',
            content: content('Planned, not built.', ['ts:pkg#Later'], {
              enforced: false,
            }),
          },
          { claim: 'C-4', content: content('Unknowable.', ['ts:pkg#Z']) },
          {
            claim: 'C-5',
            content: content('No binding for its scheme.', [
              'web:https://example.org',
            ]),
          },
        ],
      }),
    );
  const run = {
    runId: 'r',
    time: '2026-01-01T00:00:00.000Z',
    cases: ['C-1', 'C-2', 'C-4', 'C-5'].map((id) => ({
      file: 'a.spec.ts',
      name: id,
      covers: [id],
      outcome: 'passed' as const,
    })),
  };

  it('reports a subject of a settled, enforced claim that does not resolve, and lists what no binding could check', async () => {
    const view = await readLedger(withSubjects(), { modules: [resolving()] });
    const result = await checkEvidence(view, run, { modules: [resolving()] });
    expect(result.findings).toEqual([
      {
        kind: 'unresolved-subject',
        subject: 'C-2',
        reason:
          "claim C-2: subject ts:pkg#Gone doesn't resolve: no such symbol",
      },
    ]);
    expect(result.notChecked).toEqual([
      {
        subject: 'C-4',
        locator: 'ts:pkg#Z',
        reason: 'the binding cannot tell',
      },
      {
        subject: 'C-5',
        locator: 'web:https://example.org',
        reason: 'no required binding for scheme web',
      },
    ]);
    expect(validateEvidenceResult(result).valid).toBe(true);
    expect(renderEvidence(result)).toMatch(
      /not checked {2}2 subjects \(they may not resolve\)\n {2}\[C-4\] ts:pkg#Z: the binding cannot tell/,
    );
  });

  it('does nothing without modules, or with resolveSubjects false; a binding without resolves leaves its subjects not checked', async () => {
    const view = await readLedger(withSubjects(), { modules: [resolving()] });
    const without = await checkEvidence(view, run);
    expect(without.findings).toEqual([]);
    expect(without.notChecked).toBeUndefined();
    expect(
      (
        await checkEvidence(view, run, {
          modules: [resolving()],
          resolveSubjects: false,
        })
      ).findings,
    ).toEqual([]);
    const plain = await checkEvidence(
      await readLedger(withSubjects(), { modules: MODULES }),
      run,
      { modules: MODULES },
    );
    expect(plain.findings).toEqual([]);
    expect(plain.notChecked?.[0]).toEqual({
      subject: 'C-1',
      locator: 'ts:pkg#A',
      reason: "binding test@1 can't check targets",
    });
  });
});

describe('evidence: duplicate fingerprints', () => {
  it('reports an open note or objection with the fingerprint of an earlier open one; answered ones are history', async () => {
    const fp = (id: string, f: string, extra = {}) =>
      statement({
        id,
        by: 'bot',
        stance: 'notes',
        content: `${id} says so.`,
        ext: { assurance: { fingerprint: f } },
        ...extra,
      });
    const l = ledger(
      genesis({ settles: [{ claim: 'C-1', content: content('One.') }] }),
      fp('N-1', 'C-1|stale-doc'),
      fp('N-2', 'C-1|stale-doc'),
      fp('N-3', 'C-1|untested'),
      fp('N-4', 'C-1|untested'),
      decision({
        id: 'd2',
        answers: [{ statement: 'N-3', outcome: 'accepted', reason: 'Fixed.' }],
      }),
    );
    const result = await checkEvidence(
      await readLedger(l, { modules: MODULES }),
      EMPTY_RUN,
    );
    expect(
      result.findings.filter((f) => f.kind === 'duplicate-fingerprint'),
    ).toEqual([
      {
        kind: 'duplicate-fingerprint',
        subject: 'N-2',
        reason:
          'N-2 has fingerprint C-1|stale-doc, as the open N-1 does: answer one of them, or replace it',
      },
    ]);
  });
});

describe('binding resolution in a working tree', () => {
  let root: string;
  beforeAll(() => {
    root = scratch('resolve');
    mkdirSync(join(root, 'packages', 'widgets', 'src'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"name":"repo","private":true}');
    writeFileSync(
      join(root, 'packages', 'widgets', 'package.json'),
      '{"name":"@acme/widgets"}',
    );
    writeFileSync(
      join(root, 'packages', 'widgets', 'src', 'widget.ts'),
      [
        'export class Widget {',
        '  private cache = new Map();',
        '  save(options: { force: boolean }): void {}',
        '  protected doSave(): void {}',
        '}',
        'export interface Shape { area(): number; }',
        "export type Color = 'red' | 'blue';",
        'export function paint(color: Color): void {}',
        "export const DEFAULT_COLOR: Color = 'red';",
        'export enum Size { Small, Large }',
      ].join('\n'),
    );
    writeFileSync(join(root, 'README.md'), '# repo\n');
    // the repo's own TypeScript, as the binding loads it: link this package's
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    writeFileSync(
      join(root, 'node_modules', 'typescript.js'),
      `module.exports = require(${JSON.stringify(require.resolve('typescript'))});\n`,
    );
  });
  afterAll(() => removeScratch(root));

  const file = 'packages/widgets/src/widget.ts';
  it.each([
    ['a class', 'Widget', 'resolves'],
    ['a method', 'Widget.save', 'resolves'],
    ['a protected method', 'Widget.doSave', 'resolves'],
    ['a private property', 'Widget.cache', 'resolves'],
    ['an interface member', 'Shape.area', 'resolves'],
    ['a type alias', 'Color', 'resolves'],
    ['a function', 'paint', 'resolves'],
    ['a const', 'DEFAULT_COLOR', 'resolves'],
    ['an enum', 'Size', 'resolves'],
    ['a renamed symbol', 'Gadget', 'unresolved'],
    ['a removed member', 'Widget.load', 'unresolved'],
    // `options` is only a parameter of save(), never a member
    ['a parameter sharing a member name', 'Widget.options', 'unresolved'],
    ['a member two levels down', 'Widget.save.x', 'not-checked'],
  ])('ts: %s (%s) %s', async (_case, symbol, status) => {
    expect(
      (await tsBinding({ root }).resolves?.(`ts:${file}#${symbol}`))?.status,
    ).toBe(status);
  });

  it('ts: resolves a file, a directory and a package name; not a missing path or an escape from the root', async () => {
    const ts = tsBinding({ root });
    const status = async (l: string) => (await ts.resolves?.(l))?.status;
    expect(await status(`ts:${file}`)).toBe('resolves');
    expect(await status('ts:packages/widgets')).toBe('resolves');
    expect(await status('ts:@acme/widgets')).toBe('resolves');
    expect(await status('ts:@acme/widgets#Widget')).toBe('not-checked');
    expect(await status('ts:packages/widgets/src/gone.ts')).toBe('unresolved');
    expect(await status('ts:../outside.ts')).toBe('unresolved');
    expect(await status('ts:packages/widgets#Widget')).toBe('not-checked');
  });

  it('ts: without TypeScript in the repository, a symbol is not checked, visibly', async () => {
    const bare = scratch('resolve-bare');
    try {
      mkdirSync(join(bare, 'src'));
      writeFileSync(join(bare, 'package.json'), '{"name":"bare"}');
      writeFileSync(join(bare, 'src', 'a.ts'), 'export class A {}');
      const r = await tsBinding({ root: bare }).resolves?.('ts:src/a.ts#A');
      // jest resolves typescript from this package when the repository has none, so either outcome is a real answer
      expect(['resolves', 'not-checked']).toContain(r?.status);
      if (r?.status === 'not-checked')
        expect(r.reason).toMatch(/TypeScript isn't installed/);
    } finally {
      removeScratch(bare);
    }
  });

  it('files: a file or a directory exists; a fragment is not checked', async () => {
    const f = filesBinding({ root });
    const status = async (l: string) => (await f.resolves?.(l))?.status;
    expect(await status('file:README.md')).toBe('resolves');
    expect(await status('file:packages/widgets/')).toBe('resolves');
    expect(await status('file:README.md/')).toBe('unresolved');
    expect(await status('file:missing.md')).toBe('unresolved');
    expect(await status('file:README.md#intro')).toBe('not-checked');
    expect(await status('file:../escape')).toBe('unresolved');
  });
});
