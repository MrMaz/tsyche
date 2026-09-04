import {
  PlainLiteralObject,
  IMembrane,
  IPermeator,
  PermeatorOptions,
} from '../membrane.types';

import { MutablePermeator } from './mutable-permeator';

/**
 * True for values `frozenClone` clones: plain objects, `null`-prototype
 * objects, and arrays. Narrowing to `Record<string, unknown>` widens
 * arrays, which TypeScript won't do implicitly — but it is sound at
 * runtime, since reading an arbitrary string key off an array yields
 * `undefined`, which is a member of `unknown`.
 */
function isCloneable(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
}

/**
 * Recursively clones and freezes `value` so a callback can never reach
 * — let alone mutate — the caller's own object graph. Only clones
 * plain objects, arrays, and `null`-prototype objects (`isCloneable`);
 * class instances, `Date`, `Map`, `Set`, functions, etc. pass through
 * by reference (cloning them would not preserve their behavior, and
 * freezing them would not stop internal mutation anyway, since their
 * state usually lives behind accessor methods).
 *
 * `seen` makes this cycle-safe: a value already visited in this walk
 * returns its already-built clone instead of recursing again.
 */
function frozenClone<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (!isCloneable(value)) return value;
  if (seen.has(value)) return seen.get(value) as T;

  const proto = Object.getPrototypeOf(value);
  const target: Record<string, unknown> = Array.isArray(value)
    ? []
    : Object.create(proto);
  seen.set(value, target);

  for (const key of Object.getOwnPropertyNames(value)) {
    target[key] = frozenClone(value[key], seen);
  }

  return Object.freeze(target) as T;
}

/**
 * Runs the full input → callback → output pipeline but always
 * returns the original base unchanged. Use when the pipeline
 * exists for side-effects (validation, enrichment) and the
 * caller needs the original input back.
 *
 * The callback never sees `base` itself — it operates on a deep,
 * frozen clone, so "immutable" is an enforced guarantee rather than a
 * naming convention: nothing the callback does can reach, let alone
 * mutate, the caller's object. The caller is free to keep mutating
 * `base` after `permeate()` returns; it was never touched.
 *
 * Cloning (rather than freezing `base` in place, as earlier versions
 * did) is what makes this safe against cyclic object graphs and
 * shallow-frozen inputs, and it's what lets the caller keep using
 * `base` normally afterward. The scope is the same as `frozenClone`'s:
 * class instances, `Date`, `Map`, `Set`, etc. reachable from `base`
 * pass through by reference, unfrozen — they are not deep-cloned.
 */
export class ImmutablePermeator<
  TInput,
  TOutput,
  TScoped = TInput,
  TPermeateOut = unknown,
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
  TResult = TOutput & TPermeateOut,
> implements IPermeator<
  TInput,
  TOutput,
  TScoped,
  TPermeateOut,
  TAmbient,
  TInput
> {
  private readonly inner: MutablePermeator<
    TInput,
    TOutput,
    TScoped,
    TPermeateOut,
    TAmbient,
    TResult
  >;

  constructor(
    input: IMembrane<TInput, unknown, TAmbient, TScoped>,
    output: IMembrane<TOutput, TPermeateOut, TAmbient, TResult>,
    options?: PermeatorOptions<TAmbient>,
  ) {
    this.inner = new MutablePermeator(input, output, options);
  }

  async permeate(
    base: TInput,
    callback: (
      permeate: TScoped,
      ambient?: TAmbient,
    ) => Promise<TOutput | null | undefined>,
    ambient?: TAmbient,
  ): Promise<TInput> {
    await this.inner.permeate(frozenClone(base), callback, ambient);
    return base;
  }
}
