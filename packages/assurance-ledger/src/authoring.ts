import { jcs, statementDigest } from './digest';
import { RECORD_FILE } from './loader';
import { type LedgerView, isOpen } from './reader';
import { validateClaimContent, validateTimestamp } from './schema';
import type {
  Answer,
  ClaimContent,
  DecisionRecord,
  SettleItem,
  StatementRecord,
} from './types';

/**
 * Text that marks a field a human must write before a draft is accepted. A
 * draft containing it anywhere is refused by `accept` and `append`.
 */
export const PLACEHOLDER = 'TODO(assurance-ledger)';

/**
 * Thrown for a draft that can't be made from the input given.
 */
export class AuthoringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthoringError';
  }
}

/**
 * Thrown by {@link draftFinding} when an open statement already has the fingerprint.
 */
export class DuplicateFindingError extends AuthoringError {
  constructor(
    readonly existing: string,
    readonly fingerprint: string,
    readonly where: 'ledger' | 'drafts',
  ) {
    super(
      `an open statement with fingerprint ${JSON.stringify(fingerprint)} already exists${where === 'drafts' ? ' among the drafts' : ''}: ${existing}`,
    );
    this.name = 'DuplicateFindingError';
  }
}

/**
 * A decision draft: a decision without `acceptedBy`.
 */
export type DecisionDraft = Omit<DecisionRecord, 'acceptedBy'> & {
  acceptedBy?: DecisionRecord['acceptedBy'];
};

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const article = (kind: string) =>
  /^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`;

/**
 *
 */
function newId(view: LedgerView, id: string, what: string): void {
  if (!ID.test(id) || id === 'unknown')
    throw new AuthoringError(`${what} ${JSON.stringify(id)} is not a valid id`);
  const kind = view.ids.get(id);
  if (kind)
    throw new AuthoringError(
      `${what} ${id} is already used by ${article(kind)}; ids are never reused`,
    );
}

/**
 *
 */
function claimContent(content: unknown, what: string): ClaimContent {
  const v = validateClaimContent(content);
  if (!v.valid)
    throw new AuthoringError(
      `${what}: not a valid claim content: ${v.errors.slice(0, 5).join('; ')}`,
    );
  return content as ClaimContent;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/**
 * `date` (default: now) as an RFC 3339 date-time in the local time zone, to
 * the second, with the local offset: `2026-11-28T14:05:00-05:00`, or `Z`
 * where the offset is zero.
 */
export function localTimestamp(date: Date = new Date()): string {
  const off = -date.getTimezoneOffset();
  const zone =
    off === 0
      ? 'Z'
      : `${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${zone}`;
}

/**
 * The `at` for a draft: the one given, if it is a valid record time (an RFC
 * 3339 date-time with an offset), otherwise an error; or, when none is given,
 * the current time with the local offset. Its order relative to other records
 * is not checked: position, not `at`, is the ledger's order (core §4).
 */
export function recordTime(at?: string): string {
  if (at === undefined) return localTimestamp();
  if (!validateTimestamp(at).valid) {
    throw new AuthoringError(
      `at ${JSON.stringify(at)} is not an RFC 3339 date-time with an offset, such as 2026-11-28T14:05:00-05:00 or 2026-11-28T19:05:00Z`,
    );
  }
  return at;
}

/**
 *
 */
function onRoster(view: LedgerView, principal: string, what: string): void {
  if (!view.roster.has(principal))
    throw new AuthoringError(`${what} ${principal} is not on the roster`);
}

/**
 *
 */
function settledClaim(view: LedgerView, id: string, what: string): void {
  if (view.ids.get(id) !== 'claim' || !view.claims.has(id))
    throw new AuthoringError(`${what} ${id} is not a claim in the ledger`);
}

export interface DecisionDraftInput {
  id: string;
  /**
   * When it was made; default: now, with the local offset.
   */
  at?: string;
  title: string;
  /**
   * Claims to settle with this content: new claims, or new content for settled ones.
   */
  settle?: { claim: string; content: unknown }[];
  /**
   * Claims to withdraw.
   */
  withdraw?: string[];
  /**
   * Why settled claims change; without it, each gets a placeholder to edit.
   */
  because?: string;
  /**
   * Statements to answer. A reason left out becomes a placeholder.
   */
  answers?: {
    statement: string;
    outcome: 'accepted' | 'declined';
    reason?: string;
  }[];
}

/**
 * Draft a decision (never accepted, never in the ledger). For a claim that is
 * already settled, `supersedes` is its latest settling decision, and
 * `because` is the one given or a placeholder that `accept` refuses until a
 * human writes it. An answer that accepts a proposal names the claim it
 * became: the proposal's `about`, or the one claim this draft settles with
 * exactly the proposed content.
 */
export function draftDecision(
  view: LedgerView,
  input: DecisionDraftInput,
): DecisionDraft {
  newId(view, input.id, 'decision id');
  const at = recordTime(input.at);
  if (!input.title?.trim())
    throw new AuthoringError('a decision needs a title');
  const settles: SettleItem[] = [];
  const named = new Set<string>();
  const because = input.because?.trim()
    ? input.because
    : `${PLACEHOLDER}: say what new information or changed circumstance justifies this change`;
  const resettle = (
    claim: string,
  ): Pick<SettleItem, 'supersedes' | 'because'> => {
    const current = view.claims.get(claim);
    return current ? { supersedes: current.decision, because } : {};
  };
  for (const { claim, content } of input.settle ?? []) {
    if (!ID.test(claim) || claim === 'unknown')
      throw new AuthoringError(
        `claim ${JSON.stringify(claim)} is not a valid id`,
      );
    if (named.has(claim))
      throw new AuthoringError(`claim ${claim} is named twice`);
    named.add(claim);
    const kind = view.ids.get(claim);
    if (kind && kind !== 'claim')
      throw new AuthoringError(
        `claim ${claim}: the id is already used by ${article(kind)}`,
      );
    settles.push({
      claim,
      content: claimContent(content, `claim ${claim}`),
      ...resettle(claim),
    });
  }
  for (const claim of input.withdraw ?? []) {
    if (named.has(claim))
      throw new AuthoringError(`claim ${claim} is named twice`);
    named.add(claim);
    settledClaim(view, claim, 'withdraw:');
    if (view.claims.get(claim)?.withdrawn)
      throw new AuthoringError(`withdraw: claim ${claim} is already withdrawn`);
    settles.push({ claim, withdraw: true, ...resettle(claim) });
  }

  const answers: Answer[] = [];
  const answered = new Set<string>();
  for (const a of input.answers ?? []) {
    if (answered.has(a.statement))
      throw new AuthoringError(`statement ${a.statement} is answered twice`);
    answered.add(a.statement);
    const s = view.statements.get(a.statement);
    if (!s)
      throw new AuthoringError(
        `answer: ${a.statement} is not a statement in the ledger`,
      );
    if (!isOpen(s))
      throw new AuthoringError(
        `answer: ${a.statement} is not open (${s.answer ? `answered in ${s.answer.decision}` : `replaced by ${s.replacedBy}`})`,
      );
    const reason = a.reason?.trim()
      ? a.reason
      : `${PLACEHOLDER}: give the reason for this answer`;
    const answer: Answer = {
      statement: a.statement,
      outcome: a.outcome,
      reason,
    };
    const proposal =
      s.record.stance === 'proposes' ? s.record.proposal : undefined;
    if (a.outcome === 'accepted' && proposal) {
      let claim = s.record.about;
      if (claim === undefined) {
        const same = settles.filter(
          (i) =>
            i.content &&
            proposal.content &&
            jcs(i.content) === jcs(proposal.content),
        );
        if (same.length !== 1) {
          throw new AuthoringError(
            `answer: can't tell which claim proposal ${a.statement} became; settle it with the proposed content (--settle <CLAIM>=proposal:${a.statement}), once`,
          );
        }
        claim = same[0].claim;
      } else if (!named.has(claim)) {
        throw new AuthoringError(
          `answer: accepting proposal ${a.statement}, about ${claim}, needs this decision to ${proposal.withdraw ? 'withdraw' : 'settle'} ${claim}`,
        );
      }
      answer.claim = claim;
    }
    answers.push(answer);
  }
  if (!settles.length && !answers.length)
    throw new AuthoringError(
      'a decision draft needs something to settle, withdraw or answer',
    );
  return {
    type: 'decision',
    id: input.id,
    at,
    title: input.title,
    ...(settles.length ? { settles } : {}),
    ...(answers.length ? { answers } : {}),
  };
}

/**
 * The proposed content of a proposal in the ledger (open or not), for `--settle <CLAIM>=proposal:<id>`.
 */
export function proposalContent(
  view: LedgerView,
  statement: string,
): ClaimContent {
  const s = view.statements.get(statement);
  if (!s || s.record.stance !== 'proposes')
    throw new AuthoringError(`${statement} is not a proposal in the ledger`);
  const content = s.record.proposal?.content;
  if (!content)
    throw new AuthoringError(
      `proposal ${statement} proposes a withdrawal, not content`,
    );
  return content;
}

export interface ProposalDraftInput {
  id: string;
  /**
   * When it was made; default: now, with the local offset.
   */
  at?: string;
  by: string;
  about?: string;
  content: unknown;
  reason: string;
}

/**
 * Draft a proposal statement.
 */
export function draftProposal(
  view: LedgerView,
  input: ProposalDraftInput,
): StatementRecord {
  newId(view, input.id, 'statement id');
  const at = recordTime(input.at);
  onRoster(view, input.by, 'by:');
  if (input.about !== undefined) settledClaim(view, input.about, 'about:');
  if (!input.reason?.trim())
    throw new AuthoringError('a proposal needs a reason');
  return {
    type: 'statement',
    id: input.id,
    at,
    by: input.by,
    ...(input.about !== undefined ? { about: input.about } : {}),
    stance: 'proposes',
    proposal: {
      content: claimContent(input.content, 'proposal'),
      reason: input.reason,
    },
  };
}

/**
 * A proposal by an agent or service with a human's approval of it added: its
 * sponsor. The approval carries the statement's digest, which makes the
 * statement `assisted` (core §5). Refuses where an approval would mean
 * nothing: a human's own proposal, or a note or objection.
 */
export function sponsorStatement(
  view: LedgerView,
  record: StatementRecord,
  principal: string,
): StatementRecord {
  if (record.stance !== 'proposes')
    throw new AuthoringError(
      `sponsor: only a proposal takes a sponsor, and ${record.id} is not one`,
    );
  if (record.approvedBy)
    throw new AuthoringError(`sponsor: ${record.id} already has approvedBy`);
  onRoster(view, record.by, 'by:');
  if (view.roster.get(record.by)?.kind === 'human')
    throw new AuthoringError(
      `sponsor: ${record.id} is by a human, ${record.by}, and needs no sponsor`,
    );
  onRoster(view, principal, 'sponsor:');
  const kind = view.roster.get(principal)?.kind;
  if (kind !== undefined && kind !== 'human')
    throw new AuthoringError(
      `sponsor: ${principal} is ${article(kind)}, not a human`,
    );
  return {
    ...record,
    approvedBy: [{ principal, digest: statementDigest(record) }],
  };
}

export interface RejectionDraftInput {
  id: string;
  /**
   * When it was made; default: now, with the local offset.
   */
  at?: string;
  /**
   * Default: `Reject <ids>`.
   */
  title?: string;
  /**
   * The open proposals to decline.
   */
  statements: string[];
  /**
   * Why; the same for each of them.
   */
  reason: string;
}

/**
 * Draft one decision that declines open proposals, all for the same reason.
 */
export function draftRejection(
  view: LedgerView,
  input: RejectionDraftInput,
): DecisionDraft {
  if (!input.statements.length)
    throw new AuthoringError('reject: name at least one proposal');
  if (!input.reason?.trim())
    throw new AuthoringError('reject: a rejection needs a reason');
  for (const id of input.statements) {
    const s = view.statements.get(id);
    if (s && s.record.stance !== 'proposes')
      throw new AuthoringError(`reject: ${id} is not a proposal`);
  }
  return draftDecision(view, {
    id: input.id,
    ...(input.at !== undefined ? { at: input.at } : {}),
    title: input.title ?? `Reject ${input.statements.join(', ')}`,
    answers: input.statements.map((statement) => ({
      statement,
      outcome: 'declined',
      reason: input.reason,
    })),
  });
}

export interface FindingDraftInput {
  id: string;
  /**
   * When it was made; default: now, with the local offset.
   */
  at?: string;
  by: string;
  stance: 'notes' | 'opposes';
  about?: string;
  content: string;
  /**
   * Stored at `ext.assurance.fingerprint`, and used to refuse duplicates.
   */
  fingerprint?: string;
}

/**
 * The fingerprint of a record, if it has one.
 */
export function fingerprintOf(record: unknown): string | undefined {
  const fp = (
    record as { ext?: { assurance?: { fingerprint?: unknown } } } | null
  )?.ext?.assurance?.fingerprint;
  return typeof fp === 'string' ? fp : undefined;
}

/**
 * Draft a finding: a `notes` or `opposes` statement. With a fingerprint, an
 * open statement in the ledger (or a draft) with the same fingerprint makes
 * this a duplicate: {@link DuplicateFindingError} names it.
 */
export function draftFinding(
  view: LedgerView,
  input: FindingDraftInput,
  drafts: readonly unknown[] = [],
): StatementRecord {
  if (input.fingerprint !== undefined) {
    if (!input.fingerprint.trim())
      throw new AuthoringError('the fingerprint is empty');
    for (const s of view.statements.values()) {
      if (isOpen(s) && fingerprintOf(s.record) === input.fingerprint)
        throw new DuplicateFindingError(s.id, input.fingerprint, 'ledger');
    }
    for (const d of drafts) {
      const id = (d as { id?: unknown } | null)?.id;
      if (
        (d as { type?: unknown } | null)?.type === 'statement' &&
        fingerprintOf(d) === input.fingerprint
      )
        throw new DuplicateFindingError(
          String(id),
          input.fingerprint,
          'drafts',
        );
    }
  }
  newId(view, input.id, 'statement id');
  const at = recordTime(input.at);
  onRoster(view, input.by, 'by:');
  if (input.stance !== 'notes' && input.stance !== 'opposes')
    throw new AuthoringError("a finding's stance is notes or opposes");
  if (input.about !== undefined) settledClaim(view, input.about, 'about:');
  if (input.stance === 'opposes' && input.about === undefined)
    throw new AuthoringError('an objection (opposes) needs --about <CLAIM>');
  if (!input.content?.trim())
    throw new AuthoringError('a finding needs content');
  return {
    type: 'statement',
    id: input.id,
    at,
    by: input.by,
    ...(input.about !== undefined ? { about: input.about } : {}),
    stance: input.stance,
    content: input.content,
    ...(input.fingerprint !== undefined
      ? { ext: { assurance: { fingerprint: input.fingerprint } } }
      : {}),
  };
}

/**
 * JSON pointers of every string in `value` that still holds {@link PLACEHOLDER}.
 */
export function placeholderPaths(value: unknown, pointer = ''): string[] {
  if (typeof value === 'string')
    return value.includes(PLACEHOLDER) ? [pointer || '/'] : [];
  if (Array.isArray(value))
    return value.flatMap((v, i) => placeholderPaths(v, `${pointer}/${i}`));
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
      placeholderPaths(
        v,
        `${pointer}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`,
      ),
    );
  }
  return [];
}

/**
 * A file-name slug: lowercase letters and digits joined by `-`, at most `max` characters.
 */
export function slugOf(text: string, max = 48): string {
  const words = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let out = '';
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > max) break;
    out = next;
  }
  return out || (words[0] ?? '').slice(0, max);
}

/**
 * The file name for a record appended after `existing` (the names in
 * `ledger/`): the next number, as wide as the widest existing one (at least
 * 4 digits), then a slug of the decision's title or the statement's text (of
 * the id, when there is none). The name carries no meaning: the record's own
 * fields do, and the number is only its position.
 */
export function recordFileName(
  existing: readonly string[],
  record: {
    id: string;
    type: string;
    title?: string;
    content?: string;
    proposal?: { content?: { text?: string }; reason?: string };
  },
): string {
  let max = 0;
  let width = 4;
  for (const name of existing) {
    const m = name.match(RECORD_FILE);
    if (!m) continue;
    max = Math.max(max, Number(m[1]));
    width = Math.max(width, m[1].length);
  }
  const text =
    record.type === 'decision'
      ? record.title
      : (record.content ??
        record.proposal?.content?.text ??
        record.proposal?.reason);
  const slug = slugOf(text ?? '') || slugOf(record.id) || 'record';
  return `${String(max + 1).padStart(width, '0')}-${slug}.alr.json`;
}
