import { withoutReviewed } from './declarations';
import { errorMessage } from './guards';
import type { LedgerView } from './reader';

export interface Mention {
  /**
   * 1-based.
   */
  line: number;
  id: string;
}

export interface MentionProblem extends Mention {
  path: string;
  /**
   * What is wrong with it, to follow the id: `is withdrawn (by d2)`.
   */
  reason: string;
}

export interface MentionsResult {
  /**
   * How many mentions there are; an id named twice on one line counts once.
   */
  mentions: number;
  /**
   * How many different ids they name.
   */
  ids: number;
  problems: MentionProblem[];
}

/**
 * What stops a value from being a pattern for claim ids, or undefined if it is one.
 */
export function mentionPatternProblem(pattern: unknown): string | undefined {
  if (typeof pattern !== 'string' || !pattern)
    return 'must be a regex that matches claim ids, as text';
  try {
    return new RegExp(pattern).test('')
      ? 'matches empty text; it must match only claim ids'
      : undefined;
  } catch (e) {
    return `is not a valid regex: ${errorMessage(e)}`;
  }
}

/**
 * The claim ids a text names: what `pattern` matches, with any letters and
 * digits that adjoin it. Without those, a pattern ending in `\d{3}` would read
 * the mistyped `INV-0041` as `INV-004`. Where the text has one of the `known`
 * ids around that, such as `INV-004.1`, that is the id.
 */
export function mentionsIn(
  text: string,
  pattern: string,
  known: Iterable<string> = [],
): Mention[] {
  const longestFirst = [...known].sort((a, b) => b.length - a.length);
  const regex = new RegExp(pattern, 'g');
  const alnum = /[A-Za-z0-9]/;
  const knownAround = (line: string, start: number, id: string) =>
    longestFirst.find((k) => {
      const at = start - k.indexOf(id);
      return (
        k.length > id.length &&
        k.includes(id) &&
        at >= 0 &&
        line.startsWith(k, at) &&
        !alnum.test(line.charAt(at - 1)) &&
        !alnum.test(line.charAt(at + k.length))
      );
    });
  return text.split(/\r\n|\r|\n/).flatMap((line, i) => {
    const ids = [...line.matchAll(regex)]
      .filter((m) => m[0])
      .map((m) => {
        const end = m.index + m[0].length;
        const before = /[A-Za-z0-9]*$/.exec(line.slice(0, m.index))?.[0] ?? '';
        const after = /^[A-Za-z0-9]*/.exec(line.slice(end))?.[0] ?? '';
        const id = `${before}${m[0]}${after}`;
        return knownAround(line, m.index - before.length, id) ?? id;
      });
    return [...new Set(ids)].map((id) => ({ line: i + 1, id }));
  });
}

/**
 * Why an id isn't a settled claim, or undefined if it is one.
 */
export function unsettled(view: LedgerView, id: string): string | undefined {
  const claim = view.claims.get(id);
  if (claim)
    return claim.withdrawn ? `is withdrawn (by ${claim.decision})` : undefined;
  const kind = view.ids.get(id);
  return kind ? `is a ${kind}, not a claim` : 'is not in the ledger';
}

/**
 * Check that every claim id some files name is a settled claim. An id that
 * `pattern` doesn't match isn't seen, nor is the decision a `reviewed` marker names.
 */
export function checkMentions(
  view: LedgerView,
  pattern: string,
  files: readonly { path: string; text: string }[],
): MentionsResult {
  const found = files.flatMap(({ path, text }) =>
    mentionsIn(
      withoutReviewed(text, (id) => view.ids.get(id) === 'decision'),
      pattern,
      view.ids.keys(),
    ).map((m) => ({
      path,
      ...m,
    })),
  );
  return {
    mentions: found.length,
    ids: new Set(found.map((m) => m.id)).size,
    problems: found.flatMap((m) => {
      const reason = unsettled(view, m.id);
      return reason ? [{ ...m, reason }] : [];
    }),
  };
}
