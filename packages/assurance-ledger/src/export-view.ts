import type { ClaimState, LedgerView } from './reader';
import type { ClaimContent } from './types';

export interface ExportViewOptions {
  /**
   * Keep only the claims whose id this accepts. Default: every claim.
   */
  claims?: (id: string) => boolean;
  /**
   * `false` leaves out the claims' subjects.
   */
  subjects?: boolean;
}

/**
 * The content without its subjects.
 */
function withoutSubjects(content: ClaimContent): ClaimContent {
  const rest = { ...content };
  delete rest.subjects;
  return rest;
}

/**
 * A ledger as read, narrowed to what an export should hold, so that every
 * format has the same options without knowing of them. Only `claims` is
 * narrowed: `records`, `decisions` and `statements` still hold everything, so
 * a format that must respect the options writes from `claims`.
 */
export function exportView(
  view: LedgerView,
  options: ExportViewOptions = {},
): LedgerView {
  const { claims: wanted = () => true, subjects = true } = options;
  const narrowed = (c: ClaimState): ClaimState =>
    subjects
      ? c
      : {
          ...c,
          ...(c.content ? { content: withoutSubjects(c.content) } : {}),
          ...(c.lastContent
            ? { lastContent: withoutSubjects(c.lastContent) }
            : {}),
        };
  return {
    ...view,
    claims: new Map(
      [...view.claims]
        .filter(([id]) => wanted(id))
        .map(([id, c]) => [id, narrowed(c)] as const),
    ),
  };
}

/**
 * This ledger's claims that a view's claims depend on and that it doesn't
 * hold, sorted. Another ledger's (`<namespace>/<id>`) never are in an export.
 */
export function leftOutDependencies(view: LedgerView): string[] {
  const named = [...view.claims.values()].flatMap(
    (c) => (c.content ?? c.lastContent)?.dependsOn ?? [],
  );
  return [...new Set(named)]
    .filter((id) => !id.includes('/') && !view.claims.has(id))
    .sort();
}
