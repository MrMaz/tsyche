import {
  PlainLiteralObject,
  PermeateCallback,
  IMembrane,
} from '../membrane.types';

/**
 * Wraps permeate in a Proxy that falls back to base for
 * missing properties. Permeate shadows base on conflict.
 *
 * Traps `get`/`has` *and* `ownKeys`/`getOwnPropertyDescriptor`, so the
 * fallback is visible to enumeration and serialization too — spreading
 * the result (`{...result}`), `JSON.stringify(result)`, `Object.keys`,
 * and `Object.entries` all see base's properties, not just direct
 * property access. Writes land on the permeate object (`target`), so
 * `result.x = y` shadows base going forward without mutating it.
 */
export class ProxyMembrane<
  TBase extends object,
  TPermeate extends object,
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

    // The Proxy's underlying target is `permeate` (TPermeate), but every
    // trap below makes it behave as TBase & TPermeate at runtime — the
    // fallback to `resolved` is real, just not something the Proxy<T>
    // lib type can express.
    return new Proxy(permeate, {
      get(target, prop, receiver) {
        if (Reflect.has(target, prop)) {
          return Reflect.get(target, prop, receiver);
        }
        return Reflect.get(resolved, prop, receiver);
      },
      has(target, prop) {
        return Reflect.has(target, prop) || Reflect.has(resolved, prop);
      },
      ownKeys(target) {
        return [
          ...new Set([
            ...Reflect.ownKeys(target),
            ...Reflect.ownKeys(resolved),
          ]),
        ];
      },
      getOwnPropertyDescriptor(target, prop) {
        if (Reflect.has(target, prop)) {
          return Reflect.getOwnPropertyDescriptor(target, prop);
        }
        const descriptor = Reflect.getOwnPropertyDescriptor(resolved, prop);
        // A property not present on `target` must be reported as
        // configurable, or the Proxy invariants throw on access.
        return descriptor && { ...descriptor, configurable: true };
      },
    }) as TBase & TPermeate;
  }
}
