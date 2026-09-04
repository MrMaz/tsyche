import {
  PlainLiteralObject,
  PermeateCallback,
  IMembrane,
} from '../membrane.types';

/**
 * Replacement membrane: the callback's return value replaces base
 * wholesale — no merge. Because nothing is merged, the result is
 * exactly `TPermeate`, returned by reference, not `TBase & TPermeate`:
 * unlike `ObjectMembrane`, there's no `TBase` half to intersect with.
 *
 * Returning the callback's value as-is (rather than copying it onto a
 * fresh object) is what lets array/tuple bases (e.g. `[rows, count]`)
 * and class instances survive intact — copying either would silently
 * destroy them (see `ObjectMembrane`'s array-base limitation).
 */
export class ObjectReplaceMembrane<
  TBase extends object,
  TPermeate = TBase,
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> implements IMembrane<TBase, TPermeate, TAmbient, TPermeate> {
  constructor(
    private readonly callback: PermeateCallback<TBase, TPermeate, TAmbient>,
  ) {}

  nullish(value: TBase | null | undefined): TBase {
    if (value !== null && value !== undefined) return value;
    return Object.create(null);
  }

  async diffuse(
    base: TBase | null | undefined,
    ambient?: TAmbient,
  ): Promise<TPermeate> {
    return this.callback(this.nullish(base), ambient);
  }
}
