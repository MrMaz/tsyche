import { type Declaration, declarationsIn } from './declarations';
import { unsettled } from './mentions';
import type { ClaimState, LedgerView, SettleEvent } from './reader';

export interface DocumentProblem {
  /**
   * The file it is in; none for a claim that no file deals with.
   */
  path?: string;
  /**
   * 1-based.
   */
  line?: number;
  reason: string;
}

export interface DocumentResult {
  /**
   * How many of the document's claims it says it explains.
   */
  explained: number;
  /**
   * How many it omits and doesn't explain.
   */
  omitted: number;
  notConsidered: number;
  problems: DocumentProblem[];
}

/**
 * Whether two events leave a claim saying the same: its text, and whether it is in force.
 */
function saysTheSame(a: SettleEvent, b: SettleEvent): boolean {
  return (
    a.withdraw === b.withdraw &&
    a.content?.text === b.content?.text &&
    (a.content?.enforced !== false) === (b.content?.enforced !== false)
  );
}

/**
 * What happened to a settled claim after a decision (by its index), to follow
 * the claim's id; undefined if it still says what it said then.
 */
function changedSince(claim: ClaimState, index: number): string | undefined {
  const now = claim.history[claim.history.length - 1];
  const then = [...claim.history].reverse().find((e) => e.index <= index);
  if (then && saysTheSame(then, now)) return undefined;
  // the decision that made it say what it says now, not a later one that kept that
  const others = claim.history.map((e) => !saysTheSame(e, now));
  const by = claim.history[others.lastIndexOf(true) + 1];
  return `was ${then && !then.withdraw ? 'changed' : 'settled'} by ${by.decision}`;
}

/**
 * What is wrong with the declarations of one file, by themselves.
 */
function fileProblems(
  view: LedgerView,
  declarations: readonly Declaration[],
): Omit<DocumentProblem, 'path'>[] {
  const markers = declarations.filter((d) => d.kind === 'reviewed');
  const listed = declarations.filter((d) => d.kind !== 'reviewed');
  const problems = declarations.flatMap(({ line, problem }) =>
    problem === undefined ? [] : [{ line, reason: problem }],
  );
  if (!markers.length && listed.length)
    problems.push({
      line: listed[0].line,
      reason:
        'the file has no reviewed marker, such as <!-- reviewed: <decision> -->',
    });
  if (markers.length > 1)
    problems.push({
      line: markers[1].line,
      reason: 'the file has more than one reviewed marker',
    });
  const marker = markers.length === 1 ? markers[0] : undefined;
  const at = marker?.ids[0];
  const reviewed = at === undefined ? undefined : view.decisions.get(at);
  if (marker && at !== undefined && !reviewed)
    problems.push({
      line: marker.line,
      reason: `reviewed names ${at}, which is not a decision in the ledger`,
    });
  for (const { line, ids } of listed)
    for (const id of new Set(ids)) {
      const claim = view.claims.get(id);
      const not = unsettled(view, id);
      if (!claim || not !== undefined) {
        problems.push({ line, reason: `${id} ${not}` });
        continue;
      }
      const change = reviewed && changedSince(claim, reviewed.index);
      if (change)
        problems.push({
          line,
          reason: `${id} ${change}, after the review at ${at}`,
        });
    }
  return problems.sort((a, b) => a.line - b.line);
}

/**
 * Check that a document, of one or more files, deals with every settled claim
 * whose id `claims` accepts: each is explained, or omitted with a reason, and
 * says what it said when the file was last reviewed. Whether the document
 * explains a claim correctly can't be checked.
 */
export function checkDocument(
  view: LedgerView,
  claims: (id: string) => boolean,
  files: readonly { path: string; text: string }[],
): DocumentResult {
  const read = files.map(({ path, text }) => ({
    path,
    declarations: declarationsIn(text),
  }));
  const named = (kind: Declaration['kind']) =>
    new Set(
      read.flatMap((f) =>
        f.declarations.filter((d) => d.kind === kind).flatMap((d) => d.ids),
      ),
    );
  const explains = named('explains');
  const omits = named('omits');
  const wanted = [...view.claims.values()]
    .filter((c) => !c.withdrawn && claims(c.id))
    .map((c) => c.id);
  const missing = wanted.filter((id) => !explains.has(id) && !omits.has(id));
  const explained = wanted.filter((id) => explains.has(id)).length;
  return {
    explained,
    omitted: wanted.length - explained - missing.length,
    notConsidered: missing.length,
    problems: [
      ...(wanted.length
        ? []
        : [{ reason: 'its claims filter matches no settled claim' }]),
      ...missing.map((id) => ({
        reason: `${id} is neither explained nor omitted`,
      })),
      ...read.flatMap(({ path, declarations }) => [
        ...fileProblems(view, declarations).map((p) => ({ path, ...p })),
        ...declarations
          .filter((d) => d.kind === 'omits')
          .flatMap(({ line, ids }) =>
            [...new Set(ids)]
              .filter((id) => explains.has(id))
              .map((id) => ({
                path,
                line,
                reason: `${id} is both explained and omitted`,
              })),
          ),
      ]),
    ],
  };
}
