#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  AuthoringError,
  type DecisionDraftInput,
  DuplicateFindingError,
  PLACEHOLDER,
  draftDecision,
  draftFinding,
  draftProposal,
  draftRejection,
  placeholderPaths,
  proposalContent,
  recordFileName,
  recordTime,
  sponsorStatement,
} from './authoring';
import { builtinModules } from './bindings';
import { buildBrief } from './brief';
import { changedPaths, locatorsForPaths } from './changed';
import {
  type CheckOptions,
  type CheckOutcome,
  checkLedger,
  formFailures,
  missingModules,
} from './checker';
import { type CoversRun, CoversRunError, loadCoversRuns } from './covers-run';
import { decisionDigest, head } from './digest';
import { checkDocument } from './documents';
import {
  type EvidenceProfile,
  checkEvidence,
  isProfileList,
  profileProblems,
  renderEvidence,
} from './evidence';
import { exportView, leftOutDependencies } from './export-view';
import { readTree, withoutExports, writeExport } from './format-files';
import {
  FormatError,
  type FormatFile,
  type FormatModule,
  formatProblem,
  isFormat,
  okfFormat,
} from './formats';
import { errorMessage, isObject, printable } from './guards';
import { idRegex } from './id-regex';
import {
  type ImportProvenance,
  type ImportState,
  draftImport,
  importStates,
  similarSource,
} from './importing';
import { decodeUtf8, parseJsonDetailed } from './json';
import {
  type LoadedLedger,
  LedgerLoadError,
  loadLedger,
  loadLedgerAtGitRev,
  recordFolderFor,
  resolveGitRev,
} from './loader';
import { checkMentions, mentionPatternProblem } from './mentions';
import {
  type AssuranceModule,
  ModuleRegistry,
  bindingFor,
  locatorScheme,
  requiredBindings,
} from './modules';
import { type LedgerView, readLedger } from './reader';
import {
  GroupByError,
  buildReport,
  groupFunction,
  renderReportMarkdown,
} from './report';
import {
  type SchemaResult,
  validateBrief,
  validateCheckerResult,
  validateDecision,
  validateStatement,
} from './schema';
import { validateEvidenceResult } from './schemas-extra';
import type {
  Approval,
  Brief,
  CheckerResult,
  Failure,
  LedgerRecord,
  UncheckedLedger,
} from './types';

const USAGE = `assurance-ledger: Assurance Ledger Core v0.1 (draft) tools

Usage:
  assurance-ledger check [--ledger <dir|file>] [--base-rev <rev> | --target <branch>[,<branch>...] | --expected-head <head>]
                         [--change-rev <rev>] [--outside <state>] [--config <file> | --no-config] [--json]
  assurance-ledger brief (--locator <loc> ... | --changed [--base <rev>]) [--ledger <dir|file>]
                         [--outside <state>] [--config <file> | --no-config]
                         [--allow-missing-modules] [--json]
  assurance-ledger head  [--ledger <dir|file>]
  assurance-ledger evidence (--run <file> ... | --exec <command> ...) [--ledger <dir|file>]
                         [--report <file> [--update] [--group-by <path|id:regex>]]
                         [--profile <module> ...] [--config <file> | --no-config] [--json]
  assurance-ledger report [--ledger <dir|file>] [--run <file> ...] [--outside <state>]
                         [--group-by <path|id:regex>] [--format md|json] [--config <file> | --no-config]
  assurance-ledger new decision --id <ID> --title <text> [--at <date-time>] [--settle <CLAIM>=<content.json>|proposal:<ID>]...
                         [--withdraw <CLAIM>]... [--because <text>]
                         [--answer <STATEMENT>=accepted[:<reason>]|declined[:<reason>]]... [--ledger <dir>]
  assurance-ledger new proposal --id <ID> --by <principal> [--about <CLAIM>] --content <content.json>
                         --reason <text> [--at <date-time>] [--ledger <dir>]
  assurance-ledger new finding --id <ID> --by <principal> --stance notes|opposes [--about <CLAIM>]
                         --content <text> [--fingerprint <fp>] [--at <date-time>] [--ledger <dir>]
  assurance-ledger accept --draft <file> --principal <human id> [--ledger <dir>] [--config <file> | --no-config]
  assurance-ledger append --draft <file> [--principal <human id>] [--ledger <dir>] [--config <file> | --no-config]
  assurance-ledger reject --id <ID> --statement <PROPOSAL>... --principal <human id> --reason <text>
                         [--title <text>] [--at <date-time>] [--ledger <dir>] [--config <file> | --no-config]
  assurance-ledger export --format <id> --out <dir> [--claims id:<regex>] [--no-subjects]
                         [--ledger <dir|file>] [--config <file> | --no-config]
  assurance-ledger mentions --in <file|dir>... [--ledger <dir|file>] [--config <file>]
  assurance-ledger documents [--ledger <dir|file>] [--config <file>]
  assurance-ledger import --format <id> --from <dir> [--name <name>] [--ledger <dir>]
                         [--config <file> | --no-config] [--json]
  assurance-ledger import --format <id> --from <dir> --select <ID>=<item> --by <principal> [--about <CLAIM>]
                         [--consequence <1-4>] [--subject <loc>]... [--mirror] [--reason <text>] [--at <date-time>]
                         [--name <name>] [--ledger <dir>] [--config <file> | --no-config]

--ledger     a ledger directory (.assurance, or a directory containing one) or a
             single-file ledger. Default: ./.assurance. new, accept, append, reject
             and import need a directory.
--config     config.json (data: { builtins?: boolean, evidence?: { resolveSubjects?: boolean },
             mentions?: { pattern: string }, documents?: [{ claims: "id:<regex>", in: string[] }] })
             or an ES module exporting { modules?: [...], profiles?: [...], builtins?: boolean,
             formats?: [...], evidence?: {...}, mentions?: {...}, documents?: [...] }.
             Default: config.json, else config.mjs, in the ledger directory or next to a single-file ledger. A .mjs config is code from the repository: a
             change under review can alter it; prefer config.json when it is enough.
--no-config  don't load any config; a ledger that requires modules then fails with a
             module failure. head and new use no config.
--base-rev   check the change against the ledger at a git revision (wins over --target).
--change-rev read the change's ledger from a git revision instead of the working tree
             (only regular files count); the config still comes from the working tree.
--expected-head  the base is the point in the ledger with this head (sha256:<64 hex>),
             recorded outside the ledger; if no point has it, the check fails.
--target     the base is the merge base of HEAD and the first of these branches that exists;
             given more than once, the last one counts, so a command line can override a
             script's.
--outside    the outside state mirrors are read from: worktree, dir:<existing directory>
             (relative to the current directory) or git:<revision> (recorded as git:<sha>).
--run        a covers run file written by the vitest reporter; several are merged (one run id).
--exec       a test command to run (through sh -c), with ASSURANCE_RUN_ID and
             ASSURANCE_COVERS_FILE set for the covers reporter it registers; one per run part.
             Every command must write its file. A failing command fails the check after
             the evidence is reported.
--report     the generated report (markdown) to check against the ledger and this run;
             --update writes it instead (also after failing tests: it shows the failures).
--profile    an ES module whose default export is an evidence profile or an array of them
             (a named profiles or profile export works too); applied after the config's.
--at         when the record was made, as an RFC 3339 date-time with an offset
             (2026-11-28T14:05:00-05:00 or ...Z). Default: now, with the local offset.
             accept keeps the draft's at: it is part of the digest the acceptance carries.
--locator    brief: a locator to build the brief for; repeatable.
--changed    brief: use the files changed in the working tree, and since --base <rev> if given.
--allow-missing-modules  brief: build it although a required module isn't registered.
--group-by   group the report's claims by a dot path into the claim's content, or id:<regex>.
--format     report: md (default) or json. export, import: a format's id: okf (built in), or
             one the config registers.
--out        export: the directory to write to. Only files an earlier export wrote are replaced,
             or deleted when they are no longer part of it.
--claims     export: only the claims whose id the regex matches, such as id:^BILLING-. The export says
             that it is partial.
--no-subjects  export: leave out what each claim constrains, such as source files.
--in         mentions: a Markdown file, or a directory to read them from; repeatable. Each claim id
             they name must be a settled claim. The config's mentions.pattern says what an id
             looks like. Files an export wrote are skipped.
--from       import: the directory to read, such as an OKF bundle's root.
--name       import: what to call that directory in the ledger. It must stay the same from one
             import to the next, so leave out revisions. Default: its path in the
             repository. Required for a directory outside it.
--select     import: draft a proposal <ID> from this item. Without it, import lists the items
             and says which are new, unchanged, changed or missing since they were imported.
--consequence  import: the claim's consequence, 1 (minor) to 4 (severe); else you write it in the draft.
--subject    import: what the claim constrains; repeatable; else you write it in the draft.
--mirror     import: also make the item the claim's mirror, a copy that should keep saying the same.
--json       check, brief, evidence, import (listing): print the result as JSON.
--by         the statement's author, for import too; must be on the roster.
--about      the claim concerned; required with --stance opposes. import: for a document that
             was renamed; else it is the claim the document became.
--draft      accept, append: the draft file to add.
--principal  accept, reject: the human on the roster who accepts the decision.
             append: the human who sponsors an agent's or process's proposal (required for one).
--statement  reject: an open proposal to decline; repeatable. One decision declines them all.

documents checks the config's documents: each claim its filter matches must be declared in
the document's Markdown, as <!-- explains: <CLAIM>, ... --> or <!-- omits: <CLAIM>, ... <why> -->,
and must say what it said at the decision the file names in <!-- reviewed: <DECISION> -->.

Drafts are written to <ledger dir>/drafts/, which the loader ignores. accept and append
never edit existing records: they validate the draft, append it as the next numbered
file in ledger/ and delete the draft. reject adds its decision directly, with no draft.

Exit codes: 0 pass, 1 the ledger or the evidence fails (check, evidence), a file names
a claim that isn't settled (mentions), a document doesn't deal with a claim (documents), the ledger has problems
(brief, head, report), or a record or file is refused (new, accept, append, reject, export, import); 2 usage,
load, configuration or internal error.`;

/**
 * Exit 2, with usage.
 */
class UsageError extends Error {}
/**
 * Exit 2, without usage: a load, configuration or internal error.
 */
class SetupError extends Error {}

interface Args {
  command: string;
  flags: Map<string, string[]>;
  bools: Set<string>;
}

const VALUE_FLAGS = new Set([
  'ledger',
  'base-rev',
  'expected-head',
  'outside',
  'config',
  'locator',
  'base',
  'run',
  'profile',
  'group-by',
  'format',
  'id',
  'title',
  'settle',
  'withdraw',
  'because',
  'answer',
  'by',
  'about',
  'content',
  'reason',
  'stance',
  'statement',
  'fingerprint',
  'draft',
  'principal',
  'at',
  'target',
  'exec',
  'report',
  'change-rev',
  'out',
  'claims',
  'in',
  'from',
  'name',
  'select',
  'consequence',
  'subject',
]);
const BOOL_FLAGS = new Set([
  'json',
  'help',
  'no-config',
  'allow-missing-modules',
  'changed',
  'update',
  'mirror',
  'no-subjects',
]);
const ALLOWED: Record<string, string[]> = {
  check: [
    'ledger',
    'base-rev',
    'target',
    'expected-head',
    'change-rev',
    'outside',
    'config',
    'json',
    'no-config',
    'help',
  ],
  brief: [
    'ledger',
    'locator',
    'changed',
    'base',
    'outside',
    'config',
    'json',
    'no-config',
    'allow-missing-modules',
    'help',
  ],
  head: ['ledger', 'help'],
  evidence: [
    'ledger',
    'run',
    'exec',
    'report',
    'update',
    'group-by',
    'profile',
    'config',
    'no-config',
    'json',
    'help',
  ],
  report: [
    'ledger',
    'run',
    'outside',
    'group-by',
    'format',
    'config',
    'no-config',
    'help',
  ],
  'new decision': [
    'ledger',
    'id',
    'at',
    'title',
    'settle',
    'withdraw',
    'because',
    'answer',
    'help',
  ],
  'new proposal': [
    'ledger',
    'id',
    'at',
    'by',
    'about',
    'content',
    'reason',
    'help',
  ],
  'new finding': [
    'ledger',
    'id',
    'at',
    'by',
    'stance',
    'about',
    'content',
    'fingerprint',
    'help',
  ],
  accept: ['ledger', 'draft', 'principal', 'config', 'no-config', 'help'],
  append: ['ledger', 'draft', 'principal', 'config', 'no-config', 'help'],
  reject: [
    'ledger',
    'id',
    'at',
    'title',
    'statement',
    'principal',
    'reason',
    'config',
    'no-config',
    'help',
  ],
  export: [
    'ledger',
    'format',
    'out',
    'claims',
    'no-subjects',
    'config',
    'no-config',
    'help',
  ],
  mentions: ['ledger', 'in', 'config', 'help'],
  documents: ['ledger', 'config', 'help'],
  import: [
    'ledger',
    'format',
    'from',
    'name',
    'select',
    'by',
    'at',
    'about',
    'reason',
    'consequence',
    'subject',
    'mirror',
    'json',
    'config',
    'no-config',
    'help',
  ],
};
const HEAD = /^sha256:[a-f0-9]{64}$/;

/**
 *
 */
function parseArgs(argv: string[]): Args {
  let [command = 'help', ...rest] = argv;
  if (command === 'new') {
    const kind = rest[0];
    if (kind === undefined || kind.startsWith('--'))
      throw new UsageError(
        'new needs what to draft: decision, proposal or finding',
      );
    command = `new ${kind}`;
    rest = rest.slice(1);
    if (!ALLOWED[command])
      throw new UsageError(
        `new ${kind}: can draft a decision, a proposal or a finding`,
      );
  }
  const flags = new Map<string, string[]>();
  const bools = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UsageError(`unexpected argument ${a}`);
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (ALLOWED[command] && !ALLOWED[command].includes(name))
      throw new UsageError(`unknown option --${name} for ${command}`);
    if (BOOL_FLAGS.has(name)) {
      bools.add(name);
      continue;
    }
    if (!VALUE_FLAGS.has(name))
      throw new UsageError(`unknown option --${name}`);
    const value = eq > 0 ? a.slice(eq + 1) : rest[++i];
    if (value === undefined) throw new UsageError(`--${name} needs a value`);
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return { command, flags, bools };
}

const one = (args: Args, name: string) => {
  const v = args.flags.get(name);
  if (v && v.length > 1) throw new UsageError(`--${name} given more than once`);
  return v?.[0];
};

interface Location {
  /**
   * The path given (or ./.assurance).
   */
  path: string;
  /**
   * The ledger directory, for a directory ledger.
   */
  dir?: string;
  /**
   * Where the repo's config lives: in the ledger directory, or next to a single-file ledger.
   */
  configPath: string;
  /**
   * The git top level containing the ledger, if any.
   */
  top?: string;
}

/**
 *
 */
function gitTopLevel(from: string): string | undefined {
  try {
    return execFileSync('git', ['-C', from, 'rev-parse', '--show-toplevel'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
  } catch {
    return undefined;
  }
}

/**
 *
 */
function ledgerLocation(args: Args): Location {
  const given = one(args, 'ledger');
  const path = resolve(given ?? '.assurance');
  if (!existsSync(path))
    throw new UsageError(
      given
        ? `ledger not found: ${path}`
        : 'no --ledger given and ./.assurance does not exist',
    );
  if (!statSync(path).isDirectory()) {
    return {
      path,
      configPath: configIn(dirname(path)),
      top: gitTopLevel(dirname(path)),
    };
  }
  const dir =
    !existsSync(join(path, 'ledger.json')) &&
    existsSync(join(path, '.assurance', 'ledger.json'))
      ? join(path, '.assurance')
      : path;
  return { path, dir, configPath: configIn(dir), top: gitTopLevel(dir) };
}

/**
 * The default config in a directory: config.json (data), else config.mjs (code). Both is a setup error.
 */
function configIn(dir: string): string {
  const json = join(dir, 'config.json');
  const mjs = join(dir, 'config.mjs');
  if (existsSync(json) && existsSync(mjs))
    throw new SetupError(
      `${dir} has both config.json and config.mjs; keep one`,
    );
  return existsSync(json) ? json : mjs;
}

/**
 * The repository-relative path of a file or directory inside `top`.
 */
function repoRelative(top: string, path: string): string | undefined {
  // native: with the letter case the disk has, not the one typed
  const realTop = realpathSync.native(top);
  const real = existsSync(path)
    ? realpathSync.native(path)
    : join(
        realpathSync.native(dirname(path)),
        path.slice(dirname(path).length + 1),
      );
  const rel = relative(realTop, real);
  if (rel.startsWith('..') || resolve(realTop, rel) !== real) return undefined;
  return rel.split(sep).join('/') || '.';
}

/**
 *
 */
function requireRev(
  top: string | undefined,
  rev: string,
  what: string,
): string {
  if (!top)
    throw new UsageError(
      `${what} needs the ledger to be inside a git repository`,
    );
  const sha = resolveGitRev(top, rev);
  if (!sha)
    throw new UsageError(
      `${what}: git revision ${rev} does not resolve to a commit`,
    );
  return sha;
}

/**
 * Validate --outside and turn it into the state that is recorded: dir:<absolute>, git:<sha>, or worktree.
 */
function resolveOutside(
  value: string | undefined,
  top: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  if (value === 'worktree') return value;
  if (value.startsWith('dir:')) {
    const dir = resolve(value.slice(4));
    if (!value.slice(4) || !existsSync(dir) || !statSync(dir).isDirectory())
      throw new UsageError(`--outside ${value}: not an existing directory`);
    return `dir:${dir}`;
  }
  if (value.startsWith('git:'))
    return `git:${requireRev(top, value.slice(4), `--outside ${value}`)}`;
  throw new UsageError(
    `--outside must be worktree, dir:<existing directory> or git:<revision>, not ${value}`,
  );
}

const optionalFunction = (value: unknown) =>
  value === undefined || typeof value === 'function';

/**
 * What stops a value from being a module, or undefined if it is one.
 */
function moduleProblem(m: unknown): string | undefined {
  if (!isObject(m)) return ' is not an object';
  const { kind, id, version } = m;
  if (kind !== 'binding' && kind !== 'proof-scheme' && kind !== 'other')
    return ': kind must be binding, proof-scheme or other';
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id))
    return ': id must be a module id such as files';
  if (typeof version !== 'string' || !/^[0-9][A-Za-z0-9.+-]*$/.test(version))
    return ` (${id}): version must be a version such as 0.1`;
  if (kind === 'proof-scheme' && typeof m.verify !== 'function')
    return ` (${id}): a proof scheme needs a verify function`;
  if (kind !== 'binding') return undefined;
  if (
    !Array.isArray(m.schemes) ||
    !m.schemes.every((s) => typeof s === 'string')
  )
    return ` (${id}): a binding needs a schemes array of strings`;
  if (typeof m.matches !== 'function')
    return ` (${id}): a binding needs a matches function`;
  for (const name of ['readMirror', 'compare', 'locatorsForPath', 'resolves'])
    if (!optionalFunction(m[name]))
      return ` (${id}): ${name} must be a function`;
  return undefined;
}

/**
 * Whether a value is a module: {@link moduleProblem} finds nothing wrong with it.
 */
function isModule(m: unknown): m is AssuranceModule {
  return moduleProblem(m) === undefined;
}

/**
 *
 */
function validateModules(list: unknown, from: string): AssuranceModule[] {
  if (!Array.isArray(list))
    throw new SetupError(`${from}: modules must be an array`);
  return list.map((m: unknown, i) => {
    if (isModule(m)) return m;
    throw new SetupError(`${from}: modules[${i}]${moduleProblem(m)}`);
  });
}

/**
 * The config's evidence options.
 */
interface EvidenceConfig {
  resolveSubjects?: boolean;
}

/**
 * A document the config names, to check against the claims it must deal with.
 */
interface DocumentConfig {
  claims: (id: string) => boolean;
  /**
   * Files and directories, relative to the repository's top level.
   */
  in: string[];
}

interface LoadedConfig {
  registry: ModuleRegistry;
  profiles: EvidenceProfile[];
  /**
   * Formats besides the built-in ones.
   */
  formats: FormatModule[];
  evidence: EvidenceConfig;
  /**
   * The regex for claim ids named in Markdown, if the config has one.
   */
  mentionPattern?: string;
  documents: DocumentConfig[];
}

/**
 *
 */
function evidenceConfig(value: unknown, from: string): EvidenceConfig {
  if (value === undefined) return {};
  if (!isObject(value))
    throw new SetupError(`${from}: evidence must be an object`);
  for (const k of Object.keys(value))
    if (k !== 'resolveSubjects')
      throw new SetupError(
        `${from}: evidence.${k} is not an option (resolveSubjects)`,
      );
  const { resolveSubjects } = value;
  if (resolveSubjects === undefined) return {};
  if (typeof resolveSubjects !== 'boolean')
    throw new SetupError(
      `${from}: evidence.resolveSubjects must be true or false`,
    );
  return { resolveSubjects };
}

/**
 * The config's `mentions.pattern`, checked.
 */
function mentionsConfig(
  value: unknown,
  from: string,
): { mentionPattern?: string } {
  if (value === undefined) return {};
  if (!isObject(value))
    throw new SetupError(`${from}: mentions must be an object`);
  for (const k of Object.keys(value))
    if (k !== 'pattern')
      throw new SetupError(`${from}: mentions.${k} is not an option (pattern)`);
  const { pattern } = value;
  const problem = mentionPatternProblem(pattern);
  if (problem !== undefined || typeof pattern !== 'string')
    throw new SetupError(`${from}: mentions.pattern ${problem}`);
  return { mentionPattern: pattern };
}

/**
 * The config's `documents`, checked.
 */
function documentsConfig(value: unknown, from: string): DocumentConfig[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new SetupError(`${from}: documents must be an array`);
  return value.map((d: unknown, i) => {
    const at = `${from}: documents[${i}]`;
    if (!isObject(d)) throw new SetupError(`${at} must be an object`);
    for (const k of Object.keys(d))
      if (k !== 'claims' && k !== 'in')
        throw new SetupError(`${at}.${k} is not an option (claims, in)`);
    const parsed = idRegex(typeof d.claims === 'string' ? d.claims : '');
    if (parsed.problem !== undefined)
      throw new SetupError(`${at}.claims: ${parsed.problem}`);
    const given: unknown[] = Array.isArray(d.in) ? d.in : [];
    const paths = given.filter(
      (p): p is string => !!p && typeof p === 'string',
    );
    if (!paths.length || paths.length !== given.length)
      throw new SetupError(
        `${at}.in must be an array of files or directories, with at least one`,
      );
    return { claims: (id) => parsed.regex.test(id), in: paths };
  });
}

/**
 *
 */
async function importModule(path: string): Promise<Record<string, unknown>> {
  let ns: unknown;
  try {
    ns = await import(pathToFileURL(path).href);
  } catch (e) {
    throw new SetupError(`${path}: cannot load: ${errorMessage(e)}`);
  }
  if (!isObject(ns)) throw new SetupError(`${path}: exports nothing`);
  return ns;
}

/**
 *
 */
function validProfiles(list: unknown, from: string): EvidenceProfile[] {
  if (isProfileList(list)) return list;
  throw new SetupError(profileProblems(list, `${from}: profiles`).join('; '));
}

/**
 *
 */
function validFormats(list: unknown, from: string): FormatModule[] {
  if (!Array.isArray(list))
    throw new SetupError(`${from}: formats must be an array`);
  return list.map((f: unknown, i) => {
    if (isFormat(f)) return f;
    throw new SetupError(`${from}: formats[${i}]${formatProblem(f)}`);
  });
}

const NO_CONFIG = (): LoadedConfig => ({
  registry: new ModuleRegistry(),
  profiles: [],
  formats: [],
  evidence: {},
  documents: [],
});

/**
 *
 */
async function loadConfig(args: Args, loc: Location): Promise<LoadedConfig> {
  const given = one(args, 'config');
  if (given && args.bools.has('no-config'))
    throw new UsageError('give --config or --no-config, not both');
  if (args.bools.has('no-config')) return NO_CONFIG();
  const configPath = given ? resolve(given) : loc.configPath;
  if (!existsSync(configPath)) {
    if (given) throw new UsageError(`config not found: ${configPath}`);
    return NO_CONFIG();
  }
  const root = loc.top ?? process.cwd();
  if (configPath.endsWith('.json')) {
    // data only: never executed, so a change under review can't run code through it
    const config = readJsonFile(configPath, 'config');
    if (!isObject(config))
      throw new SetupError(`${configPath}: must be a JSON object`);
    for (const k of Object.keys(config)) {
      if (k === 'modules' || k === 'profiles' || k === 'formats')
        throw new SetupError(
          `${configPath}: ${k} need code; use config.mjs for them`,
        );
      if (
        !['builtins', 'evidence', 'mentions', 'documents', '$comment'].includes(
          k,
        )
      )
        throw new SetupError(
          `${configPath}: ${k} is not a config option (builtins, evidence, mentions, documents)`,
        );
    }
    if (config.builtins !== undefined && typeof config.builtins !== 'boolean')
      throw new SetupError(`${configPath}: builtins must be true or false`);
    return {
      registry: new ModuleRegistry(
        config.builtins === true ? builtinModules({ root }) : [],
      ),
      profiles: [],
      formats: [],
      evidence: evidenceConfig(config.evidence, configPath),
      ...mentionsConfig(config.mentions, configPath),
      documents: documentsConfig(config.documents, configPath),
    };
  }
  const ns = await importModule(configPath);
  // a default export is the config, whatever it is: a wrong one must not pass for none
  const config = 'default' in ns ? ns.default : ns;
  if (!isObject(config))
    throw new SetupError(
      `${configPath}: must export an object with modules, profiles, formats, builtins, evidence, mentions or documents`,
    );
  if (config.builtins !== undefined && typeof config.builtins !== 'boolean')
    throw new SetupError(`${configPath}: builtins must be true or false`);
  const modules =
    config.modules === undefined
      ? []
      : validateModules(config.modules, configPath);
  const profiles =
    config.profiles === undefined
      ? []
      : validProfiles(config.profiles, configPath);
  return {
    registry: new ModuleRegistry([
      ...(config.builtins === true ? builtinModules({ root }) : []),
      ...modules,
    ]),
    profiles,
    formats:
      config.formats === undefined
        ? []
        : validFormats(config.formats, configPath),
    evidence: evidenceConfig(config.evidence, configPath),
    ...mentionsConfig(config.mentions, configPath),
    documents: documentsConfig(config.documents, configPath),
  };
}

/**
 *
 */
async function loadModules(args: Args, loc: Location): Promise<ModuleRegistry> {
  return (await loadConfig(args, loc)).registry;
}

/**
 * Profiles from --profile modules: a default export that is a profile or an array, or a profiles export.
 */
async function loadProfileFiles(paths: string[]): Promise<EvidenceProfile[]> {
  const out: EvidenceProfile[] = [];
  for (const given of paths) {
    const path = resolve(given);
    if (!existsSync(path)) throw new UsageError(`profile not found: ${path}`);
    const ns = await importModule(path);
    const value = ns.default ?? ns.profiles ?? ns.profile;
    if (value === undefined)
      throw new SetupError(
        `${path}: exports no profile (export default a profile or an array of profiles)`,
      );
    out.push(...validProfiles(Array.isArray(value) ? value : [value], path));
  }
  return out;
}

/**
 *
 */
function load(path: string): LoadedLedger {
  try {
    return loadLedger(path);
  } catch (e) {
    if (e instanceof LedgerLoadError)
      throw new SetupError(`cannot load the ledger: ${e.message}`);
    throw e;
  }
}

/**
 * The change's ledger read from a git revision instead of the working tree (--change-rev).
 */
function loadChange(loc: Location, sha: string, rev: string): LoadedLedger {
  const rel = loc.top ? repoRelative(loc.top, loc.dir ?? loc.path) : undefined;
  if (!loc.top || !rel)
    throw new UsageError(
      '--change-rev needs the ledger to be inside the git repository',
    );
  let loaded: LoadedLedger | null;
  try {
    loaded = loadLedgerAtGitRev(loc.top, sha, rel);
  } catch (e) {
    if (e instanceof LedgerLoadError)
      throw new SetupError(`cannot load the change's ledger: ${e.message}`);
    throw e;
  }
  if (!loaded)
    throw new SetupError(
      `--change-rev: ${rev} (${sha}) has no ledger at ${rel}`,
    );
  return loaded;
}

/**
 * A warning when the repo's config differs between the base revision and the working tree.
 */
function configDrift(
  loc: Location,
  sha: string,
  rev: string,
): string | undefined {
  if (!loc.top) return undefined;
  const rel = repoRelative(loc.top, loc.configPath);
  if (!rel) return undefined;
  let before: Buffer | null = null;
  try {
    before = execFileSync('git', ['-C', loc.top, 'show', `${sha}:${rel}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    before = null;
  }
  const now = existsSync(loc.configPath) ? readFileSync(loc.configPath) : null;
  const same =
    before === null ? now === null : now !== null && before.equals(now);
  const what = rel.endsWith('.json')
    ? 'it decides'
    : 'it is code from the repository and decides';
  return same
    ? undefined
    : `${rel} differs between ${rev} (${sha.slice(0, 12)}) and the working tree; ${what} which modules check this change`;
}

/**
 *
 */
function failureLine(f: Failure): string {
  const what = f.module
    ? `module ${f.module}`
    : f.profile
      ? `profile ${f.profile}`
      : `invariant ${f.invariant}`;
  return `${what}${f.record ? ` [${f.record}]` : ''}: ${f.reason}`;
}

/**
 *
 */
function summarize(
  result: CheckerResult,
  ledger: UncheckedLedger,
  changeCount: number,
  notes: string[],
): string {
  const lines: string[] = [];
  lines.push(
    `${result.pass ? 'PASS' : 'FAIL'}  ${ledger.namespace}: ${ledger.records.length} records, ${changeCount} in the change`,
  );
  lines.push(`head      ${result.inputs.head}`);
  if (result.inputs.baseHead) lines.push(`baseHead  ${result.inputs.baseHead}`);
  if (result.inputs.expectedHead)
    lines.push(`expected  ${result.inputs.expectedHead}`);
  if (result.inputs.outsideState)
    lines.push(`outside   ${result.inputs.outsideState}`);
  for (const n of notes) lines.push(n);
  const counts = new Map<string, number>();
  for (const m of result.mirrors)
    counts.set(m.status, (counts.get(m.status) ?? 0) + 1);
  lines.push(
    `mirrors   ${counts.size ? [...counts].map(([s, n]) => `${s} ${n}`).join(', ') : 'none'}`,
  );
  for (const m of result.mirrors)
    if (m.status === 'drifted' || m.status === 'missing')
      lines.push(`  ${m.status.padEnd(8)} ${m.claim}`);
  for (const f of result.failures) lines.push(`  ${failureLine(f)}`);
  return lines.join('\n');
}

/**
 *
 */
function renderBrief(b: Brief): string {
  const out: string[] = [
    `Brief for ${b.locators.length ? b.locators.join(', ') : '(no locators)'}`,
  ];
  const proposal = (p?: {
    content?: { text: string };
    withdraw?: true;
    reason: string;
  }) =>
    p
      ? p.withdraw
        ? `withdraw (${p.reason})`
        : `"${p.content?.text}" (${p.reason})`
      : '';
  out.push(`\nClaims (${b.claims.length})`);
  for (const c of b.claims) {
    const { firstDecision, firstDecisionAt } = c.ext?.assurance ?? {};
    const firstNote =
      typeof firstDecision === 'string'
        ? `  first settled by ${firstDecision} ${typeof firstDecisionAt === 'string' ? firstDecisionAt : ''}`.trimEnd()
        : '';
    out.push(
      `  ${c.claim}  [${c.decision} ${c.decisionAt}]${firstNote}${c.withdrawn ? '  WITHDRAWN' : ''}${c.mirrorStatus ? `  mirror: ${c.mirrorStatus}` : ''}`,
    );
    if (c.content) out.push(`    ${c.content.text}`);
    for (const o of c.open ?? [])
      out.push(
        `    open ${o.stance} ${o.statement} by ${o.by} (${o.tier}) at ${o.at} ${proposal(o.proposal)}`,
      );
  }
  out.push(`\nDeclined (${b.declined.length})`);
  for (const d of b.declined)
    out.push(
      `  ${d.statement} by ${d.by} (${d.tier}) at ${d.at}, declined in ${d.decision} at ${d.decisionAt}: ${d.reason}\n    proposed ${proposal(d.proposal)}`,
    );
  if (b.open?.length) {
    out.push(`\nOpen (${b.open.length})`);
    for (const o of b.open)
      out.push(
        `  ${o.stance} ${o.statement} by ${o.by} (${o.tier}) at ${o.at}${o.about ? ` about ${o.about}` : ''} ${proposal(o.proposal)}`,
      );
  }
  return out.join('\n');
}

/**
 *
 */
function reportProblems(problems: Failure[]): void {
  if (!problems.length) return;
  process.stderr.write(
    `the ledger has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n${problems.map((f) => `  ${failureLine(f)}`).join('\n')}\n`,
  );
}

/**
 * The base for --target: the merge base of HEAD and the first target branch that resolves.
 */
function targetBase(
  top: string | undefined,
  targets: string[],
): { rev: string; sha: string } {
  if (!top)
    throw new UsageError(
      '--target needs the ledger to be inside a git repository',
    );
  for (const target of targets) {
    if (!resolveGitRev(top, target)) continue;
    let sha: string;
    try {
      sha = execFileSync('git', ['-C', top, 'merge-base', 'HEAD', target], {
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString('utf8')
        .trim();
    } catch {
      throw new UsageError(`--target: HEAD and ${target} have no merge base`);
    }
    if (!sha)
      throw new UsageError(`--target: HEAD and ${target} have no merge base`);
    return { rev: `merge-base of HEAD and ${target}`, sha };
  }
  throw new UsageError(
    `--target: none of ${targets.join(', ')} resolves to a commit; fetch it, or give --base-rev`,
  );
}

/**
 *
 */
async function check(args: Args): Promise<number> {
  const json = args.bools.has('json');
  const loc = ledgerLocation(args);
  let baseRev = one(args, 'base-rev');
  const expectedHead = one(args, 'expected-head');
  // the last --target counts, so a command line can override a script's
  const targetFlag = args.flags.get('target')?.at(-1);
  const targets = targetFlag
    ?.split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (targetFlag !== undefined && !targets?.length)
    throw new UsageError('--target needs a branch name');
  if (
    (baseRev !== undefined || targets !== undefined) &&
    expectedHead !== undefined
  )
    throw new UsageError(
      'give --base-rev or --target, or --expected-head, not both',
    );
  if (expectedHead !== undefined && !HEAD.test(expectedHead))
    throw new UsageError(
      `--expected-head must be sha256: followed by 64 lowercase hex digits, not ${expectedHead}`,
    );
  const outside = resolveOutside(one(args, 'outside'), loc.top);
  let baseSha =
    baseRev !== undefined
      ? requireRev(loc.top, baseRev, '--base-rev')
      : undefined;
  if (baseRev === undefined && targets !== undefined) {
    const t = targetBase(loc.top, targets);
    baseRev = t.rev;
    baseSha = t.sha;
  }
  const changeRev = one(args, 'change-rev');
  const changeSha =
    changeRev !== undefined
      ? requireRev(loc.top, changeRev, '--change-rev')
      : undefined;
  const registry = await loadModules(args, loc);
  const loaded =
    changeRev !== undefined && changeSha !== undefined
      ? loadChange(loc, changeSha, changeRev)
      : load(loc.path);

  const notes: string[] = [];
  if (changeRev !== undefined)
    notes.push(`change    ${changeRev} (${changeSha})`);
  const warnings: string[] = [];
  const options: CheckOptions = { modules: registry, issues: loaded.issues };
  if (expectedHead !== undefined) options.expectedHead = expectedHead;
  if (outside !== undefined) options.outsideState = outside;
  if (baseRev !== undefined && baseSha !== undefined && loc.top) {
    const rel = repoRelative(loc.top, loc.dir ?? loc.path);
    if (!rel)
      throw new UsageError(
        '--base-rev needs the ledger to be inside the git repository',
      );
    let base: LoadedLedger | null;
    try {
      base = loadLedgerAtGitRev(loc.top, baseSha, rel);
    } catch (e) {
      if (e instanceof LedgerLoadError)
        throw new SetupError(`cannot load the base ledger: ${e.message}`);
      throw e;
    }
    options.base = base ? base.ledger : [];
    notes.push(
      base
        ? `base      ${baseRev} (${baseSha})`
        : `base      no ledger at ${baseRev} (${baseSha}): ${loaded.ledger.records.length} records, none merged yet, so nothing protects them but review`,
    );
    // The base's own load problems (two files with one number after two merges,
    // say) are warnings: failing on them would also fail the change that fixes
    // them. The change's problems still fail, and its records are still compared.
    for (const i of base?.issues ?? [])
      warnings.push(`base: ${i.reason}${i.file ? ` (${i.file})` : ''}`);
    const drift = configDrift(loc, baseSha, baseRev);
    if (drift) warnings.push(drift);
  }

  const { result, change } = await checkLedger(loaded.ledger, options);
  if (baseSha) result.inputs.baseRevision = `git:${baseSha}`;
  // the decisions the change adds, for a reviewer (in ext: the result's own fields are the spec's)
  const added = addedDecisions(change);
  if (options.base !== undefined && added.length)
    result.ext = {
      ...result.ext,
      assurance: { ...(result.ext?.assurance ?? {}), addedDecisions: added },
    };
  const valid = validateCheckerResult(result);
  if (!valid.valid)
    throw new SetupError(
      `internal error: the checker result does not validate against $defs/checkerResult: ${valid.errors.join('; ')}`,
    );
  if (json) {
    for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const addedLines =
      options.base !== undefined
        ? added.map(
            (d) =>
              `added     ${d.id}: ${d.title ?? '(no title)'} (accepted by ${d.acceptedBy.join(', ')})`,
          )
        : [];
    process.stdout.write(
      `${summarize(result, loaded.ledger, change.length, [...notes, ...addedLines, ...warnings.map((w) => `warning   ${w}`)])}\n`,
    );
  }
  return result.pass ? 0 : 1;
}

/**
 * The decisions among the records a change adds: id, title, and who accepted
 * each. The records may be malformed (a failure of the check says so), so this
 * lists what each does say.
 */
function addedDecisions(
  change: readonly unknown[],
): { id: string; title?: string; acceptedBy: string[] }[] {
  return change.flatMap((r) => {
    if (!isObject(r) || r.type !== 'decision' || typeof r.id !== 'string')
      return [];
    const acceptances: unknown[] = Array.isArray(r.acceptedBy)
      ? r.acceptedBy
      : [];
    return [
      {
        id: r.id,
        ...(typeof r.title === 'string' ? { title: r.title } : {}),
        acceptedBy: acceptances.flatMap((a) =>
          isObject(a) && typeof a.principal === 'string' ? [a.principal] : [],
        ),
      },
    ];
  });
}

/**
 *
 */
async function brief(args: Args): Promise<number> {
  const given = args.flags.get('locator') ?? [];
  const changed = args.bools.has('changed');
  const base = one(args, 'base');
  if (base !== undefined && !changed)
    throw new UsageError('--base goes with --changed');
  if (!given.length && !changed)
    throw new UsageError('brief needs at least one --locator, or --changed');
  const loc = ledgerLocation(args);
  const outside = resolveOutside(one(args, 'outside'), loc.top);
  let paths: string[] = [];
  if (changed) {
    if (!loc.top)
      throw new UsageError(
        '--changed needs the ledger to be inside a git repository',
      );
    const baseSha =
      base !== undefined ? requireRev(loc.top, base, '--base') : undefined;
    try {
      paths = changedPaths(loc.top, baseSha);
    } catch (e) {
      throw new SetupError(`--changed: ${errorMessage(e)}`);
    }
  }
  const registry = await loadModules(args, loc);
  const loaded = load(loc.path);
  const problems = formFailures(loaded.ledger, loaded.issues);
  reportProblems(problems);
  const view = await readLedger(loaded.ledger, { modules: registry });
  const missing = missingModules(view, registry);
  if (missing.length) {
    if (!args.bools.has('allow-missing-modules')) {
      throw new SetupError(
        `the ledger requires modules that are not registered: ${missing.join(', ')}. Add them to the config, or pass --allow-missing-modules (statements are then read as unattributed unless a proof verifies)`,
      );
    }
    process.stderr.write(
      `warning: building the brief without required modules ${missing.join(', ')}; locators match only when equal for their schemes, and statements are read as unattributed unless a proof verifies\n`,
    );
  }
  let locators = [...given];
  if (changed) {
    const bindings = requiredBindings(view.modules, registry);
    const mapped = locatorsForPaths(bindings, paths);
    locators = [...new Set([...given, ...mapped])];
    const note = !paths.length
      ? 'no changed files'
      : `${paths.length} changed file${paths.length === 1 ? '' : 's'} mapped to ${mapped.length} locator${mapped.length === 1 ? '' : 's'}`;
    process.stderr.write(
      `${note}${paths.length && !bindings.some((b) => typeof b.locatorsForPath === 'function') ? '; no required binding maps paths to locators (locatorsForPath)' : ''}\n`,
    );
  }
  const b = await buildBrief(view, locators, {
    modules: registry,
    ...(outside !== undefined ? { outsideState: outside } : {}),
  });
  const valid = validateBrief(b);
  if (!valid.valid)
    throw new SetupError(
      `internal error: the brief does not validate against $defs/brief: ${valid.errors.join('; ')}`,
    );
  process.stdout.write(
    `${args.bools.has('json') ? JSON.stringify(b, null, 2) : renderBrief(b)}\n`,
  );
  return problems.length ? 1 : 0;
}

/**
 *
 */
function headCommand(args: Args): number {
  const loaded = load(ledgerLocation(args).path);
  const problems = formFailures(loaded.ledger, loaded.issues);
  if (problems.length) {
    reportProblems(problems);
    return 1;
  }
  process.stdout.write(`${head(loaded.ledger)}\n`);
  return 0;
}

/**
 * Exit 1: the request was understood, but the ledger's content makes the tool refuse it.
 */
class RefusedError extends Error {}

/**
 * Ledger problems that don't stop a read-only command: form (load, I-JSON) and reading (schema, invariants).
 */
function ledgerProblems(loaded: LoadedLedger, view: LedgerView): Failure[] {
  return [...loadProblems(loaded), ...view.failures];
}

/**
 * What is wrong with a ledger's files and form, which the view doesn't know.
 */
function loadProblems(loaded: LoadedLedger): Failure[] {
  return formFailures(loaded.ledger, loaded.issues, { schema: false });
}

/**
 *
 */
function readRuns(paths: string[]): CoversRun {
  try {
    return loadCoversRuns(paths.map((p) => resolve(p)));
  } catch (e) {
    if (e instanceof CoversRunError)
      throw new SetupError(`cannot read the run: ${e.message}`);
    throw e;
  }
}

/**
 * Run each --exec command through `sh -c` (the commands are the repository's
 * own, from its scripts), with ASSURANCE_RUN_ID and ASSURANCE_COVERS_FILE set
 * for the covers reporter. Their output goes to stderr, so --json stays clean.
 * Returns the merged run and whether every command passed. The run files live
 * in a temporary folder, removed before returning or throwing.
 */
function execRuns(commands: string[]): { run: CoversRun; passed: boolean } {
  const dir = mkdtempSync(join(tmpdir(), 'assurance-run-'));
  try {
    return execRunsIn(dir, commands);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * {@link execRuns} inside `dir`.
 */
function execRunsIn(
  dir: string,
  commands: string[],
): { run: CoversRun; passed: boolean } {
  const runId = randomUUID();
  const files: string[] = [];
  let passed = true;
  commands.forEach((command, i) => {
    const file = join(dir, `part-${i + 1}.json`);
    process.stderr.write(`evidence: running ${command}\n`);
    const r = spawnSync('sh', ['-c', command], {
      stdio: ['ignore', 2, 2],
      env: {
        ...process.env,
        ASSURANCE_RUN_ID: runId,
        ASSURANCE_COVERS_FILE: file,
      },
    });
    if (r.error) throw new SetupError(`--exec ${command}: ${r.error.message}`);
    if (r.status !== 0) {
      passed = false;
      process.stderr.write(
        `evidence: ${command} exited ${r.status ?? r.signal}\n`,
      );
    }
    if (!existsSync(file)) {
      throw new SetupError(
        `--exec ${command} wrote no covers run to ${file}: does the command register @tsyche/assurance-ledger/vitest-reporter? Or do the reporter's options set outputFile, which overrides ASSURANCE_COVERS_FILE?`,
      );
    }
    files.push(file);
  });
  return { run: readRuns(files), passed };
}

/**
 * A report as it should be, and what is wrong with the file that holds it.
 */
interface WrittenReport {
  file: string;
  /**
   * The file, as shown to the user.
   */
  name: string;
  text: string;
  /**
   * Set when the file is missing or says something else.
   */
  stale?: string;
}

/**
 * Compare a rendered report with its file. Line endings don't count, on either
 * side: a Windows checkout may hold the report with CRLF, and a claim's text
 * may carry CRLF into the rendered report.
 */
function compareReport(file: string, text: string): WrittenReport {
  const lf = (s: string) => s.replace(/\r\n/g, '\n');
  const name = relative(process.cwd(), file) || file;
  if (!existsSync(file))
    return { file, name, text, stale: `${name} is missing` };
  return lf(readFileSync(file, 'utf8')) === lf(text)
    ? { file, name, text }
    : { file, name, text, stale: `${name} is out of date` };
}

/**
 *
 */
async function evidenceCommand(args: Args): Promise<number> {
  const runs = args.flags.get('run') ?? [];
  const commands = args.flags.get('exec') ?? [];
  if (!runs.length && !commands.length)
    throw new UsageError('evidence needs at least one --run or --exec');
  if (runs.length && commands.length)
    throw new UsageError('give --run files or --exec commands, not both');
  const reportPath = one(args, 'report');
  const update = args.bools.has('update');
  const groupBy = one(args, 'group-by');
  if ((update || groupBy !== undefined) && reportPath === undefined)
    throw new UsageError('--update and --group-by go with --report');
  try {
    groupFunction(groupBy);
  } catch (e) {
    if (e instanceof GroupByError) throw new UsageError(e.message);
    throw e;
  }
  const loc = ledgerLocation(args);
  const config = await loadConfig(args, loc);
  const profiles = [
    ...config.profiles,
    ...(await loadProfileFiles(args.flags.get('profile') ?? [])),
  ];
  const dup = profileProblems(profiles, 'profiles');
  if (dup.length) throw new SetupError(dup.join('; '));
  const executed = commands.length ? execRuns(commands) : undefined;
  const run = executed ? executed.run : readRuns(runs);
  const loaded = load(loc.path);
  const view = await readLedger(loaded.ledger, { modules: config.registry });

  let written: WrittenReport | undefined;
  if (reportPath !== undefined) {
    const report = await buildReport(view, {
      modules: config.registry,
      run,
      ...(groupBy ? { groupBy } : {}),
    });
    written = compareReport(
      resolve(reportPath),
      renderReportMarkdown(report, { run: true }),
    );
  }
  const stale = update ? undefined : written?.stale;
  const result = await checkEvidence(view, run, {
    profiles,
    modules: config.registry,
    ...(config.evidence.resolveSubjects !== undefined
      ? { resolveSubjects: config.evidence.resolveSubjects }
      : {}),
    problems: [
      ...loadProblems(loaded).map((f) => ({ kind: 'ledger' as const, ...f })),
      ...(executed && !executed.passed
        ? [{ kind: 'command' as const, reason: 'a test command failed' }]
        : []),
      ...(stale ? [{ kind: 'report' as const, reason: stale }] : []),
    ],
  });
  const valid = validateEvidenceResult(result);
  if (!valid.valid)
    throw new SetupError(
      `internal error: the evidence result does not validate against its schema: ${valid.errors.join('; ')}`,
    );
  process.stdout.write(
    `${args.bools.has('json') ? JSON.stringify(result, null, 2) : renderEvidence(result, view.namespace)}\n`,
  );

  reportProblems(result.problems?.filter((p) => p.kind === 'ledger') ?? []);
  if (written && update) {
    if (written.stale) writeFileSync(written.file, written.text);
    process.stderr.write(
      `evidence: ${written.stale ? 'wrote' : 'report unchanged'} ${written.name}${executed && !executed.passed ? ' (it shows the failing covers)' : ''}\n`,
    );
  }
  if (stale)
    process.stderr.write(
      `evidence: ${stale}; run again with --update and review the diff\n`,
    );
  if (executed && !executed.passed)
    process.stderr.write('evidence: a test command failed\n');
  return result.pass ? 0 : 1;
}

/**
 *
 */
async function reportCommand(args: Args): Promise<number> {
  const format = one(args, 'format') ?? 'md';
  if (format !== 'md' && format !== 'json')
    throw new UsageError(`--format must be md or json, not ${format}`);
  const groupBy = one(args, 'group-by');
  try {
    groupFunction(groupBy);
  } catch (e) {
    if (e instanceof GroupByError) throw new UsageError(e.message);
    throw e;
  }
  const loc = ledgerLocation(args);
  const outside = resolveOutside(one(args, 'outside'), loc.top);
  const runs = args.flags.get('run') ?? [];
  const run = runs.length ? readRuns(runs) : undefined;
  const config = await loadConfig(args, loc);
  const registry = config.registry;
  const loaded = load(loc.path);
  const view = await readLedger(loaded.ledger, { modules: registry });
  const problems = ledgerProblems(loaded, view);
  reportProblems(problems);
  const report = await buildReport(view, {
    modules: registry,
    ...(run ? { run } : {}),
    ...(groupBy ? { groupBy } : {}),
    ...(outside !== undefined ? { outsideState: outside } : {}),
  });
  process.stdout.write(
    format === 'json'
      ? `${JSON.stringify(report, null, 2)}\n`
      : renderReportMarkdown(report, { run: !!run }),
  );
  return problems.length ? 1 : 0;
}

/**
 * The ledger directory, for commands that write drafts or records.
 */
function ledgerDir(args: Args): { loc: Location; dir: string } {
  const loc = ledgerLocation(args);
  if (!loc.dir)
    throw new UsageError(
      'this command needs a ledger directory, not a single-file ledger',
    );
  return { loc, dir: loc.dir };
}

const required = (args: Args, name: string): string => {
  const v = one(args, name);
  if (v === undefined || v === '')
    throw new UsageError(`--${name} is required`);
  return v;
};

/**
 *
 */
function readJsonFile(path: string, what: string): unknown {
  const file = resolve(path);
  if (!existsSync(file))
    throw new UsageError(`${what}: file not found: ${file}`);
  let parsed;
  try {
    parsed = parseJsonDetailed(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new SetupError(`${what}: ${file}: ${errorMessage(e)}`);
  }
  if (parsed.issues.length)
    throw new SetupError(
      `${what}: ${file}: not I-JSON: ${parsed.issues.map((i) => `${i.pointer || '/'} ${i.reason}`).join('; ')}`,
    );
  return parsed.value;
}

/**
 *
 */
async function draftsView(
  dir: string,
): Promise<{ view: LedgerView; loaded: LoadedLedger }> {
  const loaded = load(dir);
  return { loaded, view: await readLedger(loaded.ledger) };
}

/**
 * The drafts that can be read, with their file names.
 */
function draftFiles(dir: string): { name: string; draft: unknown }[] {
  const drafts = join(dir, 'drafts');
  if (!existsSync(drafts)) return [];
  const out: { name: string; draft: unknown }[] = [];
  for (const name of readdirSync(drafts).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
      const draft: unknown = JSON.parse(
        readFileSync(join(drafts, name), 'utf8'),
      );
      out.push({ name, draft });
    } catch {
      // an unreadable draft can't be a duplicate
    }
  }
  return out;
}

/**
 *
 */
function writeDraft(dir: string, record: { id: string }): number {
  const drafts = join(dir, 'drafts');
  const file = join(drafts, `${record.id}.alr.json`);
  if (existsSync(file))
    throw new RefusedError(
      `a draft already exists: ${file}; edit it, or delete it first`,
    );
  mkdirSync(drafts, { recursive: true });
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  const shown = relative(process.cwd(), file) || file;
  const todo = placeholderPaths(record);
  process.stdout.write(`wrote ${shown}\n`);
  if (todo.length)
    process.stdout.write(
      `edit ${todo.join(', ')} (marked ${PLACEHOLDER}) before adding it\n`,
    );
  return 0;
}

/**
 *
 */
function authoring<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof AuthoringError) throw new RefusedError(e.message);
    throw e;
  }
}

/**
 * `--at`, checked, or now with the local offset. A malformed one is a usage error.
 */
function draftTime(args: Args): string {
  const given = one(args, 'at');
  try {
    return recordTime(given);
  } catch (e) {
    if (e instanceof AuthoringError) throw new UsageError(`--at: ${e.message}`);
    throw e;
  }
}

type StatementAnswer = NonNullable<DecisionDraftInput['answers']>[number];

/**
 *
 */
async function newDecision(args: Args): Promise<number> {
  const { dir } = ledgerDir(args);
  const id = required(args, 'id');
  const title = required(args, 'title');
  const { view } = await draftsView(dir);
  const settle = (args.flags.get('settle') ?? []).map((v) => {
    const eq = v.indexOf('=');
    if (eq <= 0 || eq === v.length - 1)
      throw new UsageError(
        `--settle takes <CLAIM>=<content.json> or <CLAIM>=proposal:<ID>, not ${v}`,
      );
    const claim = v.slice(0, eq);
    const source = v.slice(eq + 1);
    const content = source.startsWith('proposal:')
      ? authoring(() => proposalContent(view, source.slice('proposal:'.length)))
      : readJsonFile(source, `--settle ${claim}`);
    return { claim, content };
  });
  const answers = (args.flags.get('answer') ?? []).map((v): StatementAnswer => {
    const m = /^([^=]+)=(accepted|declined)(?::([\s\S]*))?$/.exec(v);
    if (!m || (m[2] !== 'accepted' && m[2] !== 'declined'))
      throw new UsageError(
        `--answer takes <STATEMENT>=accepted[:<reason>] or <STATEMENT>=declined[:<reason>], not ${v}`,
      );
    return {
      statement: m[1],
      outcome: m[2],
      ...(m[3] ? { reason: m[3] } : {}),
    };
  });
  const because = one(args, 'because');
  const at = draftTime(args);
  const draft = authoring(() =>
    draftDecision(view, {
      id,
      at,
      title,
      settle,
      withdraw: args.flags.get('withdraw') ?? [],
      answers,
      ...(because !== undefined ? { because } : {}),
    }),
  );
  return writeDraft(dir, draft);
}

/**
 *
 */
async function newProposal(args: Args): Promise<number> {
  const { dir } = ledgerDir(args);
  const id = required(args, 'id');
  const by = required(args, 'by');
  const reason = required(args, 'reason');
  const content = readJsonFile(required(args, 'content'), '--content');
  const about = one(args, 'about');
  const at = draftTime(args);
  const { view } = await draftsView(dir);
  return writeDraft(
    dir,
    authoring(() =>
      draftProposal(view, {
        id,
        at,
        by,
        content,
        reason,
        ...(about !== undefined ? { about } : {}),
      }),
    ),
  );
}

/**
 *
 */
async function newFinding(args: Args): Promise<number> {
  const { dir } = ledgerDir(args);
  const id = required(args, 'id');
  const by = required(args, 'by');
  const stance = required(args, 'stance');
  if (stance !== 'notes' && stance !== 'opposes')
    throw new UsageError(`--stance must be notes or opposes, not ${stance}`);
  const content = required(args, 'content');
  const about = one(args, 'about');
  const fingerprint = one(args, 'fingerprint');
  const at = draftTime(args);
  const { view } = await draftsView(dir);
  let record;
  try {
    record = draftFinding(
      view,
      {
        id,
        at,
        by,
        stance,
        content,
        ...(about !== undefined ? { about } : {}),
        ...(fingerprint !== undefined ? { fingerprint } : {}),
      },
      draftFiles(dir).map((f) => f.draft),
    );
  } catch (e) {
    if (e instanceof DuplicateFindingError) {
      process.stdout.write(`${e.existing}\n`);
      throw new RefusedError(`${e.message}; not drafting a duplicate`);
    }
    if (e instanceof AuthoringError) throw new RefusedError(e.message);
    throw e;
  }
  return writeDraft(dir, record);
}

/**
 *
 */
function refuseWith(what: string, failures: Failure[]): never {
  throw new RefusedError(
    `${what}:\n${failures.map((f) => `  ${failureLine(f)}`).join('\n')}`,
  );
}

/**
 * A ledger that passes its check, ready for one more record.
 */
interface OpenLedger {
  dir: string;
  loaded: LoadedLedger;
  registry: ModuleRegistry;
  view: LedgerView;
}

/**
 * Load the ledger to add a record to; refused if it already fails its check.
 */
async function openLedger(args: Args): Promise<OpenLedger> {
  const { loc, dir } = ledgerDir(args);
  const registry = await loadModules(args, loc);
  const loaded = load(loc.path);
  const { result, view } = await checkLedger(loaded.ledger, {
    modules: registry,
    issues: loaded.issues,
  });
  if (!result.pass)
    refuseWith(
      'the ledger already fails its check; fix it before adding to it',
      result.failures,
    );
  return { dir, loaded, registry, view };
}

/**
 * A record the schema accepts, or a refusal naming `what`.
 */
function validRecord<T>(result: SchemaResult<T>, what: string): T {
  if (result.valid) return result.value;
  throw new RefusedError(
    `${what} does not validate against the schema: ${result.errors.slice(0, 8).join('; ')}`,
  );
}

/**
 * Append a record as the next numbered file, if the ledger still passes with
 * it. `guard` may refuse it, given the ledger as it would be. Returns the
 * file's path, as shown.
 */
async function addRecord(
  { dir, loaded, registry }: OpenLedger,
  record: LedgerRecord,
  what: string,
  guard?: (after: CheckOutcome) => void,
): Promise<string> {
  const after = await checkLedger(
    { ...loaded.ledger, records: [...loaded.ledger.records, record] },
    { base: loaded.ledger, modules: registry, issues: loaded.issues },
  );
  if (!after.result.pass)
    refuseWith(
      `${what} would make the ledger fail its check`,
      after.result.failures,
    );
  guard?.(after);

  // A new record follows the ledger's layout; a ledger with no records yet
  // starts with range folders.
  const name = recordFileName(
    (loaded.files ?? []).map((f) => basename(f)),
    record,
  );
  const ledgerFolder =
    loaded.layout === 'flat'
      ? join(dir, 'ledger')
      : join(dir, 'ledger', recordFolderFor(name));
  mkdirSync(ledgerFolder, { recursive: true });
  const file = join(ledgerFolder, name);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  return relative(process.cwd(), file) || name;
}

/**
 * The acceptance of a decision draft by `principal`.
 */
function acceptance(draft: object, principal: string): Approval {
  return { principal, digest: decisionDigest({ ...draft }) };
}

const acceptanceNote = ({ principal, digest }: Approval) =>
  `note: this acceptance is attribution, not proof: it records that ${principal} accepted digest ${digest}. Review of the pull request that adds this file is the guarantee.\n`;

/**
 * Read a draft file: a JSON object.
 */
function readDraft(draftPath: string): Record<string, unknown> {
  let parsed;
  try {
    parsed = parseJsonDetailed(readFileSync(draftPath, 'utf8'));
  } catch (e) {
    throw new RefusedError(`${draftPath}: ${errorMessage(e)}`);
  }
  if (parsed.issues.length)
    throw new RefusedError(
      `${draftPath}: not I-JSON: ${parsed.issues.map((i) => `${i.pointer || '/'} ${i.reason}`).join('; ')}`,
    );
  if (!isObject(parsed.value))
    throw new RefusedError(`${draftPath}: not a record`);
  return parsed.value;
}

/**
 * Refuse a draft that still has placeholders.
 */
function refusePlaceholders(draftPath: string, draft: unknown): void {
  const todo = placeholderPaths(draft);
  if (todo.length)
    throw new RefusedError(
      `${draftPath} still has placeholders (${PLACEHOLDER}) at ${todo.join(', ')}; write them first`,
    );
}

/**
 * Refuse a proposal that neither a human wrote nor a human sponsored. This is
 * a rule of `append`, not an invariant: `check` passes such a proposal.
 */
function requireSponsor({ view }: CheckOutcome, id: string): void {
  const s = view.statements.get(id);
  if (!s || s.record.stance !== 'proposes') return;
  if (s.tier === 'human' || s.tier === 'assisted') return;
  const { by, approvedBy } = s.record;
  const what = `proposal ${id} by ${by}`;
  if (by === 'unknown')
    throw new RefusedError(
      `${what}: a proposal with no known author can't be sponsored; name an author on the roster, or keep it as a draft`,
    );
  if (s.tier === 'unattributed')
    throw new RefusedError(
      `${what} reads as unattributed: the ledger requires a proof of its author, and it has none that verifies`,
    );
  if (approvedBy)
    throw new RefusedError(
      `${what} needs a human sponsor, and no approval in approvedBy counts: each must be by a human on the roster and carry the statement's digest, with a proof if the ledger requires one`,
    );
  throw new RefusedError(
    `${what} needs a human sponsor; pass --principal <human id>, or keep it as a draft`,
  );
}

/**
 * What `accept` and `append` start from: the ledger, and the draft --draft
 * names, which must be of the type the command adds and have no placeholder left.
 */
async function openDraft(
  args: Args,
  draftPath: string,
  type: LedgerRecord['type'],
  otherwise: string,
): Promise<{
  target: OpenLedger;
  draft: Record<string, unknown>;
}> {
  ledgerDir(args); // a usage error comes before a missing draft
  if (!existsSync(draftPath))
    throw new UsageError(`draft not found: ${draftPath}`);
  const target = await openLedger(args);
  const draft = readDraft(draftPath);
  if (draft.type !== type)
    throw new RefusedError(`${draftPath} is not a ${type}; ${otherwise}`);
  refusePlaceholders(draftPath, draft);
  return { target, draft };
}

/**
 * accept: add a decision with its acceptance as the next file, and delete the draft.
 */
async function acceptCommand(args: Args): Promise<number> {
  const draftPath = resolve(required(args, 'draft'));
  const principal = required(args, 'principal');
  const { target, draft } = await openDraft(
    args,
    draftPath,
    'decision',
    'append statements with assurance-ledger append',
  );
  if ('acceptedBy' in draft)
    throw new RefusedError(
      `${draftPath} already has acceptedBy; a draft is accepted only by this command`,
    );
  const accepted = acceptance(draft, principal);
  const record = validRecord(
    validateDecision({ ...draft, acceptedBy: [accepted] }),
    draftPath,
  );
  const shown = await addRecord(target, record, draftPath);
  unlinkSync(draftPath);
  process.stdout.write(
    `accepted ${record.id} by ${principal}: appended ${shown}, removed the draft\n${acceptanceNote(accepted)}`,
  );
  return 0;
}

/**
 * append: add a statement, with a proposal's sponsor if one is given, as the next file, and delete the draft.
 */
async function appendCommand(args: Args): Promise<number> {
  const draftPath = resolve(required(args, 'draft'));
  const sponsor = args.flags.has('principal')
    ? required(args, 'principal')
    : undefined;
  const { target, draft } = await openDraft(
    args,
    draftPath,
    'statement',
    'decisions are added with assurance-ledger accept',
  );
  const statement = validRecord(validateStatement(draft), draftPath);
  const record =
    sponsor === undefined
      ? statement
      : authoring(() => sponsorStatement(target.view, statement, sponsor));
  const shown = await addRecord(target, record, draftPath, (after) =>
    requireSponsor(after, record.id),
  );
  unlinkSync(draftPath);
  process.stdout.write(
    `appended ${record.id}${sponsor !== undefined ? ` (sponsored by ${sponsor})` : ''}: ${shown}, removed the draft\n` +
      `note: the statement's author${sponsor !== undefined ? ' and sponsor are' : ' is'} attribution, not proof. Review of the pull request that adds this file is the guarantee.\n`,
  );
  return 0;
}

/**
 * reject: decline open proposals with one accepted decision, added directly.
 */
async function rejectCommand(args: Args): Promise<number> {
  const id = required(args, 'id');
  const statements = args.flags.get('statement') ?? [];
  if (!statements.length) throw new UsageError('--statement is required');
  const principal = required(args, 'principal');
  const reason = required(args, 'reason');
  const title = one(args, 'title');
  const at = draftTime(args);
  const target = await openLedger(args);
  const draft = authoring(() =>
    draftRejection(target.view, {
      id,
      at,
      statements,
      reason,
      ...(title !== undefined ? { title } : {}),
    }),
  );
  const accepted = acceptance(draft, principal);
  const record = validRecord(
    validateDecision({ ...draft, acceptedBy: [accepted] }),
    `decision ${id}`,
  );
  const shown = await addRecord(target, record, `decision ${id}`);
  process.stdout.write(
    `rejected ${statements.join(', ')} in ${id} by ${principal}: appended ${shown}\n${acceptanceNote(accepted)}`,
  );
  return 0;
}

/**
 * The format --format names: one the config registers, else a built-in one.
 */
function formatNamed(args: Args, registered: FormatModule[]): FormatModule {
  const id = required(args, 'format');
  const all = [...registered, okfFormat];
  const format = all.find((f) => f.id === id);
  if (format) return format;
  throw new UsageError(
    `--format ${id} is not a format this ledger has (${[...new Set(all.map((f) => f.id))].join(', ')})`,
  );
}

/**
 * Run a format's or its files' code, with what it refuses as a refusal.
 */
function converting<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof FormatError) throw new RefusedError(e.message);
    throw e;
  }
}

/**
 * --claims as a test of a claim's id; undefined when it isn't given.
 */
function claimsFlag(args: Args): ((id: string) => boolean) | undefined {
  if (!args.flags.has('claims')) return undefined;
  const given = required(args, 'claims');
  if (!given.startsWith('id:'))
    throw new UsageError(
      `--claims takes id:<regex>, such as id:^BILLING-, not ${given}`,
    );
  const parsed = idRegex(given);
  if (parsed.problem !== undefined)
    throw new UsageError(`--claims ${parsed.problem}`);
  return (id) => parsed.regex.test(id);
}

/**
 * export: write the ledger, or some of its claims, in another format. A ledger with problems isn't exported.
 */
async function exportCommand(args: Args): Promise<number> {
  const out = resolve(required(args, 'out'));
  const claims = claimsFlag(args);
  const loc = ledgerLocation(args);
  const { registry, formats } = await loadConfig(args, loc);
  const format = formatNamed(args, formats);
  if (!format.export)
    throw new UsageError(`format ${format.id} can't be exported to`);
  const toFiles = format.export.bind(format);
  if (existsSync(out) && !statSync(out).isDirectory())
    throw new UsageError(`--out ${out} is not a directory`);
  const loaded = load(loc.path);
  const view = await readLedger(loaded.ledger, { modules: registry });
  const problems = ledgerProblems(loaded, view);
  if (problems.length)
    refuseWith('the ledger has problems; fix them before exporting', problems);
  const exported = exportView(view, {
    ...(claims ? { claims } : {}),
    subjects: !args.bools.has('no-subjects'),
  });
  if (claims && !exported.claims.size)
    throw new RefusedError(
      `--claims ${one(args, 'claims')} matches none of the ledger's ${count(view.claims.size, 'claim')}; nothing was exported`,
    );
  const changed = converting(() =>
    writeExport(
      out,
      { format: format.id, namespace: view.namespace },
      (previous) => toFiles(exported, previous),
      loc.dir && join(loc.dir, 'ledger'),
    ),
  );
  process.stdout.write(
    `exported ${claims ? `${exported.claims.size} of ` : ''}${count(view.claims.size, 'claim')} as ${format.id} ${format.version} to ${relative(process.cwd(), out) || '.'}: ${changed.length ? `${count(changed.length, 'file')} changed` : 'nothing changed'}\n`,
  );
  const leftOut = leftOutDependencies(exported);
  if (leftOut.length)
    process.stdout.write(
      `note: exported claims depend on ${count(leftOut.length, 'claim')} not in this export: ${leftOut.join(', ')}\n`,
    );
  return 0;
}

/**
 * A path as shown to the user: relative to the current directory, with `/`.
 */
const shownPath = (path: string) =>
  (relative(process.cwd(), path) || path).split(sep).join('/');

/**
 * The Markdown at some paths, relative to `base`, each file once, and what can't be
 * read. In a directory, files that an export wrote are left out: they name
 * withdrawn claims on purpose. A file named itself is always read.
 */
function markdownAt(
  paths: string[],
  base: string,
  missing: (path: string) => Error,
): {
  files: FormatFile[];
  problems: string[];
} {
  const files = new Map<string, string>();
  const problems = new Set<string>();
  for (const given of paths) {
    const path = resolve(base, given);
    if (!existsSync(path)) throw missing(given);
    if (!statSync(path).isDirectory()) {
      try {
        const text = decodeUtf8(readFileSync(path));
        if (text === undefined) problems.add(`${shownPath(path)}: not UTF-8`);
        else files.set(shownPath(path), text);
      } catch (e) {
        problems.add(`${shownPath(path)}: ${errorMessage(e)}`);
      }
      continue;
    }
    const tree = readTree(path, (p) => /\.md$/i.test(p));
    for (const f of converting(() => withoutExports(path, tree.files)))
      files.set(shownPath(join(path, f.path)), f.text);
    for (const p of tree.problems)
      problems.add(`${shownPath(join(path, p.path))}: ${p.reason}`);
  }
  return {
    files: [...files].map(([path, text]) => ({ path, text })),
    problems: [...problems],
  };
}

/**
 * mentions: check that the claim ids named in Markdown are settled claims.
 */
async function mentionsCommand(args: Args): Promise<number> {
  const paths = args.flags.get('in') ?? [];
  if (!paths.length) throw new UsageError('--in is required');
  const loc = ledgerLocation(args);
  const { registry, mentionPattern } = await loadConfig(args, loc);
  if (mentionPattern === undefined)
    throw new SetupError(
      'mentions needs a pattern for claim ids in the config, such as "mentions": { "pattern": "BILLING-[A-Z]+-\\\\d+" }',
    );
  const { files, problems: unread } = markdownAt(
    paths,
    process.cwd(),
    (path) => new UsageError(`--in ${path} does not exist`),
  );
  if (!files.length && !unread.length)
    throw new UsageError(
      `--in ${paths.join(', ')}: no Markdown to check (files an export wrote don't count)`,
    );
  const loaded = load(loc.path);
  const view = await readLedger(loaded.ledger, { modules: registry });
  const problems = ledgerProblems(loaded, view);
  if (problems.length)
    refuseWith(
      'the ledger has problems; fix them before checking what names its claims',
      problems,
    );
  const result = checkMentions(view, mentionPattern, files);
  const lines = [
    ...unread,
    ...result.problems.map((p) => `${p.path}:${p.line}: ${p.id} ${p.reason}`),
  ];
  process.stdout.write(
    [
      `${lines.length ? 'FAIL' : 'PASS'}  ${view.namespace}: ${count(result.mentions, 'mention')} of ${count(result.ids, 'id')} in ${count(files.length, 'file')}`,
      ...lines.map((l) => `  ${printable(l)}`),
      '',
    ].join('\n'),
  );
  return lines.length ? 1 : 0;
}

/**
 * documents: check that each document the config names deals with every claim it must.
 */
async function documentsCommand(args: Args): Promise<number> {
  const loc = ledgerLocation(args);
  const { registry, documents } = await loadConfig(args, loc);
  if (!documents.length)
    throw new SetupError(
      'documents needs documents in the config, such as "documents": [{ "claims": "id:^BILLING-", "in": ["skills/billing"] }]',
    );
  const read = documents.map((d) => {
    const name = d.in.join(', ');
    const found = markdownAt(
      d.in,
      loc.top ?? process.cwd(),
      (path) => new SetupError(`documents: ${path} does not exist`),
    );
    if (!found.files.length && !found.problems.length)
      throw new SetupError(
        `documents: ${name}: no Markdown to check (files an export wrote don't count)`,
      );
    return { ...found, name, claims: d.claims };
  });
  const loaded = load(loc.path);
  const view = await readLedger(loaded.ledger, { modules: registry });
  const problems = ledgerProblems(loaded, view);
  if (problems.length)
    refuseWith(
      'the ledger has problems; fix them before checking documents against its claims',
      problems,
    );
  const results = read.map(({ name, claims, files, problems: unread }) => {
    const r = checkDocument(view, claims, files);
    const lines = [
      ...unread,
      ...r.problems.map((p) =>
        p.path === undefined ? p.reason : `${p.path}:${p.line}: ${p.reason}`,
      ),
    ];
    return {
      pass: !lines.length,
      text: [
        `${lines.length ? 'FAIL' : 'PASS'}  ${view.namespace} (${printable(name)}): ${r.explained} explained, ${r.omitted} omitted, ${r.notConsidered} not considered`,
        ...lines.map((l) => `  ${printable(l)}`),
        '',
      ].join('\n'),
    };
  });
  process.stdout.write(results.map((r) => r.text).join(''));
  return results.every((r) => r.pass) ? 0 : 1;
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/**
 * One line of the import listing.
 */
function stateLine(s: ImportState): string {
  const title = s.title ? ` (${s.title})` : '';
  const claim = s.claim ? `, claim ${s.claim}` : '';
  const imported = s.statement ? `  imported as ${s.statement}${claim}` : '';
  const same = s.sameText ? '; its sentence is still the same' : '';
  const retired = s.retired ? '; retired there' : '';
  return printable(
    `${s.status.padEnd(14)}  ${s.key}${title}${imported}${same}${retired}`,
  );
}

/**
 * --consequence as a number. The schema says which numbers are allowed; this only refuses what isn't one.
 */
function consequenceFlag(args: Args): number | undefined {
  const given = one(args, 'consequence');
  if (given === undefined) return undefined;
  if (!/^[1-4]$/.test(given))
    throw new UsageError(`--consequence must be 1, 2, 3 or 4, not ${given}`);
  return Number(given);
}

/**
 * The file of the draft already made from an item, if there is one: finish or delete it before drafting another.
 */
function draftedFrom(
  dir: string,
  source: string,
  key: string,
): string | undefined {
  return draftFiles(dir).find(
    ({ draft }) =>
      isObject(draft) &&
      isObject(draft.origin) &&
      draft.origin.source === source &&
      draft.origin.key === key,
  )?.name;
}

/**
 * What the ledger calls an outside directory: --name, else its path in the
 * repository, which is the same on every machine.
 */
function sourceName(args: Args, loc: Location, from: string): string {
  if (args.flags.has('name')) return required(args, 'name').normalize('NFC');
  const path = loc.top && repoRelative(loc.top, from);
  if (path && path !== '.') return path.normalize('NFC');
  throw new UsageError(
    `--name is required for ${from}, which is ${path ? 'the repository itself' : "not inside the ledger's repository"}: give it a name, and use the same one each time`,
  );
}

/**
 * How an import is made, for its record.
 */
function provenanceOf(format: FormatModule, file: string): ImportProvenance {
  let blob: string | undefined;
  try {
    blob = execFileSync('git', ['hash-object', '--', file], {
      cwd: dirname(file),
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
  } catch {
    // no git: the record does without
  }
  return {
    format: `${format.id}@${format.version}`,
    ...(format.digestVersion !== undefined
      ? { digestVersion: format.digestVersion }
      : {}),
    ...(blob ? { blob } : {}),
  };
}

/**
 * import: list what an outside tree holds, or draft a proposal from one item of it. It never writes to the ledger.
 */
async function importCommand(args: Args): Promise<number> {
  const { loc, dir } = ledgerDir(args);
  const from = resolve(required(args, 'from'));
  if (!existsSync(from) || !statSync(from).isDirectory())
    throw new UsageError(`--from ${from} is not a directory`);
  const selected = one(args, 'select');
  if (selected === undefined) {
    for (const f of ['by', 'at', 'about', 'reason', 'consequence', 'subject'])
      if (args.flags.has(f)) throw new UsageError(`--${f} needs --select`);
    if (args.bools.has('mirror'))
      throw new UsageError('--mirror needs --select');
  }
  const { formats, registry } = await loadConfig(args, loc);
  const format = formatNamed(args, formats);
  if (!format.import)
    throw new UsageError(`format ${format.id} can't be imported from`);
  const source = `${format.id}:${sourceName(args, loc, from)}`;
  if (printable(source) !== source)
    throw new UsageError(
      `--name: ${printable(source)} has characters that can't be seen; give another name`,
    );
  const tree = readTree(from, format.accepts?.bind(format));
  const toItems = format.import.bind(format);
  const read = converting(() => toItems(tree.files));
  const hidden = read.items.filter((i) => printable(i.key) !== i.key);
  const items = read.items.filter((i) => !hidden.includes(i));
  const problems = [
    ...tree.problems,
    ...read.problems,
    ...hidden.map((i) => ({
      path: i.path,
      reason: "its name has characters that can't be seen",
    })),
  ];
  for (const p of problems)
    process.stderr.write(
      `warning: ${printable(`${p.path}: ${p.reason}`)}; skipped\n`,
    );
  const { view } = await draftsView(dir);
  const similar = similarSource(view, source);
  if (similar) {
    const what = `nothing was imported from ${source}, but ${printable(similar)} was; if it is the same place, use the same --from or --name`;
    // a name given on purpose is taken at its word
    if (selected !== undefined && !args.flags.has('name'))
      throw new RefusedError(`${what}; if it isn't, give it a --name`);
    process.stderr.write(`warning: ${what}\n`);
  }

  if (selected === undefined) {
    const states = importStates(view, source, items, format.digestVersion);
    process.stdout.write(
      args.bools.has('json')
        ? `${JSON.stringify({ source, items: states, problems }, null, 2)}\n`
        : `${source}: ${count(states.length, 'item')}\n${states.map((s) => `  ${stateLine(s)}\n`).join('')}`,
    );
    return 0;
  }

  if (args.bools.has('json'))
    throw new UsageError('--json is for the listing; leave out --select');
  const eq = selected.indexOf('=');
  if (eq <= 0 || eq === selected.length - 1)
    throw new UsageError(`--select takes <ID>=<item>, not ${selected}`);
  const key = selected.slice(eq + 1).normalize('NFC');
  const by = required(args, 'by');
  const about = one(args, 'about');
  const consequence = consequenceFlag(args);
  const subjects = args.flags.get('subject');
  const reason = one(args, 'reason');
  const at = draftTime(args);
  const item = items.find((i) => i.key === key);
  if (!item)
    throw new RefusedError(
      `${printable(source)} has no item ${printable(key)}; run import without --select to list them`,
    );
  const drafted = draftedFrom(dir, source, key);
  if (drafted)
    throw new RefusedError(
      `${printable(key)} is already drafted in ${drafted}; finish that draft, or delete it first`,
    );
  let mirror: string | undefined;
  if (args.bools.has('mirror')) {
    if (!format.mirrorLocator)
      throw new UsageError(`--mirror: format ${format.id} has no mirrors`);
    const path = loc.top && repoRelative(loc.top, join(from, item.path));
    if (!path)
      throw new UsageError(
        '--mirror needs --from to be inside the git repository of the ledger',
      );
    mirror = format.mirrorLocator(path);
    if (mirror === undefined)
      throw new RefusedError(
        `--mirror: ${printable(path)} can't be a mirror; rename the file first`,
      );
  }
  const draft = authoring(() =>
    draftImport(view, {
      id: selected.slice(0, eq),
      at,
      by,
      source,
      item,
      provenance: provenanceOf(format, join(from, item.path)),
      ...(about !== undefined ? { about } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(consequence !== undefined ? { consequence } : {}),
      ...(subjects ? { subjects } : {}),
      ...(mirror !== undefined ? { mirror } : {}),
    }),
  );
  const written = writeDraft(dir, draft);
  if (item.text && item.text.length > 500)
    process.stdout.write(
      `note: its text is ${item.text.length} characters long, and a claim is one sentence; shorten it in the draft\n`,
    );
  if (
    mirror !== undefined &&
    !bindingFor(requiredBindings(view.modules, registry), locatorScheme(mirror))
  )
    process.stdout.write(
      `note: no module this ledger requires reads ${locatorScheme(mirror)}: mirrors, so this one will be not-checked\n`,
    );
  return written;
}

/**
 *
 */
async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (
    args.command === 'help' ||
    args.command === '--help' ||
    args.bools.has('help')
  ) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (args.command === 'check') return check(args);
  if (args.command === 'brief') return brief(args);
  if (args.command === 'head') return headCommand(args);
  if (args.command === 'evidence') return evidenceCommand(args);
  if (args.command === 'report') return reportCommand(args);
  if (args.command === 'new decision') return newDecision(args);
  if (args.command === 'new proposal') return newProposal(args);
  if (args.command === 'new finding') return newFinding(args);
  if (args.command === 'accept') return acceptCommand(args);
  if (args.command === 'append') return appendCommand(args);
  if (args.command === 'reject') return rejectCommand(args);
  if (args.command === 'export') return exportCommand(args);
  if (args.command === 'mentions') return mentionsCommand(args);
  if (args.command === 'documents') return documentsCommand(args);
  if (args.command === 'import') return importCommand(args);
  throw new UsageError(`unknown command ${args.command}`);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    if (e instanceof UsageError)
      process.stderr.write(`error: ${e.message}\n\n${USAGE}\n`);
    else if (e instanceof SetupError)
      process.stderr.write(`error: ${e.message}\n`);
    else if (e instanceof RefusedError) {
      process.stderr.write(
        `refused: ${e.message
          .split('\n')
          .map((l) => printable(l))
          .join('\n')}\n`,
      );
      process.exitCode = 1;
      return;
    } else
      process.stderr.write(
        `internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`,
      );
    process.exitCode = 2;
  },
);
