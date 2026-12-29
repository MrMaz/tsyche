import { moduleFailures } from './checker';
import {
  type CaseRef,
  type CoversCase,
  type CoversRun,
  normalizeCoversRun,
} from './covers-run';
import { head } from './digest';
import { errorMessage, isObject } from './guards';
import {
  type AssuranceModule,
  type ModuleRegistry,
  type ResolveResult,
  bindingFor,
  locatorScheme,
  requiredBindings,
  toRegistry,
} from './modules';
import { type LedgerView, isOpen } from './reader';
import { validateEvidenceResult } from './schemas-extra';
import type { ClaimContent, Ext, Failure } from './types';

/**
 * What a profile is asked about: a settled claim or an open proposal.
 */
export interface EvidenceSubject {
  kind: 'claim' | 'proposal';
  id: string;
  /**
   * A claim's current content, or a proposal's proposed content (absent for a proposal to withdraw).
   */
  content?: ClaimContent;
  /**
   * A claim's `content.ext`; a proposal's statement `ext` (where a project's own labels live).
   */
  ext?: Ext;
  /**
   * For a proposal: the claim it is about, if any.
   */
  about?: string;
  /**
   * For a proposal: its author.
   */
  by?: string;
  /**
   * For a claim: its latest settling decision.
   */
  decision?: string;
}

/**
 * A finding a profile adds.
 */
export interface ProfileFinding {
  reason: string;
  subject?: string;
  case?: CaseRef;
}

/**
 * What a finding is:
 * - `uncovered`: a subject that requires a cover has no passing one;
 * - `failing`: a subject that requires a cover has a covering case that failed;
 * - `invalid-cover`: a cover names something that isn't a settled claim or an open proposal;
 * - `unresolved-subject`: a subject of a settled, enforced claim doesn't resolve;
 * - `duplicate-fingerprint`: an open note or objection repeats an earlier open one's fingerprint;
 * - `profile`: a profile added it, or the profile threw.
 */
export type EvidenceFindingKind =
  | 'uncovered'
  | 'failing'
  | 'invalid-cover'
  | 'unresolved-subject'
  | 'duplicate-fingerprint'
  | 'profile';

/**
 * A subject locator whose target couldn't be checked, and why. Listed, not a finding.
 */
export interface NotChecked {
  subject: string;
  locator: string;
  reason: string;
}

export interface EvidenceFinding extends ProfileFinding {
  kind: EvidenceFindingKind;
  /**
   * For a profile finding: the profile, as `id@version`.
   */
  profile?: string;
}

/**
 * A subject's covers in this run: `failing` (a covering case failed), `covered`
 * (at least one passed, none failed), `uncovered` (none, and one is required)
 * or `untested` (none, and none is required).
 */
export type SubjectStatus = 'covered' | 'uncovered' | 'failing' | 'untested';

export interface SubjectReport {
  kind: 'claim' | 'proposal';
  id: string;
  decision?: string;
  required: boolean;
  status: SubjectStatus;
  passing: CaseRef[];
  failing: CaseRef[];
}

/**
 * Why a check fails that isn't a finding about the evidence.
 *
 * - `ledger`: the ledger itself is not valid;
 * - `command`: a command that ran the tests failed;
 * - `report`: the written report is missing or out of date.
 */
export interface EvidenceProblem extends Failure {
  kind: 'ledger' | 'command' | 'report';
}

/**
 * The evidence result (`schema/evidence-result.schema.json`).
 */
export interface EvidenceResult {
  /**
   * True when there are no findings and no problems.
   */
  pass: boolean;
  inputs: {
    head: string;
    runId: string;
    time: string;
    cases: number;
    profiles: string[];
  };
  subjects: SubjectReport[];
  findings: EvidenceFinding[];
  /**
   * Left out when there are none.
   */
  problems?: EvidenceProblem[];
  /**
   * Subject locators of enforced claims that no binding could check (see {@link EvidenceOptions.resolveSubjects}).
   */
  notChecked?: NotChecked[];
}

/**
 * Project-specific evidence rules, plugged in from the ledger's config
 * (`profiles: [...]`) or `--profile <file>`.
 *
 * - `requiresCover(subject)`: `true` requires a passing cover for a subject
 *   that doesn't need one by default (an open proposal, or a claim settled
 *   `enforced: false`). `false` or `undefined` leaves the default. A profile
 *   can only add requirements: a settled, enforced claim always needs a cover.
 * - `check(view, run, report)`: extra findings, given the ledger as read, the
 *   run, and the result so far (without other profiles' findings).
 */
export interface EvidenceProfile {
  id: string;
  version: string;
  requiresCover?(subject: EvidenceSubject): boolean | undefined;
  check?(
    view: LedgerView,
    run: CoversRun,
    report: EvidenceResult,
  ): ProfileFinding[] | Promise<ProfileFinding[]>;
}

export interface EvidenceOptions {
  profiles?: readonly EvidenceProfile[];
  /**
   * Module implementations: the ledger's required bindings check that subjects
   * resolve. One the ledger requires and this lacks is a problem, as in `check`.
   */
  modules?: ModuleRegistry | Iterable<AssuranceModule>;
  /**
   * Check that every subject of a settled, enforced claim resolves, through
   * the required binding for its scheme (`resolves`). A subject that doesn't
   * is an `unresolved-subject` finding; one no binding can check is listed in
   * `notChecked`. Default true; it has no effect without `modules`.
   */
  resolveSubjects?: boolean;
  /**
   * What else makes the check fail, such as what was found while loading the
   * ledger. The view's own failures are always included.
   */
  problems?: readonly EvidenceProblem[];
}

const ref = (c: CoversCase): CaseRef => ({
  file: c.file,
  name: c.name,
  ...(c.project ? { project: c.project } : {}),
});
/**
 * A case as shown in text: `<file> › <name>`, then ` [<project>]` when it has one.
 */
export const caseLabel = (c: CaseRef): string =>
  `${c.file} › ${c.name}${c.project ? ` [${c.project}]` : ''}`;
const article = (kind: string) =>
  /^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`;

/**
 * What a cover id stands for: a settled claim or an open proposal.
 */
export interface CoverTarget {
  kind: 'claim' | 'proposal';
  id: string;
}

/**
 * How a cover id resolved: to a subject, or invalid with a reason.
 */
export interface CoverResolution {
  target?: CoverTarget;
  invalid?: string;
}

/**
 * Resolve a cover id: it must name a settled claim or an open proposal; anything else makes the cover invalid.
 */
export function resolveCover(view: LedgerView, id: string): CoverResolution {
  const reason = invalidCoverReason(view, id);
  if (reason) return { invalid: reason };
  return {
    target: { kind: view.ids.get(id) === 'claim' ? 'claim' : 'proposal', id },
  };
}

/**
 * The subjects of an evidence check: settled claims (not withdrawn), then open proposals, in ledger order.
 */
export function evidenceSubjects(view: LedgerView): EvidenceSubject[] {
  const out: EvidenceSubject[] = [];
  for (const c of view.claims.values()) {
    if (c.withdrawn || !c.content) continue;
    out.push({
      kind: 'claim',
      id: c.id,
      content: c.content,
      ...(c.content.ext ? { ext: c.content.ext } : {}),
      decision: c.decision,
    });
  }
  for (const s of view.statements.values()) {
    const r = s.record;
    if (r.stance !== 'proposes' || !isOpen(s)) continue;
    out.push({
      kind: 'proposal',
      id: s.id,
      ...(r.proposal?.content ? { content: r.proposal.content } : {}),
      ...(r.ext ? { ext: r.ext } : {}),
      ...(r.about !== undefined ? { about: r.about } : {}),
      by: r.by,
    });
  }
  return out;
}

/**
 * Why a cover naming `id` is invalid, or undefined if it names a settled claim or an open proposal.
 */
export function invalidCoverReason(
  view: LedgerView,
  id: string,
): string | undefined {
  const kind = view.ids.get(id);
  if (kind === undefined)
    return `${id} is not in the ledger: not a settled claim or an open proposal`;
  if (kind === 'decision')
    return `${id} is a decision, not a claim or an open proposal`;
  if (kind === 'claim') {
    const c = view.claims.get(id);
    if (!c) return `${id} is not a settled claim`;
    return c.withdrawn ? `${id} was withdrawn in ${c.decision}` : undefined;
  }
  const s = view.statements.get(id);
  if (!s) return `${id} is not a valid statement`;
  if (s.record.stance !== 'proposes')
    return `${id} is ${article(s.record.stance === 'notes' ? 'note' : `${s.record.stance} statement`)}, not a proposal`;
  if (s.replacedBy)
    return `proposal ${id} was replaced by ${s.replacedBy}; cover ${s.replacedBy}`;
  if (s.answer?.outcome === 'accepted')
    return `proposal ${id} was accepted in ${s.answer.decision}${s.answer.claim ? ` as claim ${s.answer.claim}; cover ${s.answer.claim}` : ''}`;
  if (s.answer) return `proposal ${id} was declined in ${s.answer.decision}`;
  return undefined;
}

const passes = (r: EvidenceResult): boolean =>
  !r.findings.length && !r.problems?.length;

/**
 * Check a run's covers against a ledger.
 *
 * - Each settled claim with `enforced` not false needs at least one passing
 *   cover and no failing one: otherwise it is `uncovered` or `failing`.
 * - Open proposals need nothing, unless a profile requires covers for them;
 *   without covers they are listed as `untested`.
 * - A cover naming anything but a settled claim or an open proposal (a
 *   withdrawn claim, an answered proposal, a decision, an unknown id) is an
 *   `invalid-cover`, reported once per id.
 * - Skipped cases give no result.
 * - With `modules`, every subject of a settled, enforced claim must resolve
 *   through its binding (`unresolved-subject`); what no binding can check is
 *   listed in `notChecked`.
 * - Two open notes or objections with the same `ext.assurance.fingerprint`
 *   are a `duplicate-fingerprint`.
 * - Profiles may require covers where none is required by default, and add
 *   findings; they can't waive a requirement.
 *
 * `pass` is true when there are no findings and no problems: a ledger that is
 * not valid fails, whatever its covers say. Deterministic for a given ledger,
 * run and profiles.
 */
export async function checkEvidence(
  view: LedgerView,
  run: CoversRun,
  options: EvidenceOptions = {},
): Promise<EvidenceResult> {
  const profiles = options.profiles ?? [];
  const normalized = normalizeCoversRun(run);
  const findings: EvidenceFinding[] = [];
  const profileFinding = (
    p: EvidenceProfile,
    f: ProfileFinding,
  ): EvidenceFinding => ({
    kind: 'profile',
    profile: `${p.id}@${p.version}`,
    ...f,
  });
  const profileErrors: EvidenceFinding[] = [];

  const passing = new Map<string, CaseRef[]>();
  const failing = new Map<string, CaseRef[]>();
  const casesById = new Map<string, CoversCase[]>();
  const resolutions = new Map<string, CoverResolution>();
  for (const c of normalized.cases) {
    if (c.outcome === 'skipped') continue;
    for (const id of c.covers) {
      let res = resolutions.get(id);
      if (!res) {
        res = resolveCover(view, id);
        resolutions.set(id, res);
      }
      (casesById.get(id) ?? casesById.set(id, []).get(id))?.push(c);
      if (!res.target) continue;
      const into = c.outcome === 'passed' ? passing : failing;
      const list =
        into.get(res.target.id) ??
        into.set(res.target.id, []).get(res.target.id);
      // count each case once
      if (
        list &&
        !list.some(
          (x) =>
            x.file === c.file && x.name === c.name && x.project === c.project,
        )
      )
        list.push(ref(c));
    }
  }

  const subjects: SubjectReport[] = [];
  for (const s of evidenceSubjects(view)) {
    let required = s.kind === 'claim' && s.content?.enforced !== false;
    const votes: (boolean | undefined)[] = [];
    for (const p of profiles) {
      if (!p.requiresCover) continue;
      try {
        votes.push(p.requiresCover(s));
      } catch (e) {
        profileErrors.push(
          profileFinding(p, {
            subject: s.id,
            reason: `requiresCover threw: ${errorMessage(e)}`,
          }),
        );
      }
    }
    // a profile can only add a requirement, never waive one
    if (votes.includes(true)) required = true;
    const pass = passing.get(s.id) ?? [];
    const fail = failing.get(s.id) ?? [];
    const status: SubjectStatus = fail.length
      ? 'failing'
      : pass.length
        ? 'covered'
        : required
          ? 'uncovered'
          : 'untested';
    subjects.push({
      kind: s.kind,
      id: s.id,
      ...(s.decision ? { decision: s.decision } : {}),
      required,
      status,
      passing: pass,
      failing: fail,
    });
    const what = s.kind === 'claim' ? `claim ${s.id}` : `proposal ${s.id}`;
    if (required && status === 'uncovered')
      findings.push({
        kind: 'uncovered',
        subject: s.id,
        reason: `${what} requires a passing cover and has none`,
      });
    if (required && status === 'failing') {
      for (const c of fail)
        findings.push({
          kind: 'failing',
          subject: s.id,
          case: c,
          reason: `${what}: covering case failed: ${caseLabel(c)}`,
        });
    }
  }

  for (const [id, cases] of [...casesById].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const reason = resolutions.get(id)?.invalid;
    if (!reason) continue;
    findings.push({
      kind: 'invalid-cover',
      subject: id,
      case: ref(cases[0]),
      reason: `covers ${id}, but ${reason}${cases.length > 1 ? ` (${cases.length} cases)` : ''}`,
    });
  }

  const notChecked: NotChecked[] = [];
  if (options.modules !== undefined && options.resolveSubjects !== false) {
    findings.push(
      ...(await unresolvedSubjects(view, options.modules, notChecked)),
    );
  }
  findings.push(...duplicateFingerprints(view));

  const problems: EvidenceProblem[] = [
    ...(options.problems ?? []),
    ...[
      ...(options.modules === undefined
        ? []
        : moduleFailures(view, options.modules)),
      ...view.failures,
    ].map((f) => ({ kind: 'ledger' as const, ...f })),
  ];
  const result: EvidenceResult = {
    pass: false,
    inputs: {
      head: head({
        assuranceLedger: view.assuranceLedger,
        namespace: view.namespace,
        records: view.records,
      }),
      runId: normalized.runId,
      time: normalized.time,
      cases: normalized.cases.length,
      profiles: profiles.map((p) => `${p.id}@${p.version}`),
    },
    subjects,
    findings: [...findings, ...profileErrors],
    ...(problems.length ? { problems } : {}),
    ...(notChecked.length ? { notChecked } : {}),
  };
  const extra: EvidenceFinding[] = [];
  for (const p of profiles) {
    if (!p.check) continue;
    try {
      // a copy with nothing shared, so a profile that edits it changes nothing else
      const snapshot = validateEvidenceResult(
        JSON.parse(JSON.stringify({ ...result, pass: passes(result) })),
      );
      if (!snapshot.valid)
        throw new Error(
          `the result so far is not valid: ${snapshot.errors.join('; ')}`,
        );
      const out = await p.check(view, normalized, snapshot.value);
      if (!Array.isArray(out))
        throw new Error('check must return an array of findings');
      for (const f of out) {
        if (!f || typeof f.reason !== 'string' || !f.reason)
          throw new Error('a finding needs a reason');
        extra.push(profileFinding(p, sanitize(f)));
      }
    } catch (e) {
      extra.push(
        profileFinding(p, {
          reason: `check threw: ${errorMessage(e)}`,
        }),
      );
    }
  }
  result.findings.push(...extra);
  result.pass = passes(result);
  return result;
}

/**
 * Subjects of settled, enforced claims that don't resolve, through the
 * required binding for each scheme. Locators no binding can check go into
 * `notChecked`. A claim that isn't enforced isn't checked: it may describe
 * code not written yet.
 */
async function unresolvedSubjects(
  view: LedgerView,
  modules: ModuleRegistry | Iterable<AssuranceModule>,
  notChecked: NotChecked[],
): Promise<EvidenceFinding[]> {
  const bindings = requiredBindings(view.modules, toRegistry(modules));
  const out: EvidenceFinding[] = [];
  for (const c of view.claims.values()) {
    if (c.withdrawn || !c.content || c.content.enforced === false) continue;
    for (const locator of c.content.subjects ?? []) {
      const binding = bindingFor(bindings, locatorScheme(locator));
      if (!binding?.resolves) {
        notChecked.push({
          subject: c.id,
          locator,
          reason: binding
            ? `binding ${binding.id}@${binding.version} can't check targets`
            : `no required binding for scheme ${locatorScheme(locator) || '(none)'}`,
        });
        continue;
      }
      let r: ResolveResult;
      try {
        r = await binding.resolves(locator);
      } catch (e) {
        r = {
          status: 'not-checked',
          reason: `resolves threw: ${errorMessage(e)}`,
        };
      }
      if (r.status === 'unresolved')
        out.push({
          kind: 'unresolved-subject',
          subject: c.id,
          reason: `claim ${c.id}: subject ${locator} doesn't resolve: ${r.reason}`,
        });
      else if (r.status === 'not-checked')
        notChecked.push({ subject: c.id, locator, reason: r.reason });
    }
  }
  return out;
}

/**
 * Open notes and objections that share a fingerprint (`ext.assurance.fingerprint`) with an earlier open one.
 */
function duplicateFingerprints(view: LedgerView): EvidenceFinding[] {
  const first = new Map<string, string>();
  const out: EvidenceFinding[] = [];
  for (const s of view.statements.values()) {
    const r = s.record;
    if ((r.stance !== 'notes' && r.stance !== 'opposes') || !isOpen(s))
      continue;
    const fp = r.ext?.assurance?.fingerprint;
    if (typeof fp !== 'string' || !fp) continue;
    const earlier = first.get(fp);
    if (earlier === undefined) first.set(fp, s.id);
    else
      out.push({
        kind: 'duplicate-fingerprint',
        subject: s.id,
        reason: `${s.id} has fingerprint ${fp}, as the open ${earlier} does: answer one of them, or replace it`,
      });
  }
  return out;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const nonEmpty = (x: unknown): x is string =>
  typeof x === 'string' && x.length > 0;

/**
 * A profile's finding in the result's shape: a subject that isn't an id, or a malformed case, moves into the reason.
 */
function sanitize(f: ProfileFinding): ProfileFinding {
  let reason = f.reason;
  const out: ProfileFinding = { reason };
  if (f.subject !== undefined) {
    if (typeof f.subject === 'string' && ID.test(f.subject))
      out.subject = f.subject;
    else reason = `${String(f.subject)}: ${reason}`;
  }
  const c: unknown = f.case; // a profile is code from the repository: its shape isn't certain
  if (c !== undefined) {
    if (isObject(c) && nonEmpty(c.file) && nonEmpty(c.name))
      out.case = {
        file: c.file,
        name: c.name,
        ...(nonEmpty(c.project) ? { project: c.project } : {}),
      };
    else reason = `${reason} (case: ${JSON.stringify(c)})`;
  }
  out.reason = reason;
  return out;
}

const PROFILE_ID = /^[a-z][a-z0-9-]*$/;
const PROFILE_VERSION = /^[0-9][A-Za-z0-9.+-]*$/;

/**
 * Check that a list of profiles has the shape of {@link EvidenceProfile}:
 * an id and version like a module's, optional functions, and no id given
 * twice. Returns the problems found; an empty list means it is valid.
 */
export function profileProblems(list: unknown, from = 'profiles'): string[] {
  if (!Array.isArray(list)) return [`${from} must be an array`];
  const problems: string[] = [];
  const seen = new Set<string>();
  list.forEach((p, i) => {
    const where = `${from}[${i}]`;
    if (!isObject(p)) {
      problems.push(`${where} is not an object`);
      return;
    }
    const prof = p;
    if (typeof prof.id !== 'string' || !PROFILE_ID.test(prof.id))
      problems.push(`${where}: id must be a name such as my-project`);
    else if (seen.has(prof.id))
      problems.push(`${where}: profile ${prof.id} is given twice`);
    else seen.add(prof.id);
    if (typeof prof.version !== 'string' || !PROFILE_VERSION.test(prof.version))
      problems.push(`${where}: version must be a version such as 0.1`);
    if (
      prof.requiresCover !== undefined &&
      typeof prof.requiresCover !== 'function'
    )
      problems.push(`${where}: requiresCover must be a function`);
    if (prof.check !== undefined && typeof prof.check !== 'function')
      problems.push(`${where}: check must be a function`);
    // not a hook: a cover names a settled claim or an open proposal, and nothing else
    if (prof.resolveCover !== undefined)
      problems.push(
        `${where}: resolveCover is not supported; a cover must name a settled claim or an open proposal`,
      );
  });
  return problems;
}

/**
 * Whether a list is one of valid profiles: {@link profileProblems} finds nothing wrong with it.
 */
export function isProfileList(list: unknown): list is EvidenceProfile[] {
  return profileProblems(list).length === 0;
}

/**
 * A text summary of an evidence result.
 */
export function renderEvidence(
  result: EvidenceResult,
  namespace?: string,
): string {
  const claims = result.subjects.filter((s) => s.kind === 'claim');
  const proposals = result.subjects.filter((s) => s.kind === 'proposal');
  const n = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`;
  const lines = [
    `${result.pass ? 'PASS' : 'FAIL'}  evidence${namespace ? ` for ${namespace}` : ''}: ${n(claims.length, 'claim')} (${claims.filter((c) => c.required).length} require covers), ${n(proposals.length, 'open proposal')} (${proposals.filter((p) => p.required).length} require covers)`,
    `run       ${result.inputs.runId} (${n(result.inputs.cases, 'case')}, ${result.inputs.time})`,
    `head      ${result.inputs.head}`,
  ];
  if (result.inputs.profiles.length)
    lines.push(`profiles  ${result.inputs.profiles.join(', ')}`);
  const counts = new Map<string, number>();
  for (const s of result.subjects)
    counts.set(s.status, (counts.get(s.status) ?? 0) + 1);
  lines.push(
    `covers    ${['covered', 'failing', 'uncovered', 'untested'].map((s) => `${s} ${counts.get(s) ?? 0}`).join(', ')}`,
  );
  if (result.problems?.length) {
    const kinds = result.problems.map((p) => p.kind);
    lines.push(
      `problems  ${[...new Set(kinds)].map((k) => `${k} ${kinds.filter((x) => x === k).length}`).join(', ')}`,
    );
  }
  for (const f of result.findings) {
    const label = f.kind === 'profile' ? `profile ${f.profile}` : f.kind;
    lines.push(
      `  ${label}${f.subject ? ` [${f.subject}]` : ''}: ${f.reason}${f.kind === 'invalid-cover' && f.case ? ` (${caseLabel(f.case)})` : f.kind === 'profile' && f.case ? ` (${caseLabel(f.case)})` : ''}`,
    );
  }
  const untested = result.subjects
    .filter((s) => s.status === 'untested')
    .map((s) => s.id);
  if (untested.length) lines.push(`untested  ${untested.join(', ')}`);
  if (result.notChecked?.length) {
    lines.push(
      `not checked  ${n(result.notChecked.length, 'subject')} (they may not resolve)`,
    );
    for (const x of result.notChecked)
      lines.push(`  [${x.subject}] ${x.locator}: ${x.reason}`);
  }
  return lines.join('\n');
}
