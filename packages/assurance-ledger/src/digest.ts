import { createHash } from 'node:crypto';

import canonicalize from 'canonicalize';

import type {
  DecisionRecord,
  Digest,
  Head,
  LedgerRecord,
  StatementRecord,
  UncheckedLedger,
} from './types';

/**
 * The RFC 8785 (JCS) form of a JSON value.
 */
export function jcs(value: unknown): string {
  const s = canonicalize(value);
  if (s === undefined) throw new TypeError('value has no JSON form');
  return s;
}

/**
 * SHA-256 over the JCS form, written `sha256:` + 64 lowercase hex digits (core §4).
 */
export function digest(value: unknown): Digest {
  return `sha256:${createHash('sha256').update(jcs(value), 'utf8').digest('hex')}`;
}

/**
 * A decision's digest: without `acceptedBy` (core §4).
 */
export function decisionDigest(
  decision: DecisionRecord | Record<string, unknown>,
): Digest {
  return digest(omit(decision, ['acceptedBy']));
}

/**
 * A statement's digest: without `proof` and `approvedBy` (core §4).
 */
export function statementDigest(
  statement: StatementRecord | Record<string, unknown>,
): Digest {
  return digest(omit(statement, ['proof', 'approvedBy']));
}

/**
 * A shallow copy of `value` without the given members.
 */
function omit(value: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(([k]) => !keys.includes(k)),
  );
}

/**
 * A record's digest, which acceptances and approvals carry (core §4).
 */
export function recordDigest(record: LedgerRecord): Digest {
  return record.type === 'decision'
    ? decisionDigest(record)
    : statementDigest(record);
}

/**
 * The head of an empty ledger: digest of `[assuranceLedger, namespace]` (core §4).
 */
export function emptyHead(assuranceLedger: unknown, namespace: unknown): Head {
  return digest([assuranceLedger, namespace]);
}

/**
 * The head after a record: digest of `[previousHead, wholeRecord]` (core §4).
 */
export function nextHead(previous: Head, record: unknown): Head {
  return digest([previous, record]);
}

type HeadInput = Pick<
  UncheckedLedger,
  'assuranceLedger' | 'namespace' | 'records'
>;

/**
 * The head at every point: index 0 is the empty ledger, index k the head
 * after the first k records. Length is `records.length + 1`.
 */
export function heads(ledger: HeadInput): Head[] {
  const out: Head[] = [emptyHead(ledger.assuranceLedger, ledger.namespace)];
  for (const r of ledger.records) out.push(nextHead(out[out.length - 1], r));
  return out;
}

/**
 * The head after the last record.
 */
export function head(ledger: HeadInput): Head {
  const h = heads(ledger);
  return h[h.length - 1];
}

/**
 * `change` in the checker result: digest of the JSON array of the change's records (core §6).
 */
export function changeDigest(records: readonly unknown[]): Digest {
  return digest(records);
}
