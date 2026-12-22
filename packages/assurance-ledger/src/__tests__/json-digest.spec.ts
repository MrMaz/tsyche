import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  decisionDigest,
  digest,
  emptyHead,
  head,
  heads,
  jcs,
  nextHead,
  recordDigest,
} from '../digest';
import {
  IJsonError,
  JsonSyntaxError,
  decodeUtf8,
  ijsonIssuesOf,
  parseIJson,
  parseJsonDetailed,
} from '../json';
import type { DecisionRecord } from '../types';

import { FIXTURES, exampleHeads, exampleLedger } from './helpers';

describe('digests and heads (core §4)', () => {
  it('reproduces the example decision digests', () => {
    for (const r of exampleLedger().records) {
      if (r.type === 'decision')
        expect(r.acceptedBy[0].digest).toBe(decisionDigest(r));
    }
  });

  it('reproduces the example heads', () => {
    const { empty, last } = exampleHeads();
    const l = exampleLedger();
    expect(emptyHead('0.1', 'membrane')).toBe(empty);
    expect(heads(l)[0]).toBe(empty);
    expect(head(l)).toBe(last);
    expect(heads(l)).toHaveLength(l.records.length + 1);
  });

  it('chains each head over the previous head string and the whole record', () => {
    const l = exampleLedger();
    const h = heads(l);
    expect(h[1]).toBe(digest([h[0], l.records[0]]));
    expect(nextHead(h[1], l.records[1])).toBe(h[2]);
  });

  it('changes every later head when a record, the namespace or the version changes', () => {
    const l = exampleLedger();
    const h = heads(l);
    const edited = structuredClone(l);
    (edited.records[2] as DecisionRecord).acceptedBy[0].principal = 'someone';
    const he = heads(edited);
    expect(he.slice(0, 3)).toEqual(h.slice(0, 3));
    he.slice(3).forEach((x, i) => expect(x).not.toBe(h[i + 3]));
    expect(head({ ...l, namespace: 'other' })).not.toBe(head(l));
    expect(head({ ...l, assuranceLedger: '0.2' })).not.toBe(head(l));
  });

  it('digests a decision without acceptedBy and is key-order independent (JCS)', () => {
    const d = exampleLedger().records[0] as DecisionRecord;
    expect(recordDigest({ ...d, acceptedBy: [] })).toBe(recordDigest(d));
    expect(jcs({ b: 1, a: [true, null, 'x'] })).toBe(
      '{"a":[true,null,"x"],"b":1}',
    );
    expect(digest({ b: 1, a: 2 })).toBe(digest({ a: 2, b: 1 }));
    expect(digest('x')).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(() => jcs(undefined)).toThrow();
  });
});

describe('I-JSON parsing', () => {
  it('parses the example as JSON.parse does, with no issues', () => {
    const text = readFileSync(join(FIXTURES, 'example.ledger.json'), 'utf8');
    const { value, issues } = parseJsonDetailed(text);
    expect(issues).toEqual([]);
    expect(value).toEqual(JSON.parse(text));
  });

  it('reports duplicate member names, at any depth', () => {
    const { value, issues } = parseJsonDetailed(
      '{"a":1,"b":{"c":[{"d":1,"d":2}]},"a":3}',
    );
    expect(issues).toEqual([
      { pointer: '/b/c/0/d', reason: 'duplicate member name "d"' },
      { pointer: '/a', reason: 'duplicate member name "a"' },
    ]);
    expect(value).toEqual({ a: 3, b: { c: [{ d: 2 }] } });
    expect(() => parseIJson('{"x":1,"x":1}')).toThrow(IJsonError);
  });

  it('reports unpaired surrogates and numbers out of double range', () => {
    expect(parseJsonDetailed('["\\ud800"]').issues).toEqual([
      { pointer: '/0', reason: expect.stringMatching(/unpaired surrogate/) },
    ]);
    expect(parseJsonDetailed('{"\\udc00":1}').issues).toHaveLength(1);
    expect(parseJsonDetailed('["\\ud83d\\ude00"]').issues).toEqual([]);
    expect(parseJsonDetailed('{"n":1e400}').issues).toEqual([
      { pointer: '/n', reason: expect.stringMatching(/IEEE 754/) },
    ]);
    expect(parseJsonDetailed('{"n":9007199254740993}').issues).toEqual([
      {
        pointer: '/n',
        reason: expect.stringMatching(/integer 9007199254740993 is outside/),
      },
    ]);
    expect(parseJsonDetailed('[-9007199254740992]').issues).toHaveLength(1);
    expect(
      parseJsonDetailed('[9007199254740991, -9007199254740991, 1.5]').issues,
    ).toEqual([]);
  });

  it('escapes JSON Pointer tokens and keeps __proto__ as an own member', () => {
    expect(parseJsonDetailed('{"a/b~":{"x":1,"x":2}}').issues[0].pointer).toBe(
      '/a~1b~0/x',
    );
    const v = parseIJson('{"__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    expect(Object.prototype.hasOwnProperty.call(v, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('parses every kind of value and ignores a BOM', () => {
    expect(
      parseIJson('﻿ {"a":[1,-2.5e3,true,false,null,"s\\n"],"e":{},"f":[]} '),
    ).toEqual({ a: [1, -2500, true, false, null, 's\n'], e: {}, f: [] });
  });

  it.each([
    '',
    '{',
    '{"a"}',
    '{"a":1,}',
    '[1 2]',
    '"abc',
    '"a\u0001"',
    'tru',
    '01',
    '{} x',
    '"\\x"',
    '{a:1}',
    '[1,',
  ])('rejects malformed JSON %p', (text) => {
    expect(() => parseJsonDetailed(text)).toThrow(JsonSyntaxError);
  });

  it('decodes only valid UTF-8', () => {
    expect(decodeUtf8(Buffer.from('héllo'))).toBe('héllo');
    expect(decodeUtf8(Uint8Array.from([0xff, 0xfe, 0x41]))).toBeUndefined();
  });

  it('finds I-JSON issues in values built in memory', () => {
    expect(
      ijsonIssuesOf({
        a: [NaN, 2 ** 60],
        b: '\udfff',
        c: () => 1,
        ['\ud800']: 1,
      }),
    ).toEqual([
      { pointer: '/a/0', reason: 'number is not finite' },
      { pointer: '/a/1', reason: expect.stringMatching(/integer is outside/) },
      { pointer: '/b', reason: expect.stringMatching(/unpaired/) },
      { pointer: '/c', reason: 'function is not a JSON value' },
      { pointer: '/\ud800', reason: expect.stringMatching(/member name/) },
    ]);
  });
});
