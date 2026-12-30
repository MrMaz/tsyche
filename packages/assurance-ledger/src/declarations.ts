/**
 * What a Markdown document declares, in HTML comments, about the claims it
 * deals with: `explains`, `omits` and `reviewed`.
 */

export type DeclarationKind = 'explains' | 'omits' | 'reviewed';

export interface Declaration {
  kind: DeclarationKind;
  /**
   * Where its comment starts, 1-based.
   */
  line: number;
  /**
   * The claims it names, or for `reviewed` the decision; none if they can't be read.
   */
  ids: string[];
  /**
   * Why the claims are omitted.
   */
  reason?: string;
  /**
   * What is wrong with how it is written.
   */
  problem?: string;
}

const KINDS: readonly DeclarationKind[] = ['explains', 'omits', 'reviewed'];

const ID = '[A-Za-z0-9][A-Za-z0-9._-]*';
const ID_LIST = new RegExp(`^${ID}(?:\\s*,\\s*${ID})*(?=\\s|$)`);

const FORM: Record<DeclarationKind, string> = {
  explains: 'explains must be claim ids separated by commas',
  omits: 'omits must be claim ids separated by commas, then a space and why',
  reviewed: 'reviewed must be the id of one decision',
};

const LIST_ITEM = /^( {0,3}(?:[-*+]|\d{1,9}[.)]))([ \t]+|$)/;
const DIVIDER = /^ {0,3}([-*])(?:[ \t]*\1){2,}[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;

/**
 * How far a line is indented, in columns; a tab goes to the next multiple of 4.
 */
function indentOf(line: string): number {
  let columns = 0;
  for (const c of line) {
    if (c === ' ') columns += 1;
    else if (c === '\t') columns += 4 - (columns % 4);
    else break;
  }
  return columns;
}

/**
 * Where the text of a list item starts, in columns, if a line starts one.
 */
function itemIndent(line: string): number | undefined {
  const m = LIST_ITEM.exec(line);
  if (!m || DIVIDER.test(line)) return undefined;
  const marker = m[1].length;
  const gap = indentOf(' '.repeat(marker) + m[2]) - marker;
  return marker + (gap >= 1 && gap <= 4 ? gap : 1);
}

interface Comment {
  body: string;
  start: number;
  end: number;
  line: number;
}

/**
 * The comments that start a line of a text whose lines end in `\n`. At the
 * start of a line, only a fenced block or another comment can make one part of
 * something else: a list, a quote or a paragraph ends there. So those are all
 * that is tracked, and of lists only as much as tells whose an indented fence is.
 */
function commentsIn(text: string): Comment[] {
  const comments: Comment[] = [];
  let fence: string | undefined;
  let item = 0;
  let line = 0;
  let next = 0;
  for (let start = 0; start < text.length; start = next) {
    const newline = text.indexOf('\n', start);
    next = newline < 0 ? text.length : newline + 1;
    line += 1;
    const content = text.slice(start, newline < 0 ? undefined : newline);
    if (fence !== undefined) {
      const run = /^ {0,3}(`+|~+)[ \t]*$/.exec(content)?.[1];
      if (run?.startsWith(fence)) fence = undefined;
      continue;
    }
    if (!content.trim()) continue;
    const indent = indentOf(content);
    if (item && indent >= item) continue; // in the list item, and ends with it
    item = itemIndent(content) ?? 0;
    fence = FENCE.exec(content)?.[1];
    if (!/^ {0,3}<!--/.test(content)) continue;
    const open = start + indent;
    const close = text.indexOf('-->', open + 4);
    if (close < 0) break; // it goes on to the end
    const end = close + 3;
    if (!indent)
      comments.push({ body: text.slice(open + 4, close), start, end, line });
    // the rest of the line it ends on belongs to it
    const after = text.indexOf('\n', end);
    next = after < 0 ? text.length : after + 1;
    line += text.slice(start, end).split('\n').length - 1;
  }
  return comments;
}

/**
 * Read one declaration's text, after its keyword.
 */
function declaration(
  kind: DeclarationKind,
  body: string,
): Omit<Declaration, 'line'> {
  const list = ID_LIST.exec(body)?.[0] ?? '';
  const ids = list ? list.split(',').map((id) => id.trim()) : [];
  const rest = body.slice(list.length).trim();
  const readable =
    kind === 'omits'
      ? !rest.startsWith(',')
      : !rest && (kind === 'explains' || ids.length === 1);
  if (!ids.length || !readable) return { kind, ids: [], problem: FORM[kind] };
  if (kind !== 'omits') return { kind, ids };
  return /[\p{L}\p{N}]/u.test(rest)
    ? { kind, ids, reason: rest }
    : { kind, ids, problem: `omits ${ids.join(', ')} without a reason` };
}

interface Located extends Declaration {
  start: number;
  end: number;
}

/**
 * The declarations of a text whose lines end in `\n`, and where each is.
 */
function locate(text: string): Located[] {
  return commentsIn(text).flatMap(({ body, start, end, line }) => {
    const parts = /^\s*([a-z]+)\s*:([\s\S]*)$/.exec(body);
    const kind = KINDS.find((k) => k === parts?.[1]);
    if (!parts || !kind) return [];
    return [{ ...declaration(kind, parts[2].trim()), line, start, end }];
  });
}

const withNewlines = (text: string) => text.replace(/\r\n?/g, '\n');

/**
 * The declarations in a Markdown text: comments that start a line, with no
 * indent. Those in code are examples, and don't count.
 */
export function declarationsIn(text: string): Declaration[] {
  return locate(withNewlines(text)).map(
    ({ kind, line, ids, reason, problem }) => ({
      kind,
      line,
      ids,
      ...(reason !== undefined ? { reason } : {}),
      ...(problem !== undefined ? { problem } : {}),
    }),
  );
}

/**
 * A text with the `reviewed` markers that name a decision blanked, and its
 * lines kept: a claim is expected everywhere else.
 */
export function withoutReviewed(
  text: string,
  isDecision: (id: string) => boolean,
): string {
  const lines = withNewlines(text);
  const markers = locate(lines).filter(
    (d) => d.kind === 'reviewed' && d.ids.some(isDecision),
  );
  let at = 0;
  const parts = markers.flatMap(({ start, end }) => {
    const before = lines.slice(at, start);
    at = end;
    return [before, lines.slice(start, end).replace(/[^\n]/g, ' ')];
  });
  return [...parts, lines.slice(at)].join('');
}
