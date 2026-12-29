/**
 * Types for the Assurance Ledger Core v0.1 (draft). They follow
 * `schema/assurance-ledger.schema.json`; the schema is authoritative.
 */

/**
 * A locator: `<scheme>:<rest>`, defined by a binding module (core §4, §8).
 */
export type Locator = string;

/**
 * `sha256:` followed by 64 lowercase hex digits (core §4).
 */
export type Digest = string;

/**
 * A head (core §4).
 */
export type Head = string;

export type PrincipalKind = 'human' | 'agent' | 'process';

export interface Identity {
  scheme: string;
  value: string;
}

export interface Principal {
  id: string;
  kind: PrincipalKind;
  identity?: Identity;
}

export interface Proof {
  scheme: string;
  value: string;
}

/**
 * Module fields keyed by module id.
 */
export type Ext = Record<string, Record<string, unknown>>;

/**
 * A claim's content (core §4).
 */
export interface ClaimContent {
  text: string;
  /**
   * Where a copy of the text is kept outside the ledger.
   */
  mirror?: Locator;
  consequence: 1 | 2 | 3 | 4;
  subjects?: Locator[];
  enforced?: boolean;
  dependsOn?: string[];
  ext?: Ext;
}

/**
 * An acceptance on a decision, or an approval on a statement.
 */
export interface Approval {
  principal: string;
  digest: Digest;
  proof?: Proof;
}

export interface SettleItem {
  claim: string;
  content?: ClaimContent;
  withdraw?: true;
  supersedes?: string;
  because?: string;
}

export interface Answer {
  statement: string;
  outcome: 'accepted' | 'declined';
  reason: string;
  claim?: string;
  duplicateOf?: string;
}

export interface Sets {
  roster?: { add?: Principal[]; remove?: string[] };
  modules?: { require?: string[]; drop?: string[] };
}

export interface DecisionRecord {
  type: 'decision';
  id: string;
  /**
   * When it was made: an RFC 3339 date-time with an offset, as its writer asserts it (core §4).
   */
  at: string;
  title?: string;
  context?: string;
  settles?: SettleItem[];
  answers?: Answer[];
  sets?: Sets;
  acceptedBy: Approval[];
  ext?: Ext;
}

export type Stance = 'supports' | 'opposes' | 'proposes' | 'notes';

export interface Proposal {
  content?: ClaimContent;
  withdraw?: true;
  reason: string;
}

export interface Examined {
  locator: Locator;
  digest: string;
}

export interface Origin {
  source: string;
  key: string;
  digest: string;
}

export interface StatementRecord {
  type: 'statement';
  id: string;
  by: string;
  via?: string;
  proof?: Proof;
  approvedBy?: Approval[];
  about?: string;
  stance: Stance;
  content?: string;
  proposal?: Proposal;
  examined?: Examined[];
  origin?: Origin;
  replaces?: string;
  /**
   * When it was made: an RFC 3339 date-time with an offset, as its writer asserts it (core §4).
   */
  at: string;
  ext?: Ext;
}

export type LedgerRecord = DecisionRecord | StatementRecord;

/**
 * A whole ledger in the single-document form of the schema.
 */
export interface Ledger {
  $schema?: string;
  $comment?: string;
  assuranceLedger: string;
  namespace: string;
  records: LedgerRecord[];
}

/**
 * A ledger as loaded, before anything has checked it: its files may hold any
 * JSON at all. Reading or checking it says which records are valid.
 */
export interface UncheckedLedger {
  $schema?: unknown;
  $comment?: unknown;
  assuranceLedger?: unknown;
  namespace?: unknown;
  records: readonly unknown[];
}

export type Tier = 'human' | 'assisted' | 'autonomous' | 'unattributed';

export type MirrorStatus = 'matches' | 'drifted' | 'missing' | 'not-checked';

export interface MirrorReport {
  claim: string;
  status: MirrorStatus;
}

export interface Failure {
  invariant?: 1 | 2 | 3 | 4;
  profile?: string;
  module?: string;
  reason: string;
  record?: string;
}

export interface CheckerInputs {
  baseHead?: Head;
  head: Head;
  change?: Digest;
  expectedHead?: Head;
  outsideState?: string;
  [other: string]: string | undefined;
}

/**
 * The checker result (`$defs/checkerResult`).
 */
export interface CheckerResult {
  pass: boolean;
  inputs: CheckerInputs;
  failures: Failure[];
  mirrors: MirrorReport[];
  ext?: Ext;
}

export interface OpenItem {
  statement: string;
  /**
   * The statement's `at`.
   */
  at: string;
  stance: 'opposes' | 'proposes';
  about?: string;
  proposal?: Proposal;
  by: string;
  tier: Tier;
}

export interface BriefItem {
  claim: string;
  decision: string;
  /**
   * The settling decision's `at`.
   */
  decisionAt: string;
  content?: ClaimContent;
  withdrawn?: true;
  mirrorStatus?: MirrorStatus;
  open?: OpenItem[];
  ext?: Ext;
}

export interface DeclinedItem {
  statement: string;
  /**
   * The proposal's `at`.
   */
  at: string;
  decision: string;
  /**
   * The declining decision's `at`.
   */
  decisionAt: string;
  reason: string;
  claim?: string;
  by: string;
  tier: Tier;
  proposal?: Proposal;
}

/**
 * The brief (`$defs/brief`).
 */
export interface Brief {
  locators: Locator[];
  claims: BriefItem[];
  declined: DeclinedItem[];
  open?: OpenItem[];
}
