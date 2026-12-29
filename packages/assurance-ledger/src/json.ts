/**
 * A JSON parser that reports I-JSON (RFC 7493) violations that `JSON.parse`
 * hides: duplicate member names, unpaired surrogates, and numbers that don't
 * fit an IEEE 754 double (core §4, §6 invariant 1).
 */

export interface JsonIssue {
  /**
   * JSON Pointer to the value concerned ("" is the root).
   */
  pointer: string;
  reason: string;
}

export interface ParsedJson {
  value: unknown;
  issues: JsonIssue[];
}

/**
 * Thrown when text is not JSON at all.
 */
export class JsonSyntaxError extends SyntaxError {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(`${message} at position ${position}`);
    this.name = 'JsonSyntaxError';
  }
}

/**
 * Thrown by {@link parseIJson} when text is JSON but not I-JSON.
 */
export class IJsonError extends Error {
  constructor(readonly issues: JsonIssue[]) {
    super(
      `not I-JSON: ${issues.map((i) => `${i.pointer || '/'}: ${i.reason}`).join('; ')}`,
    );
    this.name = 'IJsonError';
  }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/**
 *
 */
function escapePointer(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * True if the string has an unpaired UTF-16 surrogate.
 */
export function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) {
        i++;
        continue;
      }
      return true;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

/**
 * Parse JSON text, returning the value (later duplicate members win, as in
 * `JSON.parse`) and every I-JSON issue found. Throws {@link JsonSyntaxError}
 * on malformed JSON.
 */
export function parseJsonDetailed(text: string): ParsedJson {
  const issues: JsonIssue[] = [];
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1; // a BOM is ignored (RFC 8259 §8.1 allows parsers to)

  const ws = () => {
    while (i < text.length) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
      else break;
    }
  };

  const str = (pointer: string): string => {
    const start = i;
    i++; // opening quote
    while (i < text.length) {
      const c = text.charCodeAt(i);
      if (c === 0x22) break;
      if (c === 0x5c) {
        i += 2;
        continue;
      }
      if (c < 0x20) throw new JsonSyntaxError('control character in string', i);
      i++;
    }
    if (i >= text.length)
      throw new JsonSyntaxError('unterminated string', start);
    i++; // closing quote
    let s: unknown;
    try {
      s = JSON.parse(text.slice(start, i));
    } catch {
      // not a string: reported below
    }
    if (typeof s !== 'string')
      throw new JsonSyntaxError('invalid string escape', start);
    if (hasLoneSurrogate(s))
      issues.push({
        pointer,
        reason: 'string has an unpaired surrogate (not valid Unicode)',
      });
    return s;
  };

  const value = (pointer: string): unknown => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++;
      const obj: Record<string, unknown> = {};
      const seen = new Set<string>();
      ws();
      if (text[i] === '}') {
        i++;
        return obj;
      }
      for (;;) {
        ws();
        if (text[i] !== '"')
          throw new JsonSyntaxError('expected member name', i);
        const key = str(pointer);
        const child = `${pointer}/${escapePointer(key)}`;
        if (seen.has(key))
          issues.push({
            pointer: child,
            reason: `duplicate member name "${key}"`,
          });
        seen.add(key);
        ws();
        if (text[i] !== ':') throw new JsonSyntaxError("expected ':'", i);
        i++;
        const v = value(child);
        // defineProperty so that "__proto__" is an own member, as with JSON.parse
        Object.defineProperty(obj, key, {
          value: v,
          writable: true,
          enumerable: true,
          configurable: true,
        });
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === '}') {
          i++;
          return obj;
        }
        throw new JsonSyntaxError("expected ',' or '}'", i);
      }
    }
    if (c === '[') {
      i++;
      const arr: unknown[] = [];
      ws();
      if (text[i] === ']') {
        i++;
        return arr;
      }
      for (;;) {
        arr.push(value(`${pointer}/${arr.length}`));
        ws();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') {
          i++;
          return arr;
        }
        throw new JsonSyntaxError("expected ',' or ']'", i);
      }
    }
    if (c === '"') return str(pointer);
    if (text.startsWith('true', i)) {
      i += 4;
      return true;
    }
    if (text.startsWith('false', i)) {
      i += 5;
      return false;
    }
    if (text.startsWith('null', i)) {
      i += 4;
      return null;
    }
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(text);
    if (m) {
      i += m[0].length;
      const n = Number(m[0]);
      if (!Number.isFinite(n))
        issues.push({
          pointer,
          reason: `number ${m[0]} is outside the IEEE 754 double range`,
        });
      else if (Number.isInteger(n) && !Number.isSafeInteger(n))
        issues.push({
          pointer,
          reason: `integer ${m[0]} is outside ±(2^53-1), so it isn't exact as a double`,
        });
      return n;
    }
    throw new JsonSyntaxError('unexpected token', i);
  };

  const v = value('');
  ws();
  if (i !== text.length)
    throw new JsonSyntaxError('unexpected data after JSON value', i);
  return { value: v, issues };
}

/**
 * Parse I-JSON text; throws {@link IJsonError} on any I-JSON issue.
 */
export function parseIJson(text: string): unknown {
  const { value, issues } = parseJsonDetailed(text);
  if (issues.length) throw new IJsonError(issues);
  return value;
}

/**
 * Decode bytes as strict UTF-8; returns undefined if they aren't valid UTF-8.
 */
export function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      bytes,
    );
  } catch {
    return undefined;
  }
}

/**
 * I-JSON issues in an in-memory value (for ledgers built programmatically):
 * non-finite numbers, unpaired surrogates, and values JSON can't hold.
 */
export function ijsonIssuesOf(value: unknown, pointer = ''): JsonIssue[] {
  const out: JsonIssue[] = [];
  const walk = (v: unknown, p: string) => {
    if (v === null || typeof v === 'boolean') return;
    if (typeof v === 'number') {
      if (!Number.isFinite(v))
        out.push({ pointer: p, reason: 'number is not finite' });
      else if (Number.isInteger(v) && !Number.isSafeInteger(v))
        out.push({
          pointer: p,
          reason: "integer is outside ±(2^53-1), so it isn't exact as a double",
        });
      return;
    }
    if (typeof v === 'string') {
      if (hasLoneSurrogate(v))
        out.push({
          pointer: p,
          reason: 'string has an unpaired surrogate (not valid Unicode)',
        });
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, k) => walk(x, `${p}/${k}`));
      return;
    }
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        const child = `${p}/${escapePointer(k)}`;
        if (hasLoneSurrogate(k))
          out.push({
            pointer: child,
            reason: 'member name has an unpaired surrogate',
          });
        walk(x, child);
      }
      return;
    }
    out.push({ pointer: p, reason: `${typeof v} is not a JSON value` });
  };
  walk(value, pointer);
  return out;
}
