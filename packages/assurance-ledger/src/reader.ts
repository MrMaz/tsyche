import { decisionDigest, statementDigest } from './digest';
import { idOf, isObject } from './guards';
import {
  type AssuranceModule,
  type ModuleRegistry,
  type ProofSchemeModule,
  parseModuleRef,
  requiredProofSchemes,
  toRegistry,
} from './modules';
import { validateRecord } from './schema';
import type {
  Answer,
  Approval,
  ClaimContent,
  DecisionRecord,
  Failure,
  Principal,
  Proof,
  Sets,
  SettleItem,
  StatementRecord,
  Tier,
  UncheckedLedger,
} from './types';

export type IdKind = 'claim' | 'decision' | 'statement';

/**
 * One settling decision in a claim's history.
 */
export interface SettleEvent {
  decision: string;
  index: number;
  withdraw: boolean;
  content?: ClaimContent;
}

/**
 * What is known about one claim (core §5): a view across the records that name it.
 */
export interface ClaimState {
  id: string;
  /**
   * The latest settling decision.
   */
  decision: string;
  /**
   * Current content; absent when withdrawn.
   */
  content?: ClaimContent;
  withdrawn: boolean;
  /**
   * The content given by the last decision that gave content (for matching a withdrawn claim).
   */
  lastContent?: ClaimContent;
  history: SettleEvent[];
}

export interface AnswerState {
  decision: string;
  outcome: Answer['outcome'];
  reason: string;
  claim?: string;
  duplicateOf?: string;
}

export interface StatementState {
  id: string;
  index: number;
  record: StatementRecord;
  tier: Tier;
  /**
   * Approvers whose approval counts (core §5).
   */
  countedApprovals: string[];
  answer?: AnswerState;
  replacedBy?: string;
}

export interface DecisionState {
  id: string;
  index: number;
  record: DecisionRecord;
}

/**
 * The ledger as read by §5, plus failures found while reading it.
 */
export interface LedgerView {
  assuranceLedger: string;
  namespace: string;
  /**
   * Every record, valid or not. The maps below hold only what valid ones say.
   */
  records: readonly unknown[];
  /**
   * Claims in the order they were first settled.
   */
  claims: Map<string, ClaimState>;
  statements: Map<string, StatementState>;
  decisions: Map<string, DecisionState>;
  /**
   * Ids of claims, decisions and statements and what each is.
   */
  ids: Map<string, IdKind>;
  /**
   * The roster at the end of the ledger.
   */
  roster: Map<string, Principal>;
  /**
   * Every principal id ever added.
   */
  everOnRoster: Set<string>;
  /**
   * Modules required at the end of the ledger: id -> version, in requirement order.
   */
  modules: Map<string, string>;
  /**
   * `id@version` of every module required at any position in the ledger.
   */
  modulesNeeded: Set<string>;
  failures: Failure[];
}

export interface ReadOptions {
  /**
   * Module implementations: proof schemes are used for acceptances, tiers and approvals.
   */
  modules?: ModuleRegistry | Iterable<AssuranceModule>;
  /**
   * Which records the change adds. Their acceptances are checked (invariant 2);
   * base records' are not. Default: every record.
   */
  isNew?: (index: number) => boolean;
}

/**
 * True if a statement is open: neither answered nor replaced (core §5).
 */
export function isOpen(s: StatementState): boolean {
  return !s.answer && !s.replacedBy;
}

/**
 * The decision that first settled a claim; its latest is `decision`.
 */
export function firstDecision(c: ClaimState): string {
  return c.history[0]?.decision ?? c.decision;
}

const REF = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 *
 */
function asRef(id: unknown): string | undefined {
  return typeof id === 'string' && REF.test(id) ? id : undefined;
}

const article = (kind: string) =>
  /^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`;

/**
 * Read a ledger in order (core §5), checking invariants 1–4 record by record.
 * Schema-invalid records are reported and their ids registered, but their
 * other effects are not applied. What else fails after the first of them is
 * only counted.
 */
export async function readLedger(
  ledger: Pick<UncheckedLedger, 'assuranceLedger' | 'namespace' | 'records'>,
  options: ReadOptions = {},
): Promise<LedgerView> {
  const registry = toRegistry(options.modules);
  const isNew = options.isNew ?? (() => true);
  const records: readonly unknown[] = Array.isArray(ledger.records)
    ? ledger.records
    : [];
  const namespace = String(ledger.namespace);

  const view: LedgerView = {
    assuranceLedger: String(ledger.assuranceLedger),
    namespace,
    records,
    claims: new Map(),
    statements: new Map(),
    decisions: new Map(),
    ids: new Map(),
    roster: new Map(),
    everOnRoster: new Set(),
    modules: new Map(),
    modulesNeeded: new Set(),
    failures: [],
  };
  const {
    claims,
    statements,
    decisions,
    ids,
    roster,
    everOnRoster,
    modules,
    failures,
  } = view;

  // an invalid record isn't applied, so what fails after it may only follow from that
  let firstInvalid: number | undefined;
  let after = 0;
  const report = (
    invariant: 1 | 2 | 3 | 4,
    reason: string,
    record?: unknown,
  ) => {
    const ref = asRef(record);
    failures.push(
      ref ? { invariant, reason, record: ref } : { invariant, reason },
    );
  };
  const fail = (invariant: 1 | 2 | 3 | 4, reason: string, record?: unknown) => {
    if (firstInvalid === undefined) report(invariant, reason, record);
    else after++;
  };

  const verify = async (
    scheme: ProofSchemeModule | undefined,
    digest: string,
    proof: Proof | undefined,
    identity: Principal['identity'],
  ) => {
    if (!scheme || !proof) return false;
    try {
      return (await scheme.verify(digest, proof, identity)) === true;
    } catch {
      return false;
    }
  };

  const applySets = (sets: Sets | undefined, recId: string) => {
    const added = new Set((sets?.roster?.add ?? []).map((p) => p.id));
    for (const id of sets?.roster?.remove ?? []) {
      if (added.has(id))
        fail(1, `sets both adds and removes principal ${id}`, recId);
    }
    const required = new Set(
      (sets?.modules?.require ?? []).map((ref) => parseModuleRef(ref).id),
    );
    for (const id of sets?.modules?.drop ?? []) {
      if (required.has(id))
        fail(1, `sets both requires and drops module ${id}`, recId);
    }
    for (const p of sets?.roster?.add ?? []) {
      if (everOnRoster.has(p.id))
        fail(
          1,
          `sets adds principal ${p.id}, which has been on the roster before; principal ids are never reused`,
          recId,
        );
      everOnRoster.add(p.id);
      roster.set(p.id, p);
    }
    for (const id of sets?.roster?.remove ?? []) {
      if (!roster.has(id))
        fail(
          1,
          `sets removes principal ${id}, which is not on the roster`,
          recId,
        );
      roster.delete(id);
    }
    for (const ref of sets?.modules?.require ?? []) {
      const { id, version } = parseModuleRef(ref);
      modules.set(id, version);
      view.modulesNeeded.add(`${id}@${version}`);
    }
    for (const id of sets?.modules?.drop ?? []) {
      if (!modules.has(id))
        fail(1, `sets drops module ${id}, which is not required`, recId);
      modules.delete(id);
    }
  };

  /**
   * Check that a local claim reference resolves (invariant 4).
   */
  const checkClaimRef = (
    ref: string,
    field: string,
    recId: string,
    settledHere?: Set<string>,
  ) => {
    if (settledHere?.has(ref)) return;
    const kind = ids.get(ref);
    if (kind === 'claim') return;
    if (kind === undefined)
      fail(
        4,
        `${field} names ${ref}, which does not exist earlier in the ledger`,
        recId,
      );
    else
      fail(
        4,
        `${field} names ${ref}, which is ${article(kind)}, not a claim`,
        recId,
      );
  };

  const checkDependsOn = (
    content: ClaimContent | undefined,
    field: string,
    recId: string,
    settledHere?: Set<string>,
  ) => {
    for (const dep of content?.dependsOn ?? []) {
      const slash = dep.indexOf('/');
      if (slash >= 0) {
        if (dep.slice(0, slash) === namespace)
          fail(
            4,
            `${field} names ${dep} with the ledger's own namespace; use the id alone`,
            recId,
          );
        continue; // another ledger: recorded, not resolved
      }
      checkClaimRef(dep, field, recId, settledHere);
    }
  };

  /**
   * Whether `start` reaches itself through current contents' local dependsOn.
   */
  const inCycle = (start: string): boolean => {
    const seen = new Set<string>();
    const stack = [start];
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      for (const dep of claims.get(id)?.content?.dependsOn ?? []) {
        if (dep.includes('/')) continue;
        if (dep === start) return true;
        if (!seen.has(dep)) {
          seen.add(dep);
          stack.push(dep);
        }
      }
    }
    return false;
  };

  const tierOf = async (
    st: StatementRecord,
  ): Promise<{ tier: Tier; counted: string[] }> => {
    const schemes = requiredProofSchemes(modules, registry);
    const proofRequired = schemes.size > 0;
    const digest = statementDigest(st);
    if (st.by === 'unknown') return { tier: 'unattributed', counted: [] };
    const by = roster.get(st.by);
    if (
      proofRequired &&
      !(await verify(
        schemes.get(st.proof?.scheme ?? ''),
        digest,
        st.proof,
        by?.identity,
      ))
    ) {
      return { tier: 'unattributed', counted: [] };
    }
    // A required module the registry lacks might be a proof scheme. The tier must not depend on
    // which modules this checker holds, so without a proof that verifies the statement is unattributed.
    if (
      !proofRequired &&
      [...modules].some(([mid, version]) => !registry.get(mid, version))
    ) {
      return { tier: 'unattributed', counted: [] };
    }
    if (!by) return { tier: 'unattributed', counted: [] };
    if (by.kind === 'human') return { tier: 'human', counted: [] };
    const counted: string[] = [];
    for (const a of st.approvedBy ?? []) {
      const p = roster.get(a.principal);
      if (p?.kind !== 'human' || a.digest !== digest) continue;
      if (
        proofRequired &&
        !(await verify(
          schemes.get(a.proof?.scheme ?? ''),
          digest,
          a.proof,
          p.identity,
        ))
      )
        continue;
      counted.push(a.principal);
    }
    return { tier: counted.length ? 'assisted' : 'autonomous', counted };
  };

  const checkAcceptances = async (d: DecisionRecord) => {
    const acceptances: Approval[] = Array.isArray(d.acceptedBy)
      ? d.acceptedBy
      : [];
    if (!acceptances.length) {
      fail(2, 'decision has no acceptance', d.id);
      return;
    }
    const digest = decisionDigest(d);
    const schemes = requiredProofSchemes(modules, registry);
    for (const a of acceptances) {
      const p = roster.get(a.principal);
      if (!p)
        fail(
          2,
          `acceptor ${a.principal} is not on the roster at this decision`,
          d.id,
        );
      else if (p.kind !== 'human')
        fail(
          2,
          `acceptor ${a.principal} is ${article(p.kind)}, not a human`,
          d.id,
        );
      if (a.digest !== digest)
        fail(
          2,
          `acceptance by ${a.principal} carries ${a.digest}, but the decision's digest is ${digest}`,
          d.id,
        );
      if (schemes.size > 0) {
        if (!a.proof)
          fail(
            2,
            `acceptance by ${a.principal} has no proof, and the ledger requires a proof scheme`,
            d.id,
          );
        else if (!schemes.has(a.proof.scheme))
          fail(
            2,
            `acceptance by ${a.principal} has a proof by ${a.proof.scheme}, which is not a required proof scheme`,
            d.id,
          );
        else if (
          !(await verify(
            schemes.get(a.proof.scheme),
            digest,
            a.proof,
            p?.identity,
          ))
        )
          fail(2, `acceptance by ${a.principal}: proof does not verify`, d.id);
      }
    }
  };

  for (let index = 0; index < records.length; index++) {
    const given = records[index];
    const { type, acceptedBy } = isObject(given)
      ? given
      : { type: undefined, acceptedBy: undefined };
    const id = idOf(given);
    const schema = validateRecord(given);
    if (!schema.valid) {
      report(
        1,
        `record ${index} does not validate against the schema: ${schema.errors.slice(0, 5).join('; ')}`,
        id,
      );
    }

    // ids: unique and never reused across claims, decisions and statements
    if (id !== undefined) {
      const prior = ids.get(id);
      if (prior)
        fail(
          1,
          `id ${id} is already used by ${article(prior)}; ids are never reused`,
          id,
        );
      else if (type === 'decision' || type === 'statement') ids.set(id, type);
    }

    if (index === 0 && type !== 'decision') {
      fail(
        2,
        'the first record must be the genesis decision; no record precedes it',
        id,
      );
    }
    if (
      type === 'decision' &&
      isNew(index) &&
      (!Array.isArray(acceptedBy) || acceptedBy.length === 0)
    ) {
      fail(2, 'decision has no acceptance', id);
    }
    if (!schema.valid) firstInvalid ??= index;
    if (!schema.valid || id === undefined) continue;
    const r = schema.value;

    if (r.type === 'statement') {
      const st = r;
      if (st.by !== 'unknown' && !roster.has(st.by))
        fail(4, `by ${st.by} is not on the roster at this statement`, id);
      if (st.via !== undefined && !roster.has(st.via))
        fail(4, `via ${st.via} is not on the roster at this statement`, id);
      // approvals on a human's statement are ignored, and not checked
      if (roster.get(st.by)?.kind !== 'human') {
        for (const a of st.approvedBy ?? []) {
          if (!roster.has(a.principal))
            fail(
              4,
              `approver ${a.principal} is not on the roster at this statement`,
              id,
            );
        }
      }
      if (st.about !== undefined) checkClaimRef(st.about, 'about', id);
      // a proposal's dependsOn is checked only when its claim is settled
      if (st.replaces !== undefined) {
        const old = statements.get(st.replaces);
        const kind = ids.get(st.replaces);
        if (st.by === 'unknown')
          fail(
            4,
            `a statement by unknown replaces nothing, but this one names ${st.replaces}`,
            id,
          );
        else if (!old || kind !== 'statement') {
          fail(
            4,
            kind
              ? `replaces ${st.replaces}, which is ${article(kind)}, not a statement`
              : `replaces ${st.replaces}, which does not exist earlier in the ledger`,
            id,
          );
        } else if (old.record.by !== st.by)
          fail(
            4,
            `replaces ${st.replaces}, which is by ${old.record.by}, not ${st.by}`,
            id,
          );
        else if (old.answer)
          fail(
            4,
            `replaces ${st.replaces}, which is already answered by ${old.answer.decision}`,
            id,
          );
        else if (old.replacedBy)
          fail(
            4,
            `replaces ${st.replaces}, which was already replaced by ${old.replacedBy}`,
            id,
          );
        else old.replacedBy = id;
      }
      const { tier, counted } = await tierOf(st);
      statements.set(id, {
        id,
        index,
        record: st,
        tier,
        countedApprovals: counted,
      });
      continue;
    }

    // decision
    const d = r;
    const genesis = index === 0;
    if (genesis) {
      if (!(d.sets?.roster?.add ?? []).some((p) => p.kind === 'human'))
        fail(2, 'the genesis decision must add a human to the roster', id);
      applySets(d.sets, id); // the genesis decision's acceptances are checked against what it sets
    }
    if (isNew(index)) await checkAcceptances(d);

    // settles (invariant 3, 4)
    const items: SettleItem[] = d.settles ?? [];
    const settledHere = new Set<string>();
    const newHere = new Set<string>(); // claim ids first used by this decision
    const applied: SettleItem[] = [];
    for (const item of items) {
      if (settledHere.has(item.claim)) {
        fail(3, `settles claim ${item.claim} more than once`, id);
        continue;
      }
      settledHere.add(item.claim);
      const kind = ids.get(item.claim);
      if (kind !== undefined && kind !== 'claim') {
        fail(
          1,
          `settles ${item.claim}, an id already used by ${article(kind)}; ids are never reused`,
          id,
        );
        continue;
      }
      if (kind === undefined) {
        ids.set(item.claim, 'claim');
        newHere.add(item.claim);
      }
      applied.push(item);
    }
    for (const item of applied) {
      const current = claims.get(item.claim);
      if (
        item.supersedes !== undefined &&
        (ids.get(item.supersedes) !== 'decision' || item.supersedes === id)
      ) {
        fail(
          4,
          `settles ${item.claim}: supersedes ${item.supersedes}, which is not an earlier decision`,
          id,
        );
      }
      if (current) {
        if (item.supersedes !== current.decision) {
          fail(
            3,
            `settles ${item.claim}: ${item.supersedes === undefined ? 'names no supersedes' : `supersedes ${item.supersedes}`}, but its latest settling decision is ${current.decision}`,
            id,
          );
        }
        if (item.withdraw && current.withdrawn)
          fail(3, `withdraws ${item.claim}, which is already withdrawn`, id);
      } else {
        if (item.supersedes !== undefined || item.because !== undefined)
          fail(
            3,
            `settles ${item.claim}, which was never settled, but names supersedes or because`,
            id,
          );
        if (item.withdraw)
          fail(
            3,
            `withdraws ${item.claim}, which is not settled; only a settled claim can be withdrawn`,
            id,
          );
      }
      checkDependsOn(
        item.content,
        `settles ${item.claim}: dependsOn`,
        id,
        settledHere,
      );
    }

    // answers (invariant 4)
    const answeredHere = new Set<string>();
    for (const ans of d.answers ?? []) {
      const kind = ids.get(ans.statement);
      const st =
        kind === 'statement' ? statements.get(ans.statement) : undefined;
      if (!st) {
        fail(
          4,
          kind
            ? `answers ${ans.statement}, which is ${article(kind)}, not a statement`
            : `answers ${ans.statement}, which does not exist earlier in the ledger`,
          id,
        );
        continue;
      }
      if (st.answer || answeredHere.has(ans.statement))
        fail(
          4,
          `answers ${ans.statement}, which is already answered${st.answer ? ` by ${st.answer.decision}` : ''}`,
          id,
        );
      if (st.replacedBy)
        fail(
          4,
          `answers ${ans.statement}, which was replaced by ${st.replacedBy}`,
          id,
        );
      const proposal =
        st.record.stance === 'proposes' ? st.record.proposal : undefined;
      if (ans.outcome === 'accepted' && proposal) {
        if (ans.claim === undefined)
          fail(
            4,
            `accepts proposal ${ans.statement} but names no claim it became`,
            id,
          );
        else if (
          st.record.about !== undefined &&
          ans.claim !== st.record.about
        ) {
          fail(
            4,
            `accepts proposal ${ans.statement}, which is about ${st.record.about}, but names claim ${ans.claim}`,
            id,
          );
        } else {
          const item = applied.find((i) => i.claim === ans.claim);
          if (!item)
            fail(
              4,
              `accepts proposal ${ans.statement} as claim ${ans.claim}, which this decision does not settle`,
              id,
            );
          else if (proposal.withdraw && !item.withdraw)
            fail(
              4,
              `accepts proposal ${ans.statement} to withdraw ${ans.claim}, but does not withdraw it`,
              id,
            );
          else if (proposal.content && item.withdraw)
            fail(
              4,
              `accepts proposal ${ans.statement}, which proposes content, but withdraws ${ans.claim}`,
              id,
            );
          else if (st.record.about === undefined && !newHere.has(ans.claim)) {
            fail(
              4,
              `accepts proposal ${ans.statement}, which has no about, as claim ${ans.claim}, an id used before; it must become a new claim`,
              id,
            );
          }
        }
      } else if (ans.claim !== undefined) {
        fail(
          4,
          `answer to ${ans.statement} names claim ${ans.claim}, but only an answer that accepts a proposal names a claim`,
          id,
        );
      }
      if (
        ans.duplicateOf !== undefined &&
        (ids.get(ans.duplicateOf) !== 'decision' || ans.duplicateOf === id)
      ) {
        fail(
          4,
          `answer to ${ans.statement}: duplicateOf ${ans.duplicateOf}, which is not an earlier decision`,
          id,
        );
      }
      answeredHere.add(ans.statement);
      if (!st.answer) {
        st.answer = {
          decision: id,
          outcome: ans.outcome,
          reason: ans.reason,
          ...(ans.claim !== undefined ? { claim: ans.claim } : {}),
          ...(ans.duplicateOf !== undefined
            ? { duplicateOf: ans.duplicateOf }
            : {}),
        };
      }
    }

    // apply settles
    for (const item of applied) {
      const prev = claims.get(item.claim);
      const event: SettleEvent = {
        decision: id,
        index,
        withdraw: item.withdraw === true,
        ...(item.content ? { content: item.content } : {}),
      };
      if (prev) {
        prev.decision = id;
        prev.history.push(event);
        if (item.withdraw) {
          prev.withdrawn = true;
          delete prev.content;
        } else {
          prev.withdrawn = false;
          prev.content = item.content;
          prev.lastContent = item.content;
        }
      } else {
        claims.set(item.claim, {
          id: item.claim,
          decision: id,
          withdrawn: item.withdraw === true,
          ...(item.content
            ? { content: item.content, lastContent: item.content }
            : {}),
          history: [event],
        });
      }
    }
    for (const item of applied) {
      if (!item.content) continue;
      for (const dep of item.content.dependsOn ?? []) {
        if (!dep.includes('/') && claims.get(dep)?.withdrawn)
          fail(
            4,
            `settles ${item.claim}: dependsOn names ${dep}, which is withdrawn`,
            id,
          );
      }
      if (inCycle(item.claim))
        fail(
          4,
          `settles ${item.claim}: its dependsOn forms a cycle within the ledger`,
          id,
        );
    }

    if (!genesis) applySets(d.sets, id);
    if (![...roster.values()].some((p) => p.kind === 'human'))
      fail(2, 'the roster has no human after this decision', id);
    decisions.set(id, { id, index, record: d });
  }
  if (after)
    report(
      1,
      `${after} more problem${after === 1 ? '' : 's'} after record ${firstInvalid}, which may follow from it; fix the invalid records first`,
    );
  return view;
}
