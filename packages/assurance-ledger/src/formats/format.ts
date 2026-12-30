import type { ExportedView } from '../export-view';
import { isObject } from '../guards';
import type { Digest, Locator } from '../types';

/**
 * Thrown to refuse an export or import, with a message for the user. Nothing has been written.
 */
export class FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormatError';
  }
}

/**
 * A text file in a format's tree. `path` is relative to the tree's root, with `/` separators.
 */
export interface FormatFile {
  path: string;
  text: string;
}

/**
 * One thing in an outside tree that could become a proposal.
 */
export interface FormatItem {
  /**
   * Its stable id in the tree; recorded as `origin.key`. An item whose key
   * has unprintable characters is not imported.
   */
  key: string;
  /**
   * The file it was read from.
   */
  path: string;
  /**
   * Digest of what it says, recorded as `origin.digest`. Cover everything that
   * could change what a statement drafted from it should say, being retired
   * included; leave out the rest, such as review dates. Define it exactly, and
   * don't change it: records keep these digests. If it must change, change
   * the format's `digestVersion`.
   */
  digest: Digest;
  title?: string;
  /**
   * The sentence proposed as the claim's text, if the item has one.
   */
  text?: string;
  /**
   * Whether it is no longer current there.
   */
  retired?: true;
  /**
   * The claim it was exported from, if it says it was.
   */
  exported?: { namespace: string; claim: string };
  /**
   * What a reviewer should know, such as who reviewed it there. Context only: none of it is an acceptance.
   */
  notes?: string[];
}

export interface FormatProblem {
  path: string;
  reason: string;
}

export interface FormatImport {
  items: FormatItem[];
  /**
   * Files that should have held an item and couldn't be read as one.
   */
  problems: FormatProblem[];
}

/**
 * Converts between a ledger and another format. A format only converts: it is
 * given text and returns text. The caller reads and writes the files, and what
 * is imported only ever becomes a draft.
 *
 * A format is an adapter (core §9), but no ledger needs to require it, and
 * `check` doesn't use any.
 */
export interface FormatModule {
  /**
   * What `--format` names, such as `okf`.
   */
  id: string;
  /**
   * The version of the format it reads and writes, such as `0.3`.
   */
  version: string;
  /**
   * Which definition of {@link FormatItem.digest} it uses, recorded with each
   * import. Digests made under different definitions can't be compared.
   */
  digestVersion?: number;
  /**
   * The ledger as files. MUST be deterministic. `previous` holds the files
   * the last export wrote, as they are now, by path; those not returned again
   * are deleted. `view.claims` holds only the claims to export, without their
   * subjects if those are left out; the rest of the view isn't narrowed. A
   * `dependsOn` may name a claim that isn't there. `view.narrowed` says what
   * was left out; the export should say so.
   */
  export?(
    view: ExportedView,
    previous: ReadonlyMap<string, string>,
  ): FormatFile[];
  /**
   * The items in a tree.
   */
  import?(files: readonly FormatFile[]): FormatImport;
  /**
   * Whether `import` wants a file, by its path. Default: every file.
   */
  accepts?(path: string): boolean;
  /**
   * The locator of an item's file, for a claim's `mirror`; `path` is relative
   * to the repository root. Undefined when that file can't be one. Without
   * this function, no item can.
   */
  mirrorLocator?(path: string): Locator | undefined;
}

/**
 * What stops a value from being a format, or undefined if it is one.
 */
export function formatProblem(f: unknown): string | undefined {
  if (!isObject(f)) return ' is not an object';
  if (typeof f.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(f.id))
    return ': id must be a format id such as okf';
  if (typeof f.version !== 'string' || !f.version)
    return ` (${f.id}): version must be a version such as 0.3`;
  for (const name of ['export', 'import', 'accepts', 'mirrorLocator'])
    if (f[name] !== undefined && typeof f[name] !== 'function')
      return ` (${f.id}): ${name} must be a function`;
  if (f.digestVersion !== undefined && typeof f.digestVersion !== 'number')
    return ` (${f.id}): digestVersion must be a number`;
  if (f.export === undefined && f.import === undefined)
    return ` (${f.id}): a format needs an export or an import function`;
  return undefined;
}

/**
 * Whether a value is a format: {@link formatProblem} finds nothing wrong with it.
 */
export function isFormat(f: unknown): f is FormatModule {
  return formatProblem(f) === undefined;
}
