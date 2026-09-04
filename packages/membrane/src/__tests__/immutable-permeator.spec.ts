import { CollectionMembrane } from '../membranes/collection-membrane';
import { ObjectProjectionMembrane } from '../membranes/object-projection-membrane';
import { ObjectReplaceMembrane } from '../membranes/object-replace-membrane';
import { ScalarMembrane } from '../membranes/scalar-membrane';
import { ImmutablePermeator } from '../permeators/immutable-permeator';

describe('ImmutablePermeator', () => {
  it('should return original base for object permeator', async () => {
    const before = new ObjectReplaceMembrane(
      jest.fn(async (base: any) => ({ ...base, added: true })),
    );
    const after = new ObjectReplaceMembrane(jest.fn(async (base: any) => base));

    const composed = new ImmutablePermeator(before, after);
    const original = { name: 'Alice' };

    const result = await composed.permeate(original, async (scoped: any) => {
      expect(scoped).toEqual({ name: 'Alice', added: true });
      return scoped;
    });

    expect(result).toBe(original);
  });

  it('should return original base for collection permeator', async () => {
    const before = new CollectionMembrane(
      jest.fn(async () => [{ id: 99 }]),
      'overwrite',
    );
    const after = new CollectionMembrane(
      jest.fn(async (base: any) => base),
      'overwrite',
    );

    const composed = new ImmutablePermeator(before, after);
    const original = [{ id: 1 }, { id: 2 }];

    const result = await composed.permeate(original, async (scoped: any) => {
      expect(scoped).toEqual([{ id: 99 }, { id: 2 }]);
      return scoped;
    });

    expect(result).toBe(original);
  });

  it('should return original for string scalar', async () => {
    const before = new ScalarMembrane(async (base: string) =>
      base.toUpperCase(),
    );
    const after = new ScalarMembrane(async (base: string) => base);

    const composed = new ImmutablePermeator(before, after);

    const result = await composed.permeate('hello', async (scoped: any) => {
      expect(scoped).toBe('HELLO');
      return scoped;
    });

    expect(result).toBe('hello');
  });

  it('should return original for number scalar', async () => {
    const before = new ScalarMembrane(async (base: number) => base * 2);
    const after = new ScalarMembrane(async (base: number) => base);

    const composed = new ImmutablePermeator(before, after);

    const result = await composed.permeate(42, async (scoped: any) => {
      expect(scoped).toBe(84);
      return scoped;
    });

    expect(result).toBe(42);
  });

  describe('domain aggregate protection', () => {
    it('should hide sensitive fields from callback via projection', async () => {
      const before = new ObjectProjectionMembrane(
        jest.fn(async (base: any) => ({
          id: base.id,
          name: base.name,
          email: base.email,
        })),
      );
      const after = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );

      const composed = new ImmutablePermeator(before, after);
      const aggregate = {
        id: '1',
        name: 'Alice',
        email: 'alice@test.com',
        passwordHash: '$2b$10$abc',
        ssn: '123-45-6789',
        internalFlags: { suspended: false },
      };

      const result = await composed.permeate(aggregate, async (scoped: any) => {
        expect(scoped).toEqual({
          id: '1',
          name: 'Alice',
          email: 'alice@test.com',
        });
        expect(scoped).not.toHaveProperty('passwordHash');
        expect(scoped).not.toHaveProperty('ssn');
        expect(scoped).not.toHaveProperty('internalFlags');
        return scoped;
      });

      expect(result).toBe(aggregate);
    });
  });

  describe('error handling', () => {
    it('should delegate onError to inner permeator', async () => {
      const before = new ObjectReplaceMembrane(
        jest.fn(async () => {
          throw new Error('before failed');
        }),
      );
      const after = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );

      const onError = jest.fn((error: unknown): never => {
        throw error;
      });

      const composed = new ImmutablePermeator(before, after, { onError });

      await expect(
        composed.permeate({ name: 'input' }, async (scoped) => scoped),
      ).rejects.toThrow('before failed');

      expect(onError).toHaveBeenCalled();
    });
  });

  describe('mutation protection (frozenClone)', () => {
    it('should give the callback a clone, isolated from base at every depth', async () => {
      const input = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const output = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const permeator = new ImmutablePermeator(input, output);
      const aggregate = { id: '1', total: 100, nested: { flag: false } };

      await permeator.permeate(aggregate, async (scoped: any) => {
        expect(scoped).not.toBe(aggregate);
        expect(scoped.nested).not.toBe(aggregate.nested);
        return scoped;
      });
    });

    it('should never freeze base, and leave the caller free to mutate it afterward', async () => {
      const input = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const output = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const permeator = new ImmutablePermeator(input, output);
      const aggregate: any = { id: '1', total: 100, tags: ['a'] };

      await permeator.permeate(aggregate, async (scoped: any) => scoped);

      expect(Object.isFrozen(aggregate)).toBe(false);
      expect(Object.isFrozen(aggregate.tags)).toBe(false);

      aggregate.total = 200;
      aggregate.tags.push('b');

      expect(aggregate.total).toBe(200);
      expect(aggregate.tags).toEqual(['a', 'b']);
    });

    it('should freeze the clone the callback receives, so top-level writes throw', async () => {
      const input = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const output = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const permeator = new ImmutablePermeator(input, output);
      const aggregate = { id: '1', total: 100 };

      await permeator.permeate(aggregate, async (scoped: any) => {
        expect(() => {
          scoped.total = 999;
        }).toThrow(TypeError);
        return scoped;
      });

      expect(aggregate.total).toBe(100);
    });

    it('should handle a cyclic base without recursing forever', async () => {
      const input = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const output = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const permeator = new ImmutablePermeator(input, output);
      const aggregate: any = { name: 'parent' };
      aggregate.self = aggregate;

      await permeator.permeate(aggregate, async (scoped: any) => {
        expect(scoped.self).toBe(scoped);
        expect(scoped).not.toBe(aggregate);
        return scoped;
      });

      expect(aggregate.self).toBe(aggregate);
    });

    it('should clone and freeze a shallow-frozen input all the way down', async () => {
      const input = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const output = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const permeator = new ImmutablePermeator(input, output);
      const aggregate = { id: '1', child: { flag: false } };
      Object.freeze(aggregate);

      await permeator.permeate(aggregate, async (scoped: any) => {
        expect(Object.isFrozen(scoped.child)).toBe(true);
        expect(() => {
          scoped.child.flag = true;
        }).toThrow(TypeError);
        return scoped;
      });
    });

    it('should clone and freeze a null-prototype input, preserving its prototype', async () => {
      const input = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const output = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const permeator = new ImmutablePermeator(input, output);
      const aggregate = Object.assign(Object.create(null), { flag: false });

      await permeator.permeate(aggregate, async (scoped: any) => {
        expect(Object.getPrototypeOf(scoped)).toBeNull();
        expect(Object.isFrozen(scoped)).toBe(true);
        expect(() => {
          scoped.flag = true;
        }).toThrow(TypeError);
        return scoped;
      });

      expect(Object.isFrozen(aggregate)).toBe(false);
    });

    it('should pass a class instance / Date / Map reachable from base through unfrozen and uncloned', async () => {
      class Money {
        constructor(public cents: number) {}
      }
      const input = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const output = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const permeator = new ImmutablePermeator(input, output);
      const price = new Money(500);
      const createdAt = new Date('2024-01-01');
      const aggregate = { id: '1', price, createdAt };

      await permeator.permeate(aggregate, async (scoped: any) => {
        expect(scoped.price).toBe(price);
        expect(scoped.createdAt).toBe(createdAt);
        expect(Object.isFrozen(price)).toBe(false);
        scoped.price.cents = 999;
        return scoped;
      });

      expect(price.cents).toBe(999);
    });
  });
});
