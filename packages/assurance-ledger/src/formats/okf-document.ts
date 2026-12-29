import { parseDocument, stringify } from 'yaml';

import { digest } from '../digest';
import { errorMessage, isObject, printable } from '../guards';
import { ijsonIssuesOf } from '../json';
import type { Digest } from '../types';

/**
 * An OKF Markdown file, split into its frontmatter and its body (OKF v0.3 §4).
 */
export interface OkfDocument {
  frontmatter: Record<string, unknown>;
  body: string;
}

/**
 * A file's frontmatter text and body, or undefined when it has no frontmatter block.
 */
export function splitOkf(
  text: string,
): { yaml: string; body: string } | undefined {
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  if (lines[0] !== '---') return undefined;
  const end = lines.indexOf('---', 1);
  if (end < 0) return undefined;
  return {
    yaml: lines.slice(1, end).join('\n'),
    body: lines.slice(end + 1).join('\n'),
  };
}

/**
 * Read a file. Undefined when it has no frontmatter; throws when it has some that isn't a YAML mapping.
 */
export function parseOkf(text: string): OkfDocument | undefined {
  const parts = splitOkf(text);
  if (!parts) return undefined;
  const doc = parseDocument(parts.yaml, {
    version: '1.2',
    schema: 'core',
    logLevel: 'silent',
  });
  if (doc.errors.length)
    throw new Error(
      `the frontmatter is not valid YAML: ${errorMessage(doc.errors[0]).split('\n')[0]}`,
    );
  // a tag this schema doesn't know, whose meaning would be a guess
  if (doc.warnings.length)
    throw new Error(
      `the frontmatter is not plain YAML: ${errorMessage(doc.warnings[0]).split('\n')[0]}`,
    );
  const value: unknown = doc.toJS();
  if (!isObject(value)) throw new Error('the frontmatter is not a mapping');
  if (
    ijsonIssuesOf(Object.values(value).filter((v) => typeof v === 'string'))
      .length
  )
    throw new Error('the frontmatter has text that is not valid Unicode');
  return { frontmatter: value, body: parts.body };
}

/**
 * Write a file. Strings are always quoted and never folded, so a value can't
 * be read as another type or end the block.
 */
export function renderOkf({ frontmatter, body }: OkfDocument): string {
  const yaml = stringify(frontmatter, {
    version: '1.2',
    schema: 'core',
    aliasDuplicateObjects: false,
    blockQuote: false,
    defaultKeyType: 'PLAIN',
    defaultStringType: 'QUOTE_DOUBLE',
    doubleQuotedAsJSON: true,
    doubleQuotedMinMultiLineLength: Number.MAX_SAFE_INTEGER,
    lineWidth: 0,
  });
  return `---\n${yaml}---\n${body}`;
}

/**
 * A field's text, trimmed; undefined when absent, empty or not a scalar (OKF
 * §11.2). A number or boolean is written as in JSON.
 */
export function textField(
  frontmatter: Record<string, unknown>,
  key: string,
): string | undefined {
  const v = frontmatter[key];
  const scalar =
    typeof v === 'string' ||
    typeof v === 'boolean' ||
    (typeof v === 'number' && Number.isFinite(v));
  return scalar ? String(v).trim() || undefined : undefined;
}

/**
 * Outside text as one line, without characters that could hide or disguise it.
 */
export function oneLine(text: string): string {
  return printable(text.replace(/\s+/g, ' '), () => ' ')
    .replace(/ +/g, ' ')
    .trim();
}

/**
 * The definition {@link okfDigest} implements. Change it with the definition.
 */
export const OKF_DIGEST_VERSION = 1;

/**
 * Digest of what a document says, recorded as `origin.digest`: SHA-256 over
 * the RFC 8785 form of `{ title, description, status, superseded_by, body }`.
 *
 * - Line endings are first made LF.
 * - A field is its {@link textField}, or `null` without one, except `status`,
 *   which is then `"stable"`, as OKF reads it (§5.4).
 * - `body` is everything after the frontmatter, trimmed.
 *
 * The review and date fields are left out, so a new review is not a change.
 * Records keep these digests for good: a change here makes every imported
 * document read as changed.
 */
export function okfDigest({ frontmatter, body }: OkfDocument): Digest {
  return digest({
    title: textField(frontmatter, 'title') ?? null,
    description: textField(frontmatter, 'description') ?? null,
    status: textField(frontmatter, 'status') ?? 'stable',
    superseded_by: textField(frontmatter, 'superseded_by') ?? null,
    body: body.trim(),
  });
}
