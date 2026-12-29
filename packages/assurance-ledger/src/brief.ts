import { missingModules } from './checker';
import { mirrorStatus } from './mirrors';
import {
  type AssuranceModule,
  type ModuleRegistry,
  locatorsMatch,
  requiredBindings,
  toRegistry,
} from './modules';
import { type LedgerView, firstDecision, isOpen, readLedger } from './reader';
import type {
  Brief,
  BriefItem,
  DeclinedItem,
  Locator,
  OpenItem,
  UncheckedLedger,
} from './types';

export interface BriefOptions {
  modules?: ModuleRegistry | Iterable<AssuranceModule>;
  /**
   * Outside state to read mirrors from; without it every mirror is `not-checked`.
   */
  outsideState?: string;
  /**
   * Build the brief even if a module the ledger requires isn't registered.
   * Default false: {@link brief} throws {@link MissingModulesError}. With it,
   * statements are read as `unattributed` unless a proof verifies (see readLedger).
   */
  allowMissingModules?: boolean;
}

/**
 * Thrown by {@link brief} when the ledger requires modules that aren't registered.
 */
export class MissingModulesError extends Error {
  constructor(readonly modules: string[]) {
    super(
      `the ledger requires modules that are not registered: ${modules.join(', ')}`,
    );
    this.name = 'MissingModulesError';
  }
}

/**
 * Build the brief (core §5) for a set of locators from a ledger already read.
 */
export async function buildBrief(
  view: LedgerView,
  locators: Locator[],
  options: BriefOptions = {},
): Promise<Brief> {
  const registry = toRegistry(options.modules);
  const bindings = requiredBindings(view.modules, registry);
  const anyMatch = (subjects: readonly Locator[] | undefined) =>
    (subjects ?? []).some((s) =>
      locators.some((l) => locatorsMatch(bindings, s, l)),
    );
  const claimMatches = (id: string | undefined) => {
    if (id === undefined) return false;
    const c = view.claims.get(id);
    return !!c && anyMatch((c.withdrawn ? c.lastContent : c.content)?.subjects);
  };

  const brief: Brief = {
    locators: [...locators],
    claims: [],
    declined: [],
    open: [],
  };
  const listed = new Map<string, BriefItem>();
  const decisionAt = (id: string) => view.decisions.get(id)?.record.at ?? '';
  for (const c of view.claims.values()) {
    if (!claimMatches(c.id)) continue;
    const item: BriefItem = c.withdrawn
      ? {
          claim: c.id,
          decision: c.decision,
          decisionAt: decisionAt(c.decision),
          withdrawn: true,
        }
      : {
          claim: c.id,
          decision: c.decision,
          decisionAt: decisionAt(c.decision),
          content: c.content,
        };
    // the decision that first settled the claim, when a later one superseded it (in ext: the brief's own fields are the spec's)
    const first = firstDecision(c);
    if (first !== c.decision)
      item.ext = {
        assurance: { firstDecision: first, firstDecisionAt: decisionAt(first) },
      };
    if (!c.withdrawn && c.content?.mirror)
      item.mirrorStatus = await mirrorStatus(
        view,
        registry,
        c.content,
        options.outsideState,
      );
    brief.claims.push(item);
    listed.set(c.id, item);
  }

  for (const s of view.statements.values()) {
    const r = s.record;
    if (r.stance !== 'proposes' && r.stance !== 'opposes') continue;
    const matches =
      claimMatches(r.about) ||
      (r.stance === 'proposes' && anyMatch(r.proposal?.content?.subjects));
    if (!matches) continue;
    if (r.stance === 'proposes' && s.answer?.outcome === 'declined') {
      const d: DeclinedItem = {
        statement: s.id,
        at: r.at,
        decision: s.answer.decision,
        decisionAt: decisionAt(s.answer.decision),
        reason: s.answer.reason,
        by: r.by,
        tier: s.tier,
      };
      if (r.about !== undefined) d.claim = r.about;
      if (r.proposal) d.proposal = r.proposal;
      brief.declined.push(d);
    } else if (isOpen(s)) {
      const o: OpenItem = {
        statement: s.id,
        at: r.at,
        stance: r.stance,
        by: r.by,
        tier: s.tier,
      };
      if (r.about !== undefined) o.about = r.about;
      if (r.proposal) o.proposal = r.proposal;
      const parent = r.about !== undefined ? listed.get(r.about) : undefined;
      if (parent) (parent.open ??= []).push(o);
      else brief.open?.push(o);
    }
  }
  return brief;
}

/**
 * Read a ledger and build its brief for the given locators. Throws
 * {@link MissingModulesError} if a required module isn't registered, unless
 * `allowMissingModules` is set.
 */
export async function brief(
  ledger: Pick<UncheckedLedger, 'assuranceLedger' | 'namespace' | 'records'>,
  locators: Locator[],
  options: BriefOptions = {},
): Promise<Brief> {
  const registry = toRegistry(options.modules);
  const view = await readLedger(ledger, { modules: registry });
  const missing = missingModules(view, registry);
  if (missing.length && !options.allowMissingModules)
    throw new MissingModulesError(missing);
  return buildBrief(view, locators, { ...options, modules: registry });
}
