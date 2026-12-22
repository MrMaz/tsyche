import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  COVERS_META_KEY,
  coverIdProblem,
  covers,
  createCovers,
} from '../covers';
import {
  type CoversRun,
  CoversRunError,
  loadCoversRun,
  loadCoversRuns,
  mergeCoversRuns,
  readCoversRun,
} from '../covers-run';
import AssuranceCoversReporter, {
  coversRunFromModules,
} from '../vitest-reporter';

import { removeScratch, scratch } from './helpers';

/**
 * Call a wrapped test function the way a runner does, with whatever arguments.
 */
const call = (f: unknown, ...args: unknown[]) =>
  (f as (...a: unknown[]) => Promise<void>)(...args);
/**
 * A vitest-like test context.
 */
const ctx = () => ({ task: { meta: {} as Record<string, unknown> } });

describe('covers()', () => {
  it('records the ids on the test meta before the body runs, and then runs the body', async () => {
    const c = ctx();
    let seen: unknown;
    await covers(['C-1', 'C-2'], async (context: ReturnType<typeof ctx>) => {
      seen = context.task.meta[COVERS_META_KEY];
    })(c);
    expect(seen).toEqual(['C-1', 'C-2']);
  });

  it('takes one id', async () => {
    const c = ctx();
    await call(
      covers('C-1', () => undefined),
      c,
    );
    expect(c.task.meta.covers).toEqual(['C-1']);
  });

  it('records the ids even when the body throws', async () => {
    const c = ctx();
    await expect(
      call(
        covers('C-1', () => {
          throw new Error('boom');
        }),
        c,
      ),
    ).rejects.toThrow('boom');
    expect(c.task.meta.covers).toEqual(['C-1']);
  });

  it('finds the context in second place (test.for passes the row first)', async () => {
    const c = ctx();
    const rows: unknown[] = [];
    await call(
      covers('C-1', (row: number) => {
        rows.push(row);
      }),
      7,
      c,
    );
    expect(rows).toEqual([7]);
    expect(c.task.meta.covers).toEqual(['C-1']);
  });

  it('accepts a context that is a function with its properties attached (vitest 4)', async () => {
    const c = Object.assign(() => undefined, {
      task: { meta: {} as Record<string, unknown> },
    });
    await call(
      covers('C-1', () => undefined),
      c,
    );
    expect(c.task.meta.covers).toEqual(['C-1']);
  });

  it('throws rather than lose the covers when arguments come without a context (it.each)', async () => {
    await expect(
      call(
        covers('C-1', () => undefined),
        1,
        2,
      ),
    ).rejects.toThrow(/use test.for/);
  });

  it('runs the body and records nothing when called with no arguments (jest), with arity 0', async () => {
    let ran = false;
    const fn = covers('C-1', () => {
      ran = true;
    });
    expect(fn.length).toBe(0);
    await fn();
    expect(ran).toBe(true);
  });

  it('keeps ids recorded earlier on the same test, without duplicates', async () => {
    const c = ctx();
    c.task.meta.covers = ['C-0', 'C-1'];
    await call(
      covers(['C-1', 'C-2'], () => undefined),
      c,
    );
    expect(c.task.meta.covers).toEqual(['C-0', 'C-1', 'C-2']);
  });

  it('checks the id format when the test is defined', () => {
    expect(() => covers('bad id', () => undefined)).toThrow(/not an id/);
    expect(() => covers('-x', () => undefined)).toThrow(/not an id/);
    expect(() => covers('unknown', () => undefined)).toThrow(/reserved/);
    expect(() => covers([], () => undefined)).toThrow(/at least one id/);
    expect(() => covers(['C-1', 'C-1'], () => undefined)).toThrow(
      /named twice/,
    );
    expect(() => covers(42 as never, () => undefined)).toThrow(/ids must be/);
    expect(() => covers('C-1', 'name' as never)).toThrow(/test function/);
    expect(coverIdProblem('REPOSITORY-SEC-001')).toBeUndefined();
    expect(coverIdProblem('a.b_c-1')).toBeUndefined();
  });

  it('applies an extra validate rule from createCovers', () => {
    const strict = createCovers({
      validate: (id) =>
        /^[A-Z]+-(SEC|INV|FEAT|OVR)-\d{3}$/.test(id)
          ? undefined
          : `${id} is not a project id`,
    });
    expect(() => strict('c1', () => undefined)).toThrow(
      /c1 is not a project id/,
    );
    expect(() => strict('REPOSITORY-SEC-001', () => undefined)).not.toThrow();
  });

  it('defines the test with the three-argument form', async () => {
    const defined: { name: string; fn: (...a: never[]) => unknown }[] = [];
    const c3 = createCovers({ test: (name, fn) => defined.push({ name, fn }) });
    c3(['C-1'], 'does a thing', async () => undefined);
    expect(defined.map((d) => d.name)).toEqual(['does a thing']);
    const c = ctx();
    await (defined[0].fn as (x: unknown) => Promise<void>)(c);
    expect(c.task.meta.covers).toEqual(['C-1']);
  });

  it('the three-argument form refuses without a test function', () => {
    const g = globalThis as Record<string, unknown>;
    const saved = { test: g.test, it: g.it };
    try {
      g.test = undefined;
      g.it = undefined;
      expect(() => covers('C-1', 'x', () => undefined)).toThrow(
        /no global test function/,
      );
    } finally {
      g.test = saved.test;
      g.it = saved.it;
    }
  });
});

const run = (
  cases: CoversRun['cases'],
  runId = 'r1',
  time = '2026-01-01T00:00:00.000Z',
): CoversRun => ({ runId, time, cases });

describe('covers run files', () => {
  let tmp: string;
  beforeAll(() => {
    tmp = scratch('covers-run');
  });
  afterAll(() => removeScratch(tmp));

  it('validates a run against the schema', () => {
    expect(
      readCoversRun(
        run([
          { file: 'a.spec.ts', name: 'x', covers: ['C-1'], outcome: 'passed' },
        ]),
      ).errors,
    ).toEqual([]);
    const bad = readCoversRun({
      runId: 'r',
      time: 'yesterday',
      cases: [
        { file: 'a', name: 'x', covers: ['bad id'], outcome: 'ok', extra: 1 },
      ],
    });
    expect(bad.run).toBeUndefined();
    const text = bad.errors.join('\n');
    for (const where of [
      '/time',
      '/cases/0 must NOT have additional',
      '/cases/0/covers/0',
      '/cases/0/outcome',
    ])
      expect(text).toContain(where);
    expect(
      readCoversRun({
        runId: 'r',
        time: '2026-01-01T00:00:00Z',
        cases: [],
        projects: {},
      }).errors.length,
    ).toBeGreaterThan(0);
  });

  it('loads a file, refusing one that is not I-JSON or not a run', () => {
    const good = join(tmp, 'good.json');
    writeFileSync(good, JSON.stringify(run([])));
    expect(loadCoversRun(good).runId).toBe('r1');
    const dup = join(tmp, 'dup.json');
    writeFileSync(
      dup,
      '{"runId":"a","runId":"b","time":"2026-01-01T00:00:00Z","cases":[]}',
    );
    expect(() => loadCoversRun(dup)).toThrow(CoversRunError);
    expect(() => loadCoversRun(join(tmp, 'missing.json'))).toThrow(
      /cannot read/,
    );
    const notRun = join(tmp, 'not-run.json');
    writeFileSync(notRun, '{"cases":[]}');
    expect(() => loadCoversRun(notRun)).toThrow(/not a covers run/);
  });

  it('merges shards deterministically, whatever their order', () => {
    const a = run(
      [
        {
          file: 'b.spec.ts',
          name: 'two',
          covers: ['C-2', 'C-1'],
          outcome: 'passed',
        },
        { file: 'a.spec.ts', name: 'one', covers: ['C-1'], outcome: 'failed' },
      ],
      'r1',
      '2026-01-01T00:00:00.000Z',
    );
    const b = run(
      [
        {
          file: 'a.spec.ts',
          name: 'zero',
          covers: [],
          outcome: 'skipped',
          project: 'e2e',
        },
      ],
      'r1',
      '2026-01-01T00:05:00.000Z',
    );
    const ab = mergeCoversRuns([a, b]);
    expect(JSON.stringify(mergeCoversRuns([b, a]))).toBe(JSON.stringify(ab));
    expect(ab.time).toBe('2026-01-01T00:05:00.000Z');
    expect(ab.cases.map((c) => `${c.file}:${c.name}`)).toEqual([
      'a.spec.ts:one',
      'a.spec.ts:zero',
      'b.spec.ts:two',
    ]);
    expect(ab.cases[2].covers).toEqual(['C-1', 'C-2']);
    // a part given twice adds nothing
    expect(mergeCoversRuns([a, b, a])).toEqual(ab);
  });

  it('keeps both results of a case that differs between parts, so a failure is never hidden', () => {
    const pass = run([
      { file: 'a.spec.ts', name: 'x', covers: ['C-1'], outcome: 'passed' },
    ]);
    const fail = run([
      { file: 'a.spec.ts', name: 'x', covers: ['C-1'], outcome: 'failed' },
    ]);
    expect(mergeCoversRuns([pass, fail]).cases.map((c) => c.outcome)).toEqual([
      'failed',
      'passed',
    ]);
  });

  it('refuses to merge files from different runs', () => {
    expect(() => mergeCoversRuns([run([], 'r1'), run([], 'r2')])).toThrow(
      /different runs \(r1, r2\)/,
    );
    expect(() => mergeCoversRuns([])).toThrow(/no run/);
  });

  it('loads and merges several files', () => {
    const p1 = join(tmp, 'p1.json');
    const p2 = join(tmp, 'p2.json');
    writeFileSync(
      p1,
      JSON.stringify(
        run([{ file: 'a', name: 'x', covers: ['C-1'], outcome: 'passed' }]),
      ),
    );
    writeFileSync(
      p2,
      JSON.stringify(
        run([{ file: 'b', name: 'y', covers: ['C-2'], outcome: 'passed' }]),
      ),
    );
    expect(loadCoversRuns([p1, p2]).cases).toHaveLength(2);
  });
});

describe('vitest reporter', () => {
  const testCase = (
    fullName: string,
    state: string,
    meta: Record<string, unknown> = {},
  ) => ({
    type: 'test' as const,
    fullName,
    meta: () => meta,
    result: () => ({ state }),
  });
  const mod = (
    moduleId: string,
    tests: ReturnType<typeof testCase>[],
    project?: string,
  ) => ({
    moduleId,
    ...(project !== undefined ? { project: { name: project } } : {}),
    children: { allTests: () => tests },
  });

  it('builds a run from test modules: relative POSIX file, full name, sorted covers, outcome', () => {
    const r = coversRunFromModules(
      [
        mod(
          '/repo/pkg/b.spec.ts',
          [testCase('s > b', 'failed', { covers: ['C-2', 'C-1', 'C-2'] })],
          'e2e',
        ),
        mod(
          '/repo/pkg/a.spec.ts',
          [
            testCase('s > a', 'passed', { covers: ['C-1'] }),
            testCase('s > p', 'pending', { covers: ['C-3'] }),
            testCase('s > n', 'passed'),
          ],
          '',
        ),
      ],
      '/repo',
      'r1',
      '2026-01-01T00:00:00.000Z',
    );
    expect(readCoversRun(r).errors).toEqual([]);
    expect(r.cases).toEqual([
      {
        file: 'pkg/a.spec.ts',
        name: 's > a',
        covers: ['C-1'],
        outcome: 'passed',
      },
      { file: 'pkg/a.spec.ts', name: 's > n', covers: [], outcome: 'passed' },
      { file: 'pkg/a.spec.ts', name: 's > p', covers: [], outcome: 'skipped' },
      {
        file: 'pkg/b.spec.ts',
        name: 's > b',
        project: 'e2e',
        covers: ['C-1', 'C-2'],
        outcome: 'failed',
      },
    ]);
  });

  it('writes the run file named by its options, with the run id from the environment otherwise', () => {
    const tmp = scratch('reporter');
    try {
      const reporter = new AssuranceCoversReporter({
        outputFile: 'out/run.json',
        root: tmp,
        runId: 'given',
      });
      reporter.onInit({ config: { root: '/elsewhere' } });
      reporter.onTestRunEnd([
        mod(join(tmp, 'x.spec.ts'), [
          testCase('x', 'passed', { covers: ['C-1'] }),
        ]),
      ]);
      const written = JSON.parse(
        readFileSync(join(tmp, 'out', 'run.json'), 'utf8'),
      );
      expect(written).toMatchObject({
        runId: 'given',
        cases: [{ file: 'x.spec.ts', covers: ['C-1'] }],
      });

      const saved = { ...process.env };
      try {
        process.env.ASSURANCE_RUN_ID = 'from-env';
        process.env.ASSURANCE_COVERS_FILE = 'env.json';
        const r2 = new AssuranceCoversReporter();
        r2.onInit({ config: { root: tmp } });
        r2.onTestRunEnd([]);
        expect(
          JSON.parse(readFileSync(join(tmp, 'env.json'), 'utf8')),
        ).toMatchObject({ runId: 'from-env', cases: [] });
      } finally {
        process.env = saved;
      }
    } finally {
      removeScratch(tmp);
    }
  });

  // End to end with the real runner and the built package; a missing build or runner fails.
  const DIST = join(__dirname, '..', '..', 'dist');
  const VITEST = join(__dirname, '..', '..', 'node_modules', '.bin', 'vitest');
  it('works with vitest: it, test.for, the three-argument form, failing and skipped cases', () => {
    expect(existsSync(join(DIST, 'covers.mjs')) && existsSync(VITEST)).toBe(
      true,
    );
    const tmp = scratch('vitest-e2e');
    try {
      writeFileSync(
        join(tmp, 'a.spec.mjs'),
        `import { covers } from ${JSON.stringify(join(DIST, 'covers.mjs'))};
import { describe, it, test, expect } from 'vitest';
describe('suite', () => {
  it('passes', covers('C-1', async () => { expect(1).toBe(1); }));
  it('fails', covers(['C-2', 'C-1'], async () => { expect(1).toBe(2); }));
  it.skip('skipped', covers('C-3', async () => {}));
  test.for([1, 2])('row %i', covers('C-4', async (n) => { expect(n).toBeGreaterThan(0); }));
  covers('C-5', 'three-arg form', async () => {});
});
const withDb = test.extend({ db: async ({}, use) => { await use('the-db'); } });
describe('fixtures', () => {
  withDb('a fixture', covers('C-6', async ({ db }) => { expect(db).toBe('the-db'); }));
  withDb.for([1])('a fixture in test.for %i', covers('C-6', async (n, { db }) => { expect([n, db]).toEqual([1, 'the-db']); }));
});
`,
      );
      writeFileSync(
        join(tmp, 'vitest.config.mjs'),
        `export default { test: { globals: true, include: ['*.spec.mjs'], reporters: [[${JSON.stringify(join(DIST, 'vitest-reporter.mjs'))}, { outputFile: 'out/run.json' }]] } };\n`,
      );
      mkdirSync(join(tmp, 'out'), { recursive: true });
      const r = spawnSync(VITEST, ['run', '--root', tmp], {
        cwd: tmp,
        encoding: 'utf8',
        env: { ...process.env, ASSURANCE_RUN_ID: 'shard-run' },
      });
      expect(r.status).toBe(1); // one test fails
      const out = JSON.parse(
        readFileSync(join(tmp, 'out', 'run.json'), 'utf8'),
      ) as CoversRun;
      expect(readCoversRun(out).errors).toEqual([]);
      expect(out.runId).toBe('shard-run');
      expect(out.cases.map((c) => [c.name, c.covers, c.outcome])).toEqual([
        ['fixtures > a fixture', ['C-6'], 'passed'],
        ['fixtures > a fixture in test.for 1', ['C-6'], 'passed'],
        ['suite > fails', ['C-1', 'C-2'], 'failed'],
        ['suite > passes', ['C-1'], 'passed'],
        ['suite > row 1', ['C-4'], 'passed'],
        ['suite > row 2', ['C-4'], 'passed'],
        ['suite > skipped', [], 'skipped'],
        ['suite > three-arg form', ['C-5'], 'passed'],
      ]);
    } finally {
      removeScratch(tmp);
    }
  }, 60000);
});
