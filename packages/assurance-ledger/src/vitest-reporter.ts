/**
 * `@tsyche/assurance-ledger/vitest-reporter`: a vitest reporter that writes a
 * covers run file (`schema/covers-run.schema.json`): every test case, its
 * outcome, and the ids it recorded with `covers()`.
 *
 * ```ts
 * // vitest.config.ts
 * reporters: ['default', ['@tsyche/assurance-ledger/vitest-reporter', { outputFile: '.assurance/runs/unit.json' }]]
 * ```
 *
 * Options (each falls back to an environment variable, then a default):
 * - `outputFile` / `ASSURANCE_COVERS_FILE`: default `assurance-covers.json` under the root;
 * - `runId` / `ASSURANCE_RUN_ID`: default a random UUID. Give every shard
 *   and project of one run the same id, so their files can be merged;
 * - `root`: what `file` is relative to; default vitest's root.
 *
 * It imports nothing from vitest at runtime, and nothing from the ledger.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import { COVERS_META_KEY } from './covers';
import type { CaseOutcome, CoversCase, CoversRun } from './covers-run';

export interface CoversReporterOptions {
  /**
   * Where the run file is written, relative to the root. It wins over
   * `ASSURANCE_COVERS_FILE`, so leave it unset under `evidence --exec`.
   * Default: `assurance-covers.json`.
   */
  outputFile?: string;
  /**
   * The run's id. It wins over `ASSURANCE_RUN_ID`. Default: a random UUID.
   */
  runId?: string;
  /**
   * What each case's `file` is relative to. Default: vitest's root.
   */
  root?: string;
}

/**
 * The parts of vitest's reported tasks this reporter reads (vitest ≥ 3.2).
 */
interface TestCaseLike {
  type: 'test';
  fullName: string;
  meta(): Record<string, unknown>;
  result(): { state: string };
}
interface TestModuleLike {
  moduleId: string;
  project?: { name?: string };
  children: { allTests(): Iterable<TestCaseLike> };
}

const outcomeOf = (state: string): CaseOutcome =>
  state === 'passed' ? 'passed' : state === 'failed' ? 'failed' : 'skipped';

/**
 * Build the run from vitest's test modules. Exported for tests and for other reporters.
 */
export function coversRunFromModules(
  testModules: readonly TestModuleLike[],
  root: string,
  runId: string,
  time: string,
): CoversRun {
  const cases: CoversCase[] = [];
  for (const m of testModules) {
    const rel = relative(root, m.moduleId);
    const file = (isAbsolute(rel) ? m.moduleId : rel).split(sep).join('/');
    const project = m.project?.name || undefined;
    for (const t of m.children.allTests()) {
      const recorded = t.meta()?.[COVERS_META_KEY];
      const ids = Array.isArray(recorded)
        ? recorded.filter((x): x is string => typeof x === 'string')
        : [];
      const outcome = outcomeOf(t.result().state);
      cases.push({
        file,
        name: t.fullName,
        ...(project ? { project } : {}),
        // a skipped case gives no result, whatever it recorded
        covers: outcome === 'skipped' ? [] : [...new Set(ids)].sort(),
        outcome,
      });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  cases.sort(
    (a, b) =>
      cmp(a.file, b.file) ||
      cmp(a.name, b.name) ||
      cmp(a.project ?? '', b.project ?? '') ||
      cmp(a.outcome, b.outcome),
  );
  return { runId, time, cases };
}

/**
 * The vitest reporter: when the run ends, it writes one covers run file with every test case.
 */
export default class AssuranceCoversReporter {
  private root: string;
  private readonly options: CoversReporterOptions;

  constructor(options: CoversReporterOptions = {}) {
    this.options = options;
    this.root = options.root ?? process.cwd();
  }

  onInit(vitest: { config?: { root?: string } }): void {
    if (!this.options.root && vitest?.config?.root)
      this.root = vitest.config.root;
  }

  onTestRunEnd(testModules: readonly TestModuleLike[]): void {
    const runId =
      this.options.runId ?? process.env.ASSURANCE_RUN_ID ?? randomUUID();
    const out = resolve(
      this.root,
      this.options.outputFile ??
        process.env.ASSURANCE_COVERS_FILE ??
        'assurance-covers.json',
    );
    const run = coversRunFromModules(
      testModules,
      this.root,
      runId,
      new Date().toISOString(),
    );
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(run, null, 2)}\n`);
  }
}
