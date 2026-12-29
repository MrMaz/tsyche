import { join } from 'node:path';

import type { ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

import type { CoversRun } from './covers-run';
import type { EvidenceResult } from './evidence';
import { type SchemaResult, readSchema, runSchema } from './validation';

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

/**
 * A validator for the JSON Schema (2020-12) in the file at `path`, compiled on first use.
 */
function validatorFor<T>(path: string): (value: unknown) => SchemaResult<T> {
  let compiled: ValidateFunction<T> | undefined;
  return (value) => {
    if (!compiled) {
      const ajv = new Ajv2020({ allErrors: true, strict: false });
      addFormats(ajv);
      compiled = ajv.compile<T>(readSchema(path));
    }
    return runSchema(compiled, value);
  };
}

/**
 * Validate a covers run file against `schema/covers-run.schema.json`.
 */
export const validateCoversRun = validatorFor<CoversRun>(
  COVERS_RUN_SCHEMA_PATH,
);

/**
 * Validate an evidence result against `schema/evidence-result.schema.json`.
 */
export const validateEvidenceResult = validatorFor<EvidenceResult>(
  EVIDENCE_RESULT_SCHEMA_PATH,
);
