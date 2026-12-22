import type { CaseOutcome, CoversRun } from './covers-run';
import { head } from './digest';
import { resolveCover } from './evidence';
import { mirrorStatus } from './mirrors';
import {
  type AssuranceModule,
  type ModuleRegistry,
  toRegistry,
} from './modules';
import { type LedgerView, firstDecision, isOpen } from './reader';
import type { ClaimContent, Ext, MirrorStatus, Tier } from './types';

export interface ReportCover {
  file: string;
  name: string;
  project?: string;
  outcome: CaseOutcome;
}

export interface ReportClaim {
  id: string;
  /**
   * The claim's group under `groupBy` (see {@link ReportOptions.groupBy}); absent when it has none.
   */
  group?: string;
  status: 'settled' | 'withdrawn';
  /**
   * The latest settling decision.
   */
  decision: string;
  /**
   * That decision's `at`.
   */
  decisionAt: string;
  /**
   * The decision that first settled the claim, when a later one superseded it.
   */
  firstDecision?: string;
  /**
   * That decision's `at`.
   */
  firstDecisionAt?: string;
  enforced?: boolean;
  text?: string;
  consequence?: number;
  subjects?: string[];
  dependsOn?: string[];
  source?: string;
  mirror?: MirrorStatus;
  /**
   * With a run: the cases that cover the claim (skipped cases give none).
   */
  covers?: ReportCover[];
}

export interface ReportProposal {
  id: string;
  /**
   * The proposal's `at`.
   */
  at: string;
  by: string;
  tier: Tier;
  about?: string;
  text?: string;
  withdraw?: true;
  reason: string;
  /**
   * The statement's `ext`, flattened to `module.path=value`, sorted.
   */
  labels: string[];
  covers?: ReportCover[];
}

export interface ReportDeclined {
  id: string;
  /**
   * The proposal's `at`.
   */
  at: string;
  by: string;
  tier: Tier;
  about?: string;
  text?: string;
  withdraw?: true;
  decision: string;
  /**
   * The declining decision's `at`.
   */
  decisionAt: string;
  reason: string;
}

export interface ReportNote {
  id: string;
  /**
   * The statement's `at`.
   */
  at: string;
  stance: 'notes' | 'opposes';
  by: string;
  tier: Tier;
  about?: string;
  content?: string;
  fingerprint?: string;
  labels: string[];
  status: 'open' | 'accepted' | 'declined';
  decision?: string;
  /**
   * The answering decision's `at`, when answered.
   */
  decisionAt?: string;
  reason?: string;
}

/**
 * The report: every claim, open and declined proposal, and note, with the cases covering them, from the ledger and a run.
 */
export interface Report {
  namespace: string;
  head: string;
  groupBy?: string;
  claims: ReportClaim[];
  open: ReportProposal[];
  declined: ReportDeclined[];
  notes: ReportNote[];
}

export interface ReportOptions {
  /**
   * A covers run: each claim and open proposal lists the cases covering it.
   */
  run?: CoversRun;
  /**
   * What to group claims by: a dot path into the claim's content (such as
   * `consequence` or `ext.<module>.<field>`), or `id:<regex>`, which groups by
   * the regex's first capture group (or whole match) in the claim id, such as
   * `id:^([^-]+)` for the id up to its first `-`.
   */
  groupBy?: string;
  /**
   * Read mirrors from this outside state (needs the bindings in `modules`).
   */
  outsideState?: string;
  modules?: ModuleRegistry | Iterable<AssuranceModule>;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 *
 */
function at(value: unknown, path: string): unknown {
  let v = value;
  for (const key of path.split('.')) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    v = (v as Record<string, unknown>)[key];
  }
  return v;
}

const scalar = (v: unknown): string =>
  typeof v === 'string' ? v : JSON.stringify(v);

/**
 * Thrown for a `groupBy` that is neither a dot path nor `id:<regex>` with a valid regex.
 */
export class GroupByError extends Error {}

/**
 * The grouping function for `groupBy`: a claim's group from its id and
 * content, or undefined. Throws {@link GroupByError} for a malformed value.
 */
export function groupFunction(
  groupBy: string | undefined,
): (id: string, content: ClaimContent | undefined) => string | undefined {
  if (groupBy === undefined) return () => undefined;
  if (groupBy.startsWith('id:')) {
    const source = groupBy.slice(3);
    if (!source)
      throw new GroupByError(
        '--group-by id: needs a regex, such as id:^([^-]+)',
      );
    let re: RegExp;
    try {
      re = new RegExp(source);
    } catch (e) {
      throw new GroupByError(
        `--group-by ${groupBy}: not a valid regex: ${(e as Error).message}`,
      );
    }
    return (id) => {
      const m = id.match(re);
      return m ? (m[1] ?? m[0]) : undefined;
    };
  }
  if (!/^[^.]+(\.[^.]+)*$/.test(groupBy))
    throw new GroupByError(
      `--group-by takes a dot path such as consequence, or id:<regex>, not ${groupBy}`,
    );
  return (_id, content) => {
    const g = at(content, groupBy);
    return g !== undefined ? scalar(g) : undefined;
  };
}

/**
 * Flatten `ext` to sorted `module.path=value` labels. Arrays are joined with `,`.
 */
export function extLabels(ext: Ext | undefined): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, x] of Object.entries(v as Record<string, unknown>))
        walk(x, path ? `${path}.${k}` : k);
    } else if (Array.isArray(v)) out.push(`${path}=${v.map(scalar).join(',')}`);
    else out.push(`${path}=${scalar(v)}`);
  };
  walk(ext ?? {}, '');
  return out.sort(cmp);
}

/**
 * Cover id -> the subject id it resolves to (or undefined if invalid), memoized per report.
 */
type Resolver = (coverId: string) => string | undefined;

/**
 *
 */
function coversOf(
  run: CoversRun | undefined,
  id: string,
  resolve: Resolver,
): ReportCover[] | undefined {
  if (!run) return undefined;
  const seen = new Map<string, ReportCover>();
  for (const c of run.cases) {
    if (c.outcome === 'skipped' || !c.covers.some((k) => resolve(k) === id))
      continue;
    const cover: ReportCover = {
      file: c.file,
      name: c.name,
      ...(c.project ? { project: c.project } : {}),
      outcome: c.outcome,
    };
    seen.set(JSON.stringify(cover), cover);
  }
  return [...seen.values()].sort(
    (a, b) =>
      cmp(a.file, b.file) ||
      cmp(a.name, b.name) ||
      cmp(a.project ?? '', b.project ?? '') ||
      cmp(a.outcome, b.outcome),
  );
}

const proposed = (content: ClaimContent | undefined) =>
  content ? { text: content.text } : {};

/**
 * Build the report from a ledger already read. Deterministic: sorted, with
 * no run ids and no times but the records' own `at`, written as recorded.
 */
export async function buildReport(
  view: LedgerView,
  options: ReportOptions = {},
): Promise<Report> {
  const registry = toRegistry(options.modules);
  const memo = new Map<string, string | undefined>();
  const resolve: Resolver = (k) => {
    if (!memo.has(k)) memo.set(k, resolveCover(view, k).target?.id);
    return memo.get(k);
  };
  const decisionAt = (id: string) => view.decisions.get(id)?.record.at ?? '';
  const groupOf = groupFunction(options.groupBy);
  const claims: ReportClaim[] = [];
  for (const c of view.claims.values()) {
    const content = c.withdrawn ? c.lastContent : c.content;
    const g = groupOf(c.id, content);
    const item: ReportClaim = {
      id: c.id,
      ...(g !== undefined ? { group: g } : {}),
      status: c.withdrawn ? 'withdrawn' : 'settled',
      decision: c.decision,
      decisionAt: decisionAt(c.decision),
    };
    const first = firstDecision(c);
    if (first !== c.decision) {
      item.firstDecision = first;
      item.firstDecisionAt = decisionAt(first);
    }
    if (!c.withdrawn && c.content) {
      const k = c.content;
      item.enforced = k.enforced !== false;
      item.text = k.text;
      item.consequence = k.consequence;
      if (k.subjects?.length) item.subjects = [...k.subjects];
      if (k.dependsOn?.length) item.dependsOn = [...k.dependsOn];
      if (k.source) {
        item.source = k.source;
        if (options.outsideState)
          item.mirror = await mirrorStatus(
            view,
            registry,
            k,
            options.outsideState,
          );
      }
      const covers = coversOf(options.run, c.id, resolve);
      if (covers) item.covers = covers;
    }
    claims.push(item);
  }
  claims.sort((a, b) => {
    if (a.group !== b.group) {
      if (a.group === undefined) return 1;
      if (b.group === undefined) return -1;
      return cmp(a.group, b.group);
    }
    return cmp(a.id, b.id);
  });

  const open: ReportProposal[] = [];
  const declined: ReportDeclined[] = [];
  const notes: ReportNote[] = [];
  for (const s of view.statements.values()) {
    const r = s.record;
    const about = r.about !== undefined ? { about: r.about } : {};
    if (r.stance === 'proposes' && r.proposal) {
      const p = r.proposal;
      const what = {
        ...proposed(p.content),
        ...(p.withdraw ? { withdraw: true as const } : {}),
      };
      if (isOpen(s)) {
        const covers = coversOf(options.run, s.id, resolve);
        open.push({
          id: s.id,
          at: r.at,
          by: r.by,
          tier: s.tier,
          ...about,
          ...what,
          reason: p.reason,
          labels: extLabels(r.ext),
          ...(covers ? { covers } : {}),
        });
      } else if (s.answer?.outcome === 'declined') {
        declined.push({
          id: s.id,
          at: r.at,
          by: r.by,
          tier: s.tier,
          ...about,
          ...what,
          decision: s.answer.decision,
          decisionAt: decisionAt(s.answer.decision),
          reason: s.answer.reason,
        });
      }
    } else if (
      (r.stance === 'notes' || r.stance === 'opposes') &&
      !s.replacedBy
    ) {
      const fp = at(r.ext, 'assurance.fingerprint');
      notes.push({
        id: s.id,
        at: r.at,
        stance: r.stance,
        by: r.by,
        tier: s.tier,
        ...about,
        ...(r.content !== undefined ? { content: r.content } : {}),
        ...(typeof fp === 'string' ? { fingerprint: fp } : {}),
        labels: extLabels(r.ext).filter(
          (l) => !l.startsWith('assurance.fingerprint='),
        ),
        status: s.answer ? s.answer.outcome : 'open',
        ...(s.answer
          ? {
              decision: s.answer.decision,
              decisionAt: decisionAt(s.answer.decision),
              reason: s.answer.reason,
            }
          : {}),
      });
    }
  }
  const byId = <T extends { id: string }>(a: T, b: T) => cmp(a.id, b.id);
  return {
    namespace: view.namespace,
    head: head({
      assuranceLedger: view.assuranceLedger,
      namespace: view.namespace,
      records: view.records,
    }),
    ...(options.groupBy ? { groupBy: options.groupBy } : {}),
    claims,
    open: open.sort(byId),
    declined: declined.sort(byId),
    notes: notes.sort(byId),
  };
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();
const quote = (s: string) => s.split('\n').map((l) => (l ? `> ${l}` : '>'));
const code = (s: string) => `\`${s.replace(/`/g, "'")}\``;
const coverLine = (c: ReportCover) =>
  `  - ${c.file} › ${oneLine(c.name)}${c.project ? ` [${c.project}]` : ''} (${c.outcome})`;

/**
 *
 */
function coverLines(covers: ReportCover[] | undefined): string[] {
  if (!covers) return [];
  return covers.length
    ? ['- covers:', ...covers.map(coverLine)]
    : ['- covers: none'];
}

/**
 * Render the report as markdown, for committing and diffing. Deterministic.
 * It leaves out the ledger's head, so two changes that each append records
 * don't conflict on it; regenerating the report is its staleness check. The
 * JSON form keeps the head.
 */
export function renderReportMarkdown(
  report: Report,
  options: { run?: boolean } = {},
): string {
  const settled = report.claims.filter((c) => c.status === 'settled').length;
  const lines: string[] = [
    `# ${report.namespace} assurance report`,
    '',
    `Generated by \`assurance-ledger report\` from the ledger${options.run ? ' and a covers run' : ''}. Do not edit.`,
    '',
    `- claims: ${settled} settled, ${report.claims.length - settled} withdrawn · open proposals: ${report.open.length} · declined proposals: ${report.declined.length} · notes and objections: ${report.notes.length}`,
    '',
    '## Claims',
  ];
  let group: string | undefined | null = null;
  const level = report.groupBy ? '####' : '###';
  for (const c of report.claims) {
    if (report.groupBy && c.group !== group) {
      group = c.group;
      const name = c.group === undefined ? '(none)' : oneLine(c.group);
      lines.push(
        '',
        `### ${report.groupBy.startsWith('id:') ? name : `${report.groupBy}: ${name}`}`,
      );
    }
    lines.push('', `${level} ${c.id}`, '');
    if (c.status === 'withdrawn') {
      lines.push(
        `- status: withdrawn · decision: ${c.decision} (${c.decisionAt})`,
      );
      continue;
    }
    lines.push(
      `- status: settled · enforced: ${c.enforced} · decision: ${c.decision} (${c.decisionAt}) · consequence: ${c.consequence}`,
    );
    if (c.firstDecision)
      lines.push(
        `- first settled by: ${c.firstDecision} (${c.firstDecisionAt})`,
      );
    if (c.subjects)
      lines.push(`- subjects: ${c.subjects.map(code).join(', ')}`);
    if (c.dependsOn) lines.push(`- dependsOn: ${c.dependsOn.join(', ')}`);
    if (c.source)
      lines.push(
        `- source: ${code(c.source)}${c.mirror ? ` · mirror: ${c.mirror}` : ''}`,
      );
    lines.push(...coverLines(c.covers));
    if (c.text !== undefined) lines.push('', ...quote(c.text));
  }
  if (!report.claims.length) lines.push('', 'None.');

  lines.push('', '## Open proposals');
  for (const p of report.open) {
    lines.push(
      '',
      `### ${p.id}`,
      '',
      `- by: ${p.by} (${p.tier}) · at: ${p.at}${p.about ? ` · about: ${p.about}` : ''}`,
    );
    if (p.labels.length)
      lines.push(`- labels: ${p.labels.map(code).join(', ')}`);
    lines.push(`- reason: ${oneLine(p.reason)}`, ...coverLines(p.covers));
    lines.push(
      '',
      ...(p.withdraw
        ? [`> withdraw ${p.about ?? ''}`.trimEnd()]
        : quote(p.text ?? '')),
    );
  }
  if (!report.open.length) lines.push('', 'None.');

  lines.push('', '## Declined proposals');
  for (const d of report.declined) {
    lines.push(
      '',
      `### ${d.id}`,
      '',
      `- by: ${d.by} (${d.tier}) · at: ${d.at}${d.about ? ` · about: ${d.about}` : ''}`,
      `- declined in ${d.decision} (${d.decisionAt}): ${oneLine(d.reason)}`,
    );
    lines.push(
      '',
      ...(d.withdraw
        ? [`> withdraw ${d.about ?? ''}`.trimEnd()]
        : quote(d.text ?? '')),
    );
  }
  if (!report.declined.length) lines.push('', 'None.');

  lines.push('', '## Notes and objections');
  for (const n of report.notes) {
    lines.push(
      '',
      `### ${n.id}`,
      '',
      `- ${n.stance} · by: ${n.by} (${n.tier}) · at: ${n.at}${n.about ? ` · about: ${n.about}` : ''}`,
    );
    lines.push(
      n.status === 'open'
        ? '- status: open'
        : `- status: ${n.status} in ${n.decision} (${n.decisionAt}): ${oneLine(n.reason ?? '')}`,
    );
    if (n.fingerprint) lines.push(`- fingerprint: ${code(n.fingerprint)}`);
    if (n.labels.length)
      lines.push(`- labels: ${n.labels.map(code).join(', ')}`);
    if (n.content !== undefined) lines.push('', ...quote(n.content));
  }
  if (!report.notes.length) lines.push('', 'None.');
  return `${lines.join('\n')}\n`;
}
