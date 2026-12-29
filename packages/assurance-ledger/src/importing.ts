import {
  AuthoringError,
  PLACEHOLDER,
  type ProposalDraftInput,
  draftProposal,
} from './authoring';
import { jcs } from './digest';
import type { FormatItem } from './formats';
import { isObject, printable } from './guards';
import { type LedgerView, type StatementState, isOpen } from './reader';
import type { ClaimContent, Locator } from './types';

/**
 * How an item in an outside tree stands to this ledger:
 *
 * - `new`: never imported;
 * - `unchanged`: it says what it said when it was last imported;
 * - `changed`: it says something else now;
 * - `not-comparable`: its last import's digest follows another definition, or
 *   doesn't say which, so whether it changed can't be told;
 * - `missing`: it was imported, and is no longer there;
 * - `own`: it says this ledger exported it, and it was never imported.
 */
export type ImportStatus =
  | 'new'
  | 'unchanged'
  | 'changed'
  | 'not-comparable'
  | 'missing'
  | 'own';

export interface ImportState {
  key: string;
  status: ImportStatus;
  title?: string;
  /**
   * The latest statement imported from it.
   */
  statement?: string;
  /**
   * The claim the item became, or is about.
   */
  claim?: string;
  /**
   * Set on a changed or not comparable item whose sentence is still the claim's.
   */
  sameText?: true;
  /**
   * Set on a changed or not comparable item that is no longer current there.
   */
  retired?: true;
}

/**
 * The statements imported from each item of a source, by key, oldest first.
 */
function importedFrom(
  view: LedgerView,
  source: string,
): Map<string, StatementState[]> {
  const out = new Map<string, StatementState[]>();
  for (const s of view.statements.values()) {
    const { origin } = s.record;
    if (origin?.source !== source) continue;
    out.set(origin.key, [...(out.get(origin.key) ?? []), s]);
  }
  return out;
}

/**
 * The claim an item became: from its newest import that has one. An import
 * that was replaced has the claim its replacement got, wherever that came from.
 */
function claimOf(
  view: LedgerView,
  imports: readonly StatementState[],
): string | undefined {
  for (const first of [...imports].reverse()) {
    let s: StatementState | undefined = first;
    while (s) {
      const claim = s.answer?.claim ?? s.record.about;
      if (claim !== undefined) return claim;
      s = s.replacedBy ? view.statements.get(s.replacedBy) : undefined;
    }
  }
  return undefined;
}

/**
 * Which definition an import's digest follows, as its record says.
 */
function digestVersionOf({ record }: StatementState): unknown {
  const ext: unknown = record.ext?.assurance;
  const made = isObject(ext) ? ext.import : undefined;
  return isObject(made) ? made.digestVersion : undefined;
}

/**
 *
 */
function stateOf(
  view: LedgerView,
  item: FormatItem,
  imports: readonly StatementState[],
  digestVersion: number | undefined,
): ImportState {
  const last = imports.at(-1);
  const claim = claimOf(view, imports);
  const status: ImportStatus =
    !last &&
    item.exported?.namespace === view.namespace &&
    view.claims.has(item.exported.claim)
      ? 'own'
      : !last
        ? 'new'
        : digestVersionOf(last) !== digestVersion
          ? 'not-comparable'
          : last.record.origin?.digest === item.digest
            ? 'unchanged'
            : 'changed';
  const differs = status === 'changed' || status === 'not-comparable';
  const text =
    claim === undefined ? undefined : view.claims.get(claim)?.content?.text;
  return {
    key: item.key,
    status,
    ...(item.title ? { title: item.title } : {}),
    ...(last ? { statement: last.id } : {}),
    ...(claim !== undefined ? { claim } : {}),
    ...(differs && text !== undefined && text === item.text
      ? { sameText: true }
      : {}),
    ...(differs && item.retired ? { retired: true } : {}),
  };
}

/**
 * How each item stands to the ledger, in the items' order, then the ones that
 * were imported from this source and are gone. Compares digests only: it says
 * that an item changed, not whether that matters. `digestVersion` is the
 * format's: digests made under another one are not compared.
 */
export function importStates(
  view: LedgerView,
  source: string,
  items: readonly FormatItem[],
  digestVersion?: number,
): ImportState[] {
  const imported = importedFrom(view, source);
  const present = new Set(items.map((i) => i.key));
  return [
    ...items.map((i) =>
      stateOf(view, i, imported.get(i.key) ?? [], digestVersion),
    ),
    ...[...imported]
      .filter(([key]) => !present.has(key))
      .map(([key, imports]): ImportState => {
        const last = imports.at(-1);
        const claim = claimOf(view, imports);
        return {
          key,
          status: 'missing',
          ...(last ? { statement: last.id } : {}),
          ...(claim !== undefined ? { claim } : {}),
        };
      }),
  ];
}

/**
 * Another source of the same format that this ledger has imported from and
 * that could be the same place under another name: a directory above or below
 * it, or one that differs only by case. Undefined once `source` itself is known.
 */
export function similarSource(
  view: LedgerView,
  source: string,
): string | undefined {
  const name = source.toLowerCase();
  let similar: string | undefined;
  for (const { record } of view.statements.values()) {
    const known = record.origin?.source;
    if (known === undefined) continue;
    if (known === source) return undefined;
    const other = known.toLowerCase();
    if (
      other === name ||
      other.startsWith(`${name}/`) ||
      name.startsWith(`${other}/`)
    )
      similar = known;
  }
  return similar;
}

/**
 * How an import was made, kept with the record: it can't be added later.
 */
export interface ImportProvenance {
  /**
   * The format and its version, such as `okf@0.3`.
   */
  format: string;
  /**
   * The format's `digestVersion`: which definition `origin.digest` follows.
   */
  digestVersion?: number;
  /**
   * The file's git object id, to find what it said: `git cat-file -p <blob>`.
   * Left out when git can't compute it.
   */
  blob?: string;
}

export interface ImportDraftInput extends Pick<
  ProposalDraftInput,
  'id' | 'at' | 'by'
> {
  /**
   * Names the tree, the same way each time: `origin.source`.
   */
  source: string;
  item: FormatItem;
  provenance: ImportProvenance;
  /**
   * The claim it is about. Default: the one it became when it was imported before.
   */
  about?: string;
  /**
   * Default: where it came from, with the item's notes.
   */
  reason?: string;
  /**
   * Default: the claim's, when it was imported before; else a placeholder to write.
   */
  consequence?: number;
  /**
   * Default: as for `consequence`.
   */
  subjects?: Locator[];
  /**
   * Set the claim's `mirror`: the item's file should keep saying what the claim says.
   */
  mirror?: Locator;
}

/**
 * A proposal drafted from an outside item. What the item can't say is a
 * placeholder, so this isn't a valid statement until a person writes it.
 */
export interface ImportDraft {
  id: string;
  [member: string]: unknown;
}

/**
 * Draft a proposal from an item. When the item was imported before, the draft
 * is about the claim that became, keeping what the item doesn't say; and it
 * replaces the author's own latest import of it, if that is still open.
 * Refuses an item that hasn't changed, or that this ledger exported. One that
 * can't be compared may propose what the claim already says: its record then
 * has a digest that later imports can be compared with.
 */
export function draftImport(
  view: LedgerView,
  input: ImportDraftInput,
): ImportDraft {
  const { item, source } = input;
  for (const text of [source, item.key])
    if (printable(text) !== text)
      throw new AuthoringError(
        `import: ${printable(text)} has characters that can't be seen; rename it first`,
      );
  const imports = importedFrom(view, source).get(item.key) ?? [];
  const state = stateOf(view, item, imports, input.provenance.digestVersion);
  const { status, statement } = state;
  const claim = input.about ?? state.claim;
  if (status === 'own')
    throw new AuthoringError(
      `import: ${item.key} was exported from this ledger; draft a change to its claim with new proposal`,
    );
  if (status === 'unchanged')
    throw new AuthoringError(
      `import: ${item.key} hasn't changed since it was imported as ${statement}`,
    );

  const settled = claim === undefined ? undefined : view.claims.get(claim);
  if (item.retired && settled?.withdrawn)
    throw new AuthoringError(
      `import: ${item.key} was retired there, and ${claim} is withdrawn here; there is nothing to propose`,
    );
  const current = settled?.content;
  const known = current ?? settled?.lastContent;
  const consequence = input.consequence ?? known?.consequence;
  const subjects = input.subjects ?? known?.subjects;
  const needsSubjects = !subjects && known?.enforced !== false;
  // valid stand-ins for what is missing, so that the rest is validated now
  const content = {
    ...known,
    text: item.text ?? PLACEHOLDER,
    consequence: consequence ?? 1,
    ...(subjects ? { subjects } : {}),
    ...(needsSubjects ? { subjects: ['file:placeholder'] } : {}),
    ...(input.mirror !== undefined ? { mirror: input.mirror } : {}),
  };
  if (status !== 'not-comparable' && current && jcs(content) === jcs(current))
    throw new AuthoringError(
      item.retired
        ? `import: ${item.key} was retired there, and still says what ${claim} says; to follow it, withdraw ${claim} with new decision --withdraw`
        : `import: ${item.key} changed, but the sentence it would propose is what ${claim} already says; read it, and draft any change with new proposal`,
    );
  const open = imports
    .filter((s) => isOpen(s) && s.record.by === input.by)
    .at(-1);
  const notes = item.notes?.length
    ? ` The document says: ${item.notes.join('; ')}.`
    : '';
  const draft = draftProposal(view, {
    id: input.id,
    ...(input.at !== undefined ? { at: input.at } : {}),
    by: input.by,
    ...(claim !== undefined ? { about: claim } : {}),
    content,
    reason:
      input.reason ??
      `Imported from ${source}, ${item.key}${item.title ? `, titled ${JSON.stringify(item.title)}` : ''}.${notes}`,
  });
  const drafted: ClaimContent | undefined = draft.proposal?.content;
  return {
    ...draft,
    proposal: {
      ...draft.proposal,
      content: {
        ...drafted,
        ...(item.text === undefined
          ? {
              text: `${PLACEHOLDER}: say what this commits to, in one sentence`,
            }
          : {}),
        ...(consequence === undefined
          ? { consequence: `${PLACEHOLDER}: a number, 1 minor to 4 severe` }
          : {}),
        ...(needsSubjects
          ? { subjects: [`${PLACEHOLDER}: a locator of what this constrains`] }
          : {}),
      },
    },
    origin: { source, key: item.key, digest: item.digest },
    ...(open ? { replaces: open.id } : {}),
    ext: { assurance: { import: { ...input.provenance } } },
  };
}
