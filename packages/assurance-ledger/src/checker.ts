import { changeDigest, digest, heads } from './digest';
import { idOf, isObject } from './guards';
import { ijsonIssuesOf } from './json';
import { mirrors } from './mirrors';
import {
  type AssuranceModule,
  type ModuleRegistry,
  toRegistry,
} from './modules';
import { type LedgerView, readLedger } from './reader';
import { validateRecord } from './schema';
import type {
  CheckerInputs,
  CheckerResult,
  Failure,
  Head,
  UncheckedLedger,
} from './types';

/**
 * A problem found while loading a ledger (duplicate member names, bad file names...).
 */
export interface LoadIssue {
  reason: string;
  /**
   * The record's id, when known.
   */
  record?: string;
  /**
   * The record's position, when known.
   */
  index?: number;
  /**
   * The file concerned, when stored as files.
   */
  file?: string;
}

/**
 * The base: a whole ledger, or its records (namespace and version then taken from the current ledger).
 */
export type BaseInput =
  | readonly unknown[]
  | Pick<UncheckedLedger, 'assuranceLedger' | 'namespace' | 'records'>;

export interface CheckOptions {
  /**
   * The ledger before the change. Omit, with no `expectedHead`, to check the whole ledger as one change from empty.
   */
  base?: BaseInput;
  /**
   * A head recorded outside the ledger, given instead of a base (core §6).
   */
  expectedHead?: Head;
  /**
   * Module implementations: bindings and proof schemes.
   */
  modules?: ModuleRegistry | Iterable<AssuranceModule>;
  /**
   * The outside state mirrors are read from: its digest, or a name (core §5, §6).
   */
  outsideState?: string;
  /**
   * Problems the loader found; each is an invariant 1 failure.
   */
  issues?: LoadIssue[];
}

export interface CheckOutcome {
  result: CheckerResult;
  /**
   * The ledger as read, for building a brief or a report.
   */
  view: LedgerView;
  /**
   * The records the change adds, valid or not.
   */
  change: unknown[];
}

const NAME = /^[a-z][a-z0-9-]*$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Check a ledger against a base or expected head (core §6). Returns the
 * checker result (validating against `$defs/checkerResult`) and the view.
 */
export async function checkLedger(
  ledger: UncheckedLedger,
  options: CheckOptions = {},
): Promise<CheckOutcome> {
  const registry = toRegistry(options.modules);
  const failures: Failure[] = [];
  const fail = (invariant: 1 | 2 | 3 | 4, reason: string, record?: string) =>
    failures.push(
      record !== undefined && REF.test(record)
        ? { invariant, reason, record }
        : { invariant, reason },
    );

  // the ledger itself, loader problems and I-JSON (the reader validates records against the schema)
  failures.push(...formFailures(ledger, options.issues, { schema: false }));
  const given: readonly unknown[] = Array.isArray(ledger.records)
    ? ledger.records
    : [];
  // digest what is left: a non-finite number has no JSON form, so it is read as null
  const records = given.map(toJsonValue);
  const current = {
    assuranceLedger: String(ledger.assuranceLedger),
    namespace: String(ledger.namespace),
    records,
  };
  const allHeads = heads(current);
  const head = allHeads[allHeads.length - 1];

  // the base
  const inputs: CheckerInputs = { head };
  let isNew: (index: number) => boolean = () => true;
  if (options.expectedHead !== undefined) {
    inputs.expectedHead = options.expectedHead;
    const k = allHeads.indexOf(options.expectedHead);
    if (k < 0) {
      fail(
        1,
        `no point in the ledger has the expected head ${options.expectedHead}; records before it were changed, removed or reordered, or the ledger was truncated`,
      );
    } else {
      inputs.baseHead = options.expectedHead;
      isNew = (i) => i >= k;
    }
  } else if (options.base !== undefined) {
    const { base } = options;
    const given = 'records' in base ? base : { records: base };
    const baseLedger = {
      assuranceLedger: String(given.assuranceLedger ?? current.assuranceLedger),
      namespace: String(given.namespace ?? current.namespace),
      records: (Array.isArray(given.records) ? given.records : []).map(
        toJsonValue,
      ),
    };
    const baseHeads = heads(baseLedger);
    inputs.baseHead = baseHeads[baseHeads.length - 1];
    if (baseLedger.namespace !== current.namespace)
      fail(
        1,
        `the namespace changed from ${baseLedger.namespace} to ${current.namespace}; it never changes`,
      );
    if (baseLedger.assuranceLedger !== current.assuranceLedger)
      fail(
        1,
        `assuranceLedger changed from ${baseLedger.assuranceLedger} to ${current.assuranceLedger}`,
      );
    isNew = compareBase(baseLedger.records, records, fail);
  } else {
    inputs.baseHead = allHeads[0];
  }
  const change = records.filter((_, i) => isNew(i));
  inputs.change = changeDigest(change);
  if (options.outsideState !== undefined && options.outsideState !== '')
    inputs.outsideState = options.outsideState;

  // invariants 1–4 in ledger order
  const view = await readLedger(current, { modules: registry, isNew });
  failures.push(...view.failures);

  // every module required at any position in the ledger
  const missing = moduleFailures(view, registry);

  const result: CheckerResult = {
    pass: false,
    inputs,
    failures: [...missing, ...dedupe(failures)],
    mirrors: await mirrors(view, registry, options.outsideState),
  };
  result.pass = result.failures.length === 0;
  return { result, view, change };
}

/**
 * `id@version` of every module required anywhere in the ledger that the registry lacks.
 */
export function missingModules(
  view: LedgerView,
  modules?: ModuleRegistry | Iterable<AssuranceModule>,
): string[] {
  const registry = toRegistry(modules);
  return [...view.modulesNeeded].filter((ref) => {
    const at = ref.indexOf('@');
    return !registry.get(ref.slice(0, at), ref.slice(at + 1));
  });
}

/**
 * A failure for each of {@link missingModules}: what they would check is unchecked.
 */
export function moduleFailures(
  view: LedgerView,
  modules?: ModuleRegistry | Iterable<AssuranceModule>,
): Failure[] {
  return missingModules(view, modules).map((ref) => ({
    module: ref,
    reason: `the checker lacks required module ${ref}`,
  }));
}

/**
 * Invariant 1 problems visible without reading the ledger in order: the
 * ledger's version and namespace, problems the loader found, I-JSON, and
 * (unless `schema: false`) records that don't validate against the schema.
 * What `brief` and `head` report before they use a ledger.
 */
export function formFailures(
  ledger: UncheckedLedger,
  issues: LoadIssue[] = [],
  options: { schema?: boolean } = {},
): Failure[] {
  const out: Failure[] = [];
  const fail = (reason: string, record?: string) =>
    out.push(
      record !== undefined && REF.test(record)
        ? { invariant: 1, reason, record }
        : { invariant: 1, reason },
    );
  if (ledger.assuranceLedger !== '0.1')
    fail(
      `assuranceLedger is ${JSON.stringify(ledger.assuranceLedger)}; this checker implements 0.1`,
    );
  if (typeof ledger.namespace !== 'string' || !NAME.test(ledger.namespace))
    fail(`namespace ${JSON.stringify(ledger.namespace)} is not a valid name`);
  if (!Array.isArray(ledger.records)) fail('records is not an array');
  for (const issue of issues) {
    const where = issue.file
      ? ` (${issue.file})`
      : issue.index !== undefined
        ? ` (record ${issue.index})`
        : '';
    fail(`${issue.reason}${where}`, issue.record);
  }
  const records: readonly unknown[] = Array.isArray(ledger.records)
    ? ledger.records
    : [];
  records.forEach((r, i) => {
    const id = idOf(r);
    for (const issue of ijsonIssuesOf(r))
      fail(`record ${i} is not I-JSON: ${issue.pointer} ${issue.reason}`, id);
    if (options.schema !== false) {
      const v = validateRecord(r);
      if (!v.valid)
        fail(
          `record ${i} does not validate against the schema: ${v.errors.slice(0, 5).join('; ')}`,
          id,
        );
    }
  });
  return out;
}

/**
 * Check a ledger (core §6) and return only the checker result.
 */
export async function check(
  ledger: UncheckedLedger,
  options: CheckOptions = {},
): Promise<CheckerResult> {
  return (await checkLedger(ledger, options)).result;
}

/**
 * Invariant 1's base rule: no base record is missing or altered, the base
 * keeps its order, and new records come after it. Returns which current
 * records the change adds.
 */
function compareBase(
  base: readonly unknown[],
  records: readonly unknown[],
  fail: (inv: 1, reason: string, record?: string) => void,
): (index: number) => boolean {
  const currentDigests = records.map((r) => digest(r));
  const baseDigests = base.map((r) => digest(r));
  const prefixKept =
    base.length <= records.length &&
    baseDigests.every((d, i) => currentDigests[i] === d);
  if (prefixKept) return (i) => i >= base.length;

  const position = new Map<string, number>();
  currentDigests.forEach((d, i) => {
    if (!position.has(d)) position.set(d, i);
  });
  const found: number[] = [];
  base.forEach((r, i) => {
    const at = position.get(baseDigests[i]);
    if (at !== undefined) {
      found.push(at);
      return;
    }
    const id = idOf(r);
    const what = `base record ${i}${id !== undefined ? ` (${id})` : ''}`;
    if (id !== undefined && records.some((c) => idOf(c) === id))
      fail(1, `${what} was altered`, id);
    else if (id === undefined && i < records.length)
      fail(1, `${what} was altered or removed`); // it has no id to look for
    else if (i >= records.length)
      fail(1, `${what} is missing; the ledger was truncated`, id);
    else fail(1, `${what} is missing`, id);
  });
  const inOrder =
    found.every((at, k) => at === k) && found.length === base.length;
  if (!inOrder && found.length === base.length) {
    fail(
      1,
      'the base records are not in their original order, or new records were inserted among them',
    );
  } else if (!inOrder && found.some((at, k) => k > 0 && at < found[k - 1])) {
    fail(1, 'the remaining base records are not in their original order');
  }
  const baseSet = new Set(baseDigests);
  return (i) => !baseSet.has(currentDigests[i]);
}

/**
 * A copy with non-finite numbers as null and non-JSON values dropped, as JSON.stringify would.
 */
function toJsonValue(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol')
        continue;
      Object.defineProperty(out, k, {
        value: toJsonValue(v),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

/**
 *
 */
function dedupe(failures: Failure[]): Failure[] {
  const seen = new Set<string>();
  return failures.filter((f) => {
    const key = `${f.invariant}|${f.record ?? ''}|${f.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
