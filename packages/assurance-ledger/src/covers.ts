/**
 * `@tsyche/assurance-ledger/covers`: the test side of evidence. A test
 * declares the claim ids it covers; a reporter
 * (`@tsyche/assurance-ledger/vitest-reporter`) writes them, with each case's
 * outcome, into a run file that `assurance-ledger evidence` reads.
 *
 * This entry point has no runtime dependencies: not on the ledger, not on
 * vitest. It reads the runner's test context structurally.
 */

import { isObject } from './guards';

/**
 * The key under the test's meta (`task.meta`) where the covered ids are recorded.
 */
export const COVERS_META_KEY = 'covers';

/**
 * A core id (`$defs/id`): letters, digits, `.`, `_` and `-`, starting with a letter or digit; `unknown` is reserved.
 */
export const COVER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Why `id` is not a valid cover id, or undefined if it is.
 */
export function coverIdProblem(id: unknown): string | undefined {
  if (typeof id !== 'string') return `${String(id)} is not a string`;
  if (id === 'unknown') return 'unknown is reserved and never names a claim';
  if (!COVER_ID.test(id))
    return `"${id}" is not an id (letters, digits, ".", "_" and "-", starting with a letter or digit)`;
  return undefined;
}

export interface CreateCoversOptions {
  /**
   * An extra check on each id when the test is defined, such as a project's
   * id grammar or a list of known ids. Return a reason to refuse the id.
   */
  validate?(id: string): string | undefined;
  /**
   * The function that defines a test, for the `covers(ids, name, fn)` form.
   * Default: the global `test` (or `it`), as with vitest's `globals: true`.
   */
  test?: (name: string, fn: (...args: never[]) => unknown) => unknown;
}

type TestFn<Args extends unknown[]> = (...args: Args) => unknown;

/**
 * The test context's task, as far as covers needs it.
 */
interface TaskLike {
  meta: Record<string, unknown>;
}

/**
 *
 */
function taskOf(value: unknown): TaskLike | undefined {
  // vitest 4's context is a function with its properties attached, so functions count too
  if (
    (typeof value !== 'object' || value === null) &&
    typeof value !== 'function'
  )
    return undefined;
  if (!('task' in value)) return undefined;
  const { task } = value;
  if (!isObject(task)) return undefined;
  if (task.meta === undefined) task.meta = {};
  const { meta } = task;
  return isObject(meta) ? { meta } : undefined; // the same object, so writes reach the task
}

export interface Covers {
  /**
   * Wrap a test function: `it('does x', covers('C-1', async () => …))`.
   */
  <Args extends unknown[]>(
    ids: string | readonly string[],
    fn: TestFn<Args>,
  ): (...args: Args) => Promise<void>;
  /**
   * Define the test too: `covers(['C-1', 'C-2'], 'does x', async () => …)`.
   */
  <Args extends unknown[]>(
    ids: string | readonly string[],
    name: string,
    fn: TestFn<Args>,
  ): unknown;
}

/**
 * Build a `covers()` helper, optionally with an extra id check (for example
 * the ids a project knows) and the function that defines tests.
 */
export function createCovers(options: CreateCoversOptions = {}): Covers {
  /**
   *
   */
  function covers<Args extends unknown[]>(
    ids: string | readonly string[],
    fn: TestFn<Args>,
  ): (...args: Args) => Promise<void>;
  function covers<Args extends unknown[]>(
    ids: string | readonly string[],
    name: string,
    fn: TestFn<Args>,
  ): unknown;
  /**
   *
   */
  function covers(
    ids: string | readonly string[],
    nameOrFn: string | TestFn<unknown[]>,
    maybeFn?: TestFn<unknown[]>,
  ): unknown {
    const list: readonly string[] =
      typeof ids === 'string' ? [ids] : Array.isArray(ids) ? ids : [];
    if (typeof ids !== 'string' && !Array.isArray(ids))
      throw new TypeError('covers(): ids must be an id or an array of ids');
    if (list.length === 0) throw new Error('covers(): name at least one id');
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const id of list) {
      const p = coverIdProblem(id) ?? options.validate?.(id);
      if (p) problems.push(p);
      else if (seen.has(id)) problems.push(`${id} is named twice`);
      seen.add(id);
    }
    if (problems.length) throw new Error(`covers(): ${problems.join('; ')}`);
    const name = typeof nameOrFn === 'string' ? nameOrFn : undefined;
    const fn = typeof nameOrFn === 'string' ? maybeFn : nameOrFn;
    if (typeof fn !== 'function')
      throw new TypeError(
        'covers(): the last argument must be the test function',
      );
    const recorded = [...list];

    // Rest parameters keep the wrapper's arity 0, so jest doesn't take it for a done-callback test.
    const wrapped = async (...args: unknown[]): Promise<void> => {
      if (args.length > 0) {
        // it(…) passes the context first; test.for(rows)(…) passes the row first and the context second
        const task = args.map(taskOf).find((t) => t !== undefined);
        if (!task)
          throw new Error(
            'covers(): got no test context, so the covered ids would be lost; use test.for instead of it.each',
          );
        const recordedBefore = task.meta[COVERS_META_KEY];
        const before: unknown[] = Array.isArray(recordedBefore)
          ? recordedBefore
          : [];
        task.meta[COVERS_META_KEY] = [...new Set([...before, ...recorded])];
      }
      await fn(...args);
    };
    // Vitest finds the fixtures a test uses by reading its function's source
    // (`test.extend`); show it the test's own, as vitest's test.for wrapper does.
    Object.defineProperty(wrapped, 'toString', { value: () => fn.toString() });
    if (name === undefined) return wrapped;
    const define: unknown =
      options.test ??
      Reflect.get(globalThis, 'test') ??
      Reflect.get(globalThis, 'it');
    if (typeof define !== 'function') {
      throw new Error(
        "covers(ids, name, fn): no global test function; enable your runner's globals, or use it(name, covers(ids, fn))",
      );
    }
    return define(name, wrapped);
  }
  return covers;
}

/**
 * Declare the claim ids a test covers. Records them on the test's meta
 * (`task.meta.covers`) before the body runs, so a failing test still reports
 * them and a skipped one reports none. Ids are checked when the test is
 * defined: a malformed id throws.
 *
 * ```ts
 * it('totals the line items', covers('BILLING-INV-001', async () => { … }));
 * covers(['BILLING-INV-002', 'BILLING-FEAT-001'], 'rounds half to even', async () => { … });
 * ```
 */
export const covers: Covers = createCovers();
