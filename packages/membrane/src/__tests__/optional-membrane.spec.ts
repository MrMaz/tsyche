import { Membrane } from '../membrane';
import { OptionalMembrane } from '../membranes/optional-membrane';
import { MutablePermeator } from '../permeators/mutable-permeator';

interface User {
  id: string;
  label?: string;
}

describe('OptionalMembrane', () => {
  it('should hand the callback null when base is null', async () => {
    const callback = jest.fn(async (base: User | null) => base);
    const optional = new OptionalMembrane(callback);

    await optional.diffuse(null);

    expect(callback).toHaveBeenCalledWith(null, undefined);
  });

  it('should hand the callback null when base is undefined', async () => {
    const callback = jest.fn(async (base: User | null) => base);
    const optional = new OptionalMembrane(callback);

    await optional.diffuse(undefined);

    expect(callback).toHaveBeenCalledWith(null, undefined);
  });

  it('should keep null when a callback that maps values returns null for null', async () => {
    const optional = new OptionalMembrane(async (base: User | null) =>
      base === null ? null : { ...base, label: `User ${base.id}` },
    );

    expect(await optional.diffuse(null)).toBeNull();
  });

  it('should return the value a callback produces from null', async () => {
    const optional = new OptionalMembrane(
      async (base: User | null): Promise<User | null> => base ?? { id: 'new' },
    );

    expect(await optional.diffuse(null)).toEqual({ id: 'new' });
  });

  it('should return the callback value by reference for a non-null base', async () => {
    const replacement = { id: '2' };
    const optional = new OptionalMembrane(
      async (base: User | null): Promise<User | null> =>
        base === null ? null : replacement,
    );

    expect(await optional.diffuse({ id: '1' })).toBe(replacement);
  });

  it('should pass ambient to the callback', async () => {
    const callback = jest.fn(async (base: User | null) => base);
    const optional = new OptionalMembrane(callback);

    await optional.diffuse({ id: '1' }, { requestId: 'r' });

    expect(callback).toHaveBeenCalledWith({ id: '1' }, { requestId: 'r' });
  });

  it('should resolve nullish to null', () => {
    const optional = new OptionalMembrane(async (base: User | null) => base);

    expect(optional.nullish(undefined)).toBeNull();
    expect(optional.nullish({ id: '1' })).toEqual({ id: '1' });
  });

  it('should pass null through a sequence of optional membranes', async () => {
    const seen: (User | null)[] = [];
    const record = async (base: User | null) => {
      seen.push(base);
      return base;
    };
    const sequence = Membrane.sequence(
      Membrane.optional(record),
      Membrane.optional(record),
    );

    expect(await sequence.diffuse(null)).toBeNull();
    expect(seen).toEqual([null, null]);
  });

  it('should keep a domain callback null result null as Permeator output', async () => {
    const input = Membrane.objectReplace(async (base: { id: string }) => base);
    const output = Membrane.optional(async (base: User | null) =>
      base === null ? null : { ...base, label: 'found' },
    );
    const permeator = new MutablePermeator(input, output);

    expect(await permeator.permeate({ id: '1' }, async () => null)).toBeNull();
  });
});
