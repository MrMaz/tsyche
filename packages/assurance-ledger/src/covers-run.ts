import { readFileSync } from 'node:fs';

import { errorMessage } from './guards';
import { parseJsonDetailed } from './json';
import { validateCoversRun } from './schemas-extra';

export type CaseOutcome = 'passed' | 'failed' | 'skipped';

/**
 * One test case of a run (`schema/covers-run.schema.json#/$defs/case`).
 */
export interface CoversCase {
  /**
   * The test file, relative to the run's root, with `/` separators.
   */
  file: string;
  /**
   * The case's full name.
   */
  name: string;
  /**
   * The runner's project, if it names one.
   */
  project?: string;
  /**
   * The claim ids (or open proposal ids) the case covers.
   */
  covers: string[];
  outcome: CaseOutcome;
}

/**
 * A run file (`schema/covers-run.schema.json`).
 */
export interface CoversRun {
  runId: string;
  /**
   * When the run ended, ISO 8601.
   */
  time: string;
  cases: CoversCase[];
}

/**
 * A case named in a result: where it is and what it is called.
 */
export interface CaseRef {
  file: string;
  name: string;
  project?: string;
}

/**
 * Thrown when a run file can't be read or merged.
 */
export class CoversRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoversRunError';
  }
}

/**
 * Check a parsed run file against the schema. Returns the run, or the
 * problems that make it untrustworthy (a run that doesn't validate is never
 * read in part: covers would silently vanish).
 */
export function readCoversRun(value: unknown): {
  run?: CoversRun;
  errors: string[];
} {
  const v = validateCoversRun(value);
  if (!v.valid)
    return { errors: v.errors.map((e) => `not a covers run: ${e}`) };
  return { run: v.value, errors: [] };
}

/**
 * Read and validate a run file from disk. Throws {@link CoversRunError}.
 */
export function loadCoversRun(path: string): CoversRun {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new CoversRunError(`${path}: cannot read: ${errorMessage(e)}`);
  }
  let parsed;
  try {
    parsed = parseJsonDetailed(text);
  } catch (e) {
    throw new CoversRunError(`${path}: ${errorMessage(e)}`);
  }
  if (parsed.issues.length)
    throw new CoversRunError(
      `${path}: not I-JSON: ${parsed.issues.map((i) => `${i.pointer || '/'} ${i.reason}`).join('; ')}`,
    );
  const { run, errors } = readCoversRun(parsed.value);
  if (!run) throw new CoversRunError(`${path}: ${errors.join('; ')}`);
  return run;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A case's sort key: file, name, project, outcome, covers.
 */
export function compareCases(a: CoversCase, b: CoversCase): number {
  return (
    cmp(a.file, b.file) ||
    cmp(a.name, b.name) ||
    cmp(a.project ?? '', b.project ?? '') ||
    cmp(a.outcome, b.outcome) ||
    cmp(a.covers.join('\n'), b.covers.join('\n'))
  );
}

/**
 * A run in canonical form: cases sorted, each case's covers sorted. Deterministic.
 */
export function normalizeCoversRun(run: CoversRun): CoversRun {
  const cases = run.cases
    .map((c) => ({ ...c, covers: [...new Set(c.covers)].sort(cmp) }))
    .sort(compareCases);
  return { runId: run.runId, time: run.time, cases };
}

/**
 * Merge the partial files of one run (shards, or projects run separately)
 * into one, deterministically: the same parts in any order give the same
 * result. Every part must have the same `runId`; files from different runs
 * are refused, so stale results are never mixed in. `time` is the latest
 * part's. Cases are concatenated and sorted; an exact duplicate (the same
 * file, name, project, outcome and covers, as when a part is given twice) is
 * kept once. The same case with different results in two parts is kept
 * twice, so a failure is never hidden by a pass.
 */
export function mergeCoversRuns(runs: readonly CoversRun[]): CoversRun {
  if (!runs.length) throw new CoversRunError('no run to merge');
  const ids = [...new Set(runs.map((r) => r.runId))];
  if (ids.length > 1)
    throw new CoversRunError(
      `the run files come from different runs (${ids.sort(cmp).join(', ')}); give every shard and project of a run the same run id`,
    );
  const unique = new Map<string, CoversCase>();
  for (const run of runs) {
    for (const c of normalizeCoversRun(run).cases) {
      const key = JSON.stringify([
        c.file,
        c.name,
        c.project ?? null,
        c.outcome,
        c.covers,
      ]);
      if (!unique.has(key)) unique.set(key, c);
    }
  }
  const time = runs
    .map((r) => r.time)
    .sort((a, b) => Date.parse(a) - Date.parse(b) || cmp(a, b))[
    runs.length - 1
  ];
  return {
    runId: ids[0],
    time,
    cases: [...unique.values()].sort(compareCases),
  };
}

/**
 * Load and merge run files. Throws {@link CoversRunError}.
 */
export function loadCoversRuns(paths: readonly string[]): CoversRun {
  return mergeCoversRuns(paths.map(loadCoversRun));
}
