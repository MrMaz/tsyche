import {
  PlainLiteralObject,
  PermeateCallback,
  IMembrane,
} from '../membrane.types';

/**
 * Optional membrane: a nullish base reaches the callback as `null`, and
 * the callback's return value is the result — `null` or a value, by
 * reference, with no merge.
 *
 * Use it where "nothing" is a meaningful answer the callback must see,
 * such as the output of a `findOne()` that found no row. Unlike
 * `NullableMembrane`, nothing is resolved to an empty value first, so
 * there is no "did the callback augment it" heuristic: a callback that
 * returns `null` gets `null`, and one that returns a value gets that
 * value.
 *
 * Use `Membrane.optional(callback)` to create.
 */
export class OptionalMembrane<
  TBase,
  TPermeate = TBase | null,
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> implements IMembrane<TBase | null, TPermeate, TAmbient, TPermeate> {
  constructor(
    private readonly callback: PermeateCallback<
      TBase | null,
      TPermeate,
      TAmbient
    >,
  ) {}

  nullish(value: TBase | null | undefined): TBase | null {
    return value ?? null;
  }

  async diffuse(
    base: TBase | null | undefined,
    ambient?: TAmbient,
  ): Promise<TPermeate> {
    return this.callback(this.nullish(base), ambient);
  }
}
