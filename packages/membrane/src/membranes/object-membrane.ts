import {
  PlainLiteralObject,
  PermeateCallback,
  IMembrane,
} from '../membrane.types';

/**
 * Additive membrane: merges base and callback-produced permeate data,
 * base fields winning on conflict.
 *
 * Results carry the base's prototype (`instanceof` and accessors over
 * public fields work), but `Object.assign` cannot copy `#private`
 * fields — a method that touches one throws `TypeError`. Map the
 * result through your constructor if you need a real instance back.
 *
 * With an array-valued base this is a known limitation: `length` is a
 * non-enumerable own property, so `Object.assign` never copies it, and
 * the result silently behaves like an empty array. Use
 * `Membrane.objectReplace` for array/tuple bases instead — its
 * callback's return value replaces base wholesale, by reference, so
 * array-ness survives.
 */
export class ObjectMembrane<
  TBase extends object,
  TPermeate = unknown,
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> implements IMembrane<TBase, TPermeate, TAmbient> {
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
  ): Promise<TBase & TPermeate> {
    const resolved = this.nullish(base);
    const permeate = await this.callback(resolved, ambient);

    return Object.assign(
      Object.create(Object.getPrototypeOf(resolved)),
      permeate,
      resolved,
    );
  }
}
