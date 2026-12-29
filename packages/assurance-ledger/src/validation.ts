import { readFileSync } from 'node:fs';

import type { ErrorObject, ValidateFunction } from 'ajv';

import { isObject } from './guards';

/**
 * What a schema says about a value: the value, typed as what it was proved to be, or why it isn't that.
 */
export type SchemaResult<T = unknown> =
  | { valid: true; errors: string[]; value: T }
  | { valid: false; errors: string[] };

/**
 * Each schema error as one line, naming the values allowed or the member that isn't.
 */
function format(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((e) => {
    const allowed: unknown = e.params?.allowedValues;
    const extra: unknown = e.params?.additionalProperty;
    const detail = Array.isArray(allowed)
      ? ` (${allowed.join(', ')})`
      : typeof extra === 'string'
        ? ` (found ${JSON.stringify(extra)})`
        : '';
    return `${e.instancePath || '/'} ${e.message ?? 'is invalid'}${detail}`;
  });
}

/**
 * Run a compiled schema. The value comes back typed only when it is valid.
 */
export function runSchema<T>(
  validate: ValidateFunction<T>,
  value: unknown,
): SchemaResult<T> {
  if (validate(value)) return { valid: true, errors: [], value };
  return { valid: false, errors: format(validate.errors) };
}

/**
 * Read a JSON Schema shipped with this package.
 */
export function readSchema(path: string): Record<string, unknown> {
  const schema: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isObject(schema)) throw new TypeError(`${path}: not a JSON Schema`);
  return schema;
}
