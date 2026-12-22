import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ErrorObject, ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

import type { SchemaResult } from './schema';

/**
 * Path of the covers run schema shipped with this package.
 */
export const COVERS_RUN_SCHEMA_PATH = join(
  __dirname,
  '..',
  'schema',
  'covers-run.schema.json',
);
/**
 * Path of the evidence result schema shipped with this package.
 */
export const EVIDENCE_RESULT_SCHEMA_PATH = join(
  __dirname,
  '..',
  'schema',
  'evidence-result.schema.json',
);

const cache = new Map<string, ValidateFunction>();

/**
 *
 */
function compiled(path: string): ValidateFunction {
  let fn = cache.get(path);
  if (!fn) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    fn = ajv.compile(
      JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>,
    );
    cache.set(path, fn);
  }
  return fn;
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
 * Validate a value against the JSON Schema (2020-12) in the file at `path`. The compiled schema is cached per path.
 */
export function validateWith(path: string, value: unknown): SchemaResult {
  const fn = compiled(path);
  const valid = fn(value) as boolean;
  return { valid, errors: valid ? [] : format(fn.errors) };
}

/**
 * Validate a covers run file against `schema/covers-run.schema.json`.
 */
export function validateCoversRun(value: unknown): SchemaResult {
  return validateWith(COVERS_RUN_SCHEMA_PATH, value);
}

/**
 * Validate an evidence result against `schema/evidence-result.schema.json`.
 */
export function validateEvidenceResult(value: unknown): SchemaResult {
  return validateWith(EVIDENCE_RESULT_SCHEMA_PATH, value);
}
