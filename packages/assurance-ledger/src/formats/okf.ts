import { digest } from '../digest';
import type { ExportedView } from '../export-view';
import { errorMessage, isObject } from '../guards';
import { type ClaimState, type LedgerView } from '../reader';
import type { DecisionRecord, PrincipalKind } from '../types';

import {
  FormatError,
  type FormatFile,
  type FormatImport,
  type FormatItem,
  type FormatModule,
} from './format';
import {
  OKF_DIGEST_VERSION,
  type OkfDocument,
  okfDigest,
  oneLine,
  parseOkf,
  renderOkf,
  splitOkf,
  textField,
} from './okf-document';

const OKF_VERSION = '0.3';
const INDEX = 'index.md';
/**
 * The extension keys this package writes (OKF §4.1).
 */
const KEY = {
  namespace: 'x-alr-namespace',
  claim: 'x-alr-claim',
  decision: 'x-alr-decision',
  consequence: 'x-alr-consequence',
  enforced: 'x-alr-enforced',
  subjects: 'x-alr-subjects',
  mirror: 'x-alr-mirror',
  dependsOn: 'x-alr-depends-on',
} as const;

/**
 * Outside text as a quotation: one line, in quotes, at most 200 characters.
 */
function quoted(text: string): string {
  const chars = [...oneLine(text)];
  return JSON.stringify(
    chars.length > 200 ? `${chars.slice(0, 199).join('')}…` : chars.join(''),
  );
}

/**
 * An actor (OKF §7).
 */
const ACTOR = /^([^\s/:]+\/\S+|[A-Za-z][A-Za-z0-9+.-]*:\S+)$/;

/**
 * The file each claim is written to: `<id>.md`, unless that is reserved (OKF
 * §3.1), too long, or differs only by case from an earlier claim's. A claim's
 * file never changes from one export to the next, because only the claims
 * settled before it, among those exported, decide it.
 */
function claimFiles(view: LedgerView): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const id of view.claims.keys()) {
    // no id starts with `_`
    let name = /^(index|log)$/i.test(id) ? `_${id}` : id;
    if (name.length > 200 || taken.has(name.toLowerCase()))
      name = `${name.slice(0, 200)}_${digest(id).slice(-12)}`;
    taken.add(name.toLowerCase());
    out.set(id, `${name}.md`);
  }
  return out;
}

/**
 * Every principal's kind, including those no longer on the roster.
 */
function principalKinds(view: LedgerView): Map<string, PrincipalKind> {
  const out = new Map<string, PrincipalKind>();
  for (const { record } of view.decisions.values())
    for (const p of record.sets?.roster?.add ?? []) out.set(p.id, p.kind);
  return out;
}

/**
 * Who wrote a claim's current text, as an OKF actor (§7): the author of the
 * proposal its decision accepted with that text. Undefined when the ledger
 * doesn't say; accepting a text is not writing it.
 */
function author(
  view: LedgerView,
  kinds: ReadonlyMap<string, PrincipalKind>,
  c: ClaimState,
  decision: DecisionRecord,
): string | undefined {
  for (const a of decision.answers ?? []) {
    if (a.outcome !== 'accepted' || a.claim !== c.id) continue;
    const s = view.statements.get(a.statement);
    if (!s || s.tier === 'unattributed') continue;
    const { by, proposal } = s.record;
    const kind = kinds.get(by);
    if (kind && c.content && proposal?.content?.text === c.content.text)
      return `${kind}:${by}`;
  }
  return undefined;
}

const NOT_IN_FORCE = 'Decided, not yet in force';

/**
 * One claim as an OKF concept.
 */
function claimDocument(
  view: LedgerView,
  kinds: ReadonlyMap<string, PrincipalKind>,
  fileNames: ReadonlyMap<string, string>,
  c: ClaimState,
  decision: DecisionRecord,
): OkfDocument {
  const content = c.content ?? c.lastContent;
  const text = content?.text ?? '';
  const acceptors = decision.acceptedBy.map((a) => a.principal);
  const because = decision.settles?.find((s) => s.claim === c.id)?.because;
  const by = author(view, kinds, c, decision);
  const lines = ['', text, '', '# Decision', ''];
  if (c.content?.enforced === false) lines.push(`${NOT_IN_FORCE}.`, '');
  lines.push(
    `${c.withdrawn ? 'Withdrawn' : 'Settled'} by \`${decision.id}\`${decision.title ? ` (${oneLine(decision.title)})` : ''}, accepted by ${acceptors.map((a) => `\`${a}\``).join(', ')}.`,
  );
  if (!c.withdrawn)
    lines.push('', 'Accepted as a commitment; not evidence that it holds.');
  if (because) lines.push('', because);
  if (content?.dependsOn?.length)
    lines.push(
      '',
      '# Depends on',
      '',
      ...content.dependsOn.map((id) => {
        const file = fileNames.get(id);
        if (file) return `* [${id}](./${file})`;
        // another ledger's claim, `<namespace>/<id>`, is never in an export
        return id.includes('/') ? `* ${id}` : `* ${id} (not in this export)`;
      }),
    );
  lines.push('');
  return {
    frontmatter: {
      type: 'Claim',
      title: c.id,
      description: oneLine(text),
      status: c.withdrawn ? 'deprecated' : 'stable',
      ...(by ? { generated: { by, at: decision.at } } : {}),
      verified: acceptors.map((a) => ({ by: `human:${a}`, at: decision.at })),
      [KEY.namespace]: view.namespace,
      [KEY.claim]: c.id,
      [KEY.decision]: decision.id,
      ...(content
        ? {
            [KEY.consequence]: content.consequence,
            [KEY.enforced]: content.enforced !== false,
          }
        : {}),
      ...(content?.subjects?.length
        ? { [KEY.subjects]: content.subjects }
        : {}),
      ...(content?.mirror ? { [KEY.mirror]: content.mirror } : {}),
      ...(content?.dependsOn?.length
        ? { [KEY.dependsOn]: content.dependsOn }
        : {}),
    },
    body: lines.join('\n'),
  };
}

/**
 * The index's frontmatter: the last export's as it is now, so that what was
 * added to it stays (OKF §8.1), with only `okf_version` brought up to date.
 */
function indexFrontmatter(
  view: ExportedView,
  previous: string | undefined,
): string {
  const kept = previous === undefined ? undefined : splitOkf(previous)?.yaml;
  if (previous === undefined || kept === undefined)
    return [
      `okf_version: ${JSON.stringify(OKF_VERSION)}`,
      `title: ${JSON.stringify(`${view.namespace} claims`)}`,
      `description: ${JSON.stringify(`${view.narrowed?.claims === undefined ? `What the ${view.namespace} project has decided` : `Selected claims of the ${view.namespace} project`}, one document per claim, exported from its Assurance Ledger.`)}`,
    ].join('\n');
  let now: OkfDocument | undefined;
  try {
    now = parseOkf(previous);
  } catch (e) {
    throw new FormatError(
      `${INDEX}: ${errorMessage(e)}; fix it, or delete the file to have it written again`,
    );
  }
  if (now?.frontmatter.okf_version === OKF_VERSION) return kept;
  const others = kept.split('\n').filter((l) => !/^okf_version\s*:/.test(l));
  return [`okf_version: ${JSON.stringify(OKF_VERSION)}`, ...others].join('\n');
}

/**
 * What the export leaves out, for the index's body: its frontmatter is kept
 * from one export to the next, so it can't be relied on to say so.
 */
function narrowedNotice({ claims, narrowed }: ExportedView): string[] {
  const out: string[] = [];
  const leftOut = narrowed?.claims;
  if (leftOut !== undefined) {
    const total = claims.size + leftOut;
    out.push(
      `${leftOut ? '**This export is partial.** ' : ''}Its claims were selected by id: it holds ${claims.size} of the ledger's ${total}, withdrawn ones included, and ${leftOut} ${leftOut === 1 ? 'was' : 'were'} left out.`,
      '',
    );
  }
  if (narrowed?.subjects)
    out.push('What each claim constrains (its subjects) was left out.', '');
  return out;
}

/**
 * The bundle's index: every claim, with a link to its document.
 */
function indexText(
  view: ExportedView,
  fileNames: ReadonlyMap<string, string>,
  previous: string | undefined,
): string {
  const section = (heading: string, claims: ClaimState[]) =>
    claims.length
      ? [
          `# ${heading}`,
          '',
          ...claims.map(
            (c) =>
              `* [${c.id}](claims/${fileNames.get(c.id)}) - ${c.content?.enforced === false ? `(${NOT_IN_FORCE}) ` : ''}${oneLine((c.content ?? c.lastContent)?.text ?? '')}`,
          ),
          '',
        ]
      : [];
  const all = [...view.claims.values()];
  return [
    '---',
    indexFrontmatter(view, previous),
    '---',
    '',
    ...narrowedNotice(view),
    ...section(
      'Claims',
      all.filter((c) => !c.withdrawn),
    ),
    ...section(
      'Withdrawn',
      all.filter((c) => c.withdrawn),
    ),
  ].join('\n');
}

/**
 *
 */
function exportOkf(
  view: ExportedView,
  previous: ReadonlyMap<string, string>,
): FormatFile[] {
  const kinds = principalKinds(view);
  const fileNames = claimFiles(view);
  const files = [
    { path: INDEX, text: indexText(view, fileNames, previous.get(INDEX)) },
  ];
  for (const c of view.claims.values()) {
    const decision = view.decisions.get(c.decision)?.record;
    if (!decision) continue;
    files.push({
      path: `claims/${fileNames.get(c.id)}`,
      text: renderOkf(claimDocument(view, kinds, fileNames, c, decision)),
    });
  }
  return files;
}

/**
 * An OKF timestamp (§5) as milliseconds; NaN when it isn't one.
 */
function instant(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value))
    return Date.parse(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(
    value,
  )
    ? Date.parse(value)
    : NaN;
}

/**
 * What the frontmatter says about review and lifecycle, for the reviewer (OKF
 * §5). Anyone could have written it, so it is quoted, and only what has the
 * right form is passed on.
 */
function notesOf(frontmatter: Record<string, unknown>): string[] {
  const notes: string[] = [];
  const { generated, verified } = frontmatter;
  const events: unknown[] = Array.isArray(verified) ? verified : [verified];
  for (const e of events) {
    if (!isObject(e) || typeof e.by !== 'string' || !ACTOR.test(e.by)) continue;
    const at = instant(e.at);
    if (Number.isNaN(at)) continue;
    // a verification older than the last change doesn't count (§5.3)
    const outdated = isObject(generated) && at < instant(generated.at);
    notes.push(
      `verified there by ${quoted(e.by)} at ${String(e.at)}${outdated ? ', before its last change' : ''}`,
    );
  }
  const status = textField(frontmatter, 'status');
  if (status && status !== 'stable')
    notes.push(`its status is ${quoted(status)}`);
  const by = textField(frontmatter, 'superseded_by');
  if (by) notes.push(`superseded by ${quoted(by)}`);
  const stale = textField(frontmatter, 'stale_after');
  if (stale && !Number.isNaN(instant(stale)))
    notes.push(`due for review from ${stale}`);
  return notes;
}

/**
 *
 */
function importOkf(files: readonly FormatFile[]): FormatImport {
  const out: FormatImport = { items: [], problems: [] };
  for (const { path, text } of files) {
    // reserved at every level (§3.1)
    if (/(^|\/)(index|log)\.md$/.test(path)) continue;
    try {
      const doc = parseOkf(text);
      // no frontmatter or no type: not a concept (§3.2)
      if (!doc || !textField(doc.frontmatter, 'type')) continue;
      const title = textField(doc.frontmatter, 'title');
      const description = textField(doc.frontmatter, 'description');
      const namespace = textField(doc.frontmatter, KEY.namespace);
      const claim = textField(doc.frontmatter, KEY.claim);
      const item: FormatItem = {
        // the same name on every system, however it stores accents
        key: path.replace(/\.md$/, '').normalize('NFC'),
        path,
        digest: okfDigest(doc),
        notes: notesOf(doc.frontmatter),
        ...(textField(doc.frontmatter, 'status') === 'deprecated'
          ? { retired: true }
          : {}),
        ...(title ? { title: oneLine(title) } : {}),
        ...(description ? { text: oneLine(description) } : {}),
        ...(namespace && claim ? { exported: { namespace, claim } } : {}),
      };
      out.items.push(item);
    } catch (e) {
      out.problems.push({ path, reason: errorMessage(e) });
    }
  }
  return out;
}

/**
 * Open Knowledge Format v0.3.
 *
 * - Export: a bundle with one concept per claim under `claims/`, and an
 *   `index.md`. A claim's text is its `description`; what OKF has no field for
 *   goes in `x-alr-*` keys. Each acceptance is written as a `verified` event,
 *   the nearest thing OKF has.
 * - Import: each concept is an item. Its `description` is the proposed text.
 */
export const okfFormat: FormatModule = {
  id: 'okf',
  version: OKF_VERSION,
  digestVersion: OKF_DIGEST_VERSION,
  export: exportOkf,
  import: importOkf,
  accepts: (path) => path.endsWith('.md'),
  // the binding reads a `#` as the start of a fragment
  mirrorLocator: (path) => (/[#\r\n]/.test(path) ? undefined : `okf:${path}`),
};
