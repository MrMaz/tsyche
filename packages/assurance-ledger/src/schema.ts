import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ErrorObject, ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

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
  ledger: ValidateFunction;
  record: ValidateFunction;
  decision: ValidateFunction;
  statement: ValidateFunction;
  checkerResult: ValidateFunction;
  brief: ValidateFunction;
  claim: ValidateFunction;
  timestamp: ValidateFunction;
}

/**
 *
 */
function validators(): Validators {
  if (cached) return cached;
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as Record<
    string,
    unknown
  > & { $id: string };
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(schema);
  const def = (name: string) =>
    ajv.compile({ $ref: `${schema.$id}#/$defs/${name}` });
  cached = {
    schema,
    ledger: ajv.getSchema(schema.$id) as ValidateFunction,
    record: def('record'),
    decision: def('decision'),
    statement: def('statement'),
    checkerResult: def('checkerResult'),
    brief: def('brief'),
    claim: def('claim'),
    timestamp: def('timestamp'),
  };
  return cached;
}

/**
 * The core JSON Schema (2020-12) as an object.
 */
export function coreSchema(): Record<string, unknown> {
  return validators().schema;
}

export interface SchemaResult {
  valid: boolean;
  errors: string[];
}

/**
 *
 */
function format(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map(
    (e) =>
      `${e.instancePath || '/'} ${e.message ?? 'is invalid'}${e.params && 'allowedValues' in e.params ? ` (${(e.params as { allowedValues: unknown[] }).allowedValues.join(', ')})` : ''}`,
  );
}

/**
 *
 */
function run(fn: ValidateFunction, value: unknown): SchemaResult {
  const valid = fn(value) as boolean;
  return { valid, errors: valid ? [] : format(fn.errors) };
}

/**
 * Validate one record against `$defs/record`. Records are validated against
 * `decision` or `statement` directly by their `type`, which is equivalent to
 * the schema's `oneOf` and gives clearer errors.
 */
export function validateRecord(record: unknown): SchemaResult {
  const v = validators();
  const type = (record as { type?: unknown } | null)?.type;
  if (type === 'decision') return run(v.decision, record);
  if (type === 'statement') return run(v.statement, record);
  return run(v.record, record);
}

/**
 * Validate a whole single-document ledger.
 */
export function validateLedger(ledger: unknown): SchemaResult {
  return run(validators().ledger, ledger);
}

/**
 * Validate a checker result against `$defs/checkerResult`.
 */
export function validateCheckerResult(result: unknown): SchemaResult {
  return run(validators().checkerResult, result);
}

/**
 * Validate a brief against `$defs/brief`.
 */
export function validateBrief(brief: unknown): SchemaResult {
  return run(validators().brief, brief);
}

/**
 * Validate a claim's content against `$defs/claim`.
 */
export function validateClaimContent(content: unknown): SchemaResult {
  return run(validators().claim, content);
}

/**
 * Validate a record's `at` against `$defs/timestamp`: an RFC 3339 date-time
 * with an offset (`Z` or ±hh:mm), as invariant 1 requires (core §4, §6).
 */
export function validateTimestamp(at: unknown): SchemaResult {
  return run(validators().timestamp, at);
}
