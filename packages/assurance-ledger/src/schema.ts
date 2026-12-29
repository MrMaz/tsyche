import { join } from 'node:path';

import type { ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

import { isObject } from './guards';
import type {
  Brief,
  CheckerResult,
  ClaimContent,
  DecisionRecord,
  Ledger,
  LedgerRecord,
  StatementRecord,
} from './types';
import { type SchemaResult, readSchema, runSchema } from './validation';

export type { SchemaResult } from './validation';

/**
 * Path of the core JSON Schema shipped with this package.
 */
export const SCHEMA_PATH = join(
  __dirname,
  '..',
  'schema',
  'assurance-ledger.schema.json',
);

let cached: Validators | undefined;

interface Validators {
  schema: Record<string, unknown>;
  ledger: ValidateFunction<Ledger>;
  record: ValidateFunction<LedgerRecord>;
  decision: ValidateFunction<DecisionRecord>;
  statement: ValidateFunction<StatementRecord>;
  checkerResult: ValidateFunction<CheckerResult>;
  brief: ValidateFunction<Brief>;
  claim: ValidateFunction<ClaimContent>;
  timestamp: ValidateFunction<string>;
}

/**
 *
 */
function validators(): Validators {
  if (cached) return cached;
  const schema = readSchema(SCHEMA_PATH);
  const id = String(schema.$id);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(schema);
  // the types follow the schema (types.ts), so what it validates has them
  const def = <T>(name: string) =>
    ajv.compile<T>({ $ref: `${id}#/$defs/${name}` });
  cached = {
    schema,
    ledger: ajv.compile<Ledger>({ $ref: id }),
    record: def<LedgerRecord>('record'),
    decision: def<DecisionRecord>('decision'),
    statement: def<StatementRecord>('statement'),
    checkerResult: def<CheckerResult>('checkerResult'),
    brief: def<Brief>('brief'),
    claim: def<ClaimContent>('claim'),
    timestamp: def<string>('timestamp'),
  };
  return cached;
}

/**
 * The core JSON Schema (2020-12) as an object.
 */
export function coreSchema(): Record<string, unknown> {
  return validators().schema;
}

/**
 * Validate one record against `$defs/record`. Records are validated against
 * `decision` or `statement` directly by their `type`, which is equivalent to
 * the schema's `oneOf` and gives clearer errors.
 */
export function validateRecord(record: unknown): SchemaResult<LedgerRecord> {
  const type = isObject(record) ? record.type : undefined;
  if (type === 'decision') return validateDecision(record);
  if (type === 'statement') return validateStatement(record);
  return runSchema(validators().record, record);
}

/**
 * Validate a decision against `$defs/decision`.
 */
export function validateDecision(
  record: unknown,
): SchemaResult<DecisionRecord> {
  return runSchema(validators().decision, record);
}

/**
 * Validate a statement against `$defs/statement`.
 */
export function validateStatement(
  record: unknown,
): SchemaResult<StatementRecord> {
  return runSchema(validators().statement, record);
}

/**
 * Validate a whole single-document ledger.
 */
export function validateLedger(ledger: unknown): SchemaResult<Ledger> {
  return runSchema(validators().ledger, ledger);
}

/**
 * Validate a checker result against `$defs/checkerResult`.
 */
export function validateCheckerResult(
  result: unknown,
): SchemaResult<CheckerResult> {
  return runSchema(validators().checkerResult, result);
}

/**
 * Validate a brief against `$defs/brief`.
 */
export function validateBrief(brief: unknown): SchemaResult<Brief> {
  return runSchema(validators().brief, brief);
}

/**
 * Validate a claim's content against `$defs/claim`.
 */
export function validateClaimContent(
  content: unknown,
): SchemaResult<ClaimContent> {
  return runSchema(validators().claim, content);
}

/**
 * Validate a record's `at` against `$defs/timestamp`: an RFC 3339 date-time
 * with an offset (`Z` or ±hh:mm), as invariant 1 requires (core §4, §6).
 */
export function validateTimestamp(at: unknown): SchemaResult<string> {
  return runSchema(validators().timestamp, at);
}
