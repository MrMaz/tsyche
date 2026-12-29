/**
 * Narrowing for values whose type isn't known: parsed JSON, a module's
 * exports, whatever a `catch` caught. Each checks what it claims.
 */

/**
 * True for an object that isn't null or an array: something with members to read.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A value's `id`, if it is an object with a string there.
 */
export function idOf(value: unknown): string | undefined {
  return isObject(value) && typeof value.id === 'string' ? value.id : undefined;
}

/**
 * What a caught value says: its message, or the value itself as text. Reads
 * the message structurally, because an Error from another realm isn't an
 * `instanceof` this one's. Anything can be thrown, so this never throws.
 */
export function errorMessage(caught: unknown): string {
  if (isObject(caught) && typeof caught.message === 'string')
    return caught.message;
  try {
    return typeof caught === 'object' ? JSON.stringify(caught) : String(caught);
  } catch {
    return 'a value with no text form was thrown';
  }
}

/**
 * Characters that can hide or disguise text: controls, line separators, and
 * invisible formatting such as direction overrides. The two joiners some
 * scripts and emoji need are allowed.
 */
const UNPRINTABLE = /[\p{Cc}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/gu;

/**
 * Text that is safe to print on one line: each unprintable character is replaced, by default with its code.
 */
export function printable(
  text: string,
  replace: (c: string) => string = (c) =>
    `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`,
): string {
  return text.replace(UNPRINTABLE, replace);
}
