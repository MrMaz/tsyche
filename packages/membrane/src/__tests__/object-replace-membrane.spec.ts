import { ObjectReplaceMembrane } from '../membranes/object-replace-membrane';

describe('ObjectReplaceMembrane', () => {
  describe('replace behavior', () => {
    it('should replace base with callback return', async () => {
      const callback = jest.fn(async (base: any) => ({
        ...base,
        name: 'overwritten',
      }));

      const membrane = new ObjectReplaceMembrane(callback);
      const result = await membrane.diffuse({ name: 'original', age: 30 });

      expect(result).toEqual({ name: 'overwritten', age: 30 });
    });

    it('should allow callback to remove fields', async () => {
      const callback = jest.fn(async () => ({ name: 'only-name' }));

      const membrane = new ObjectReplaceMembrane(callback);
      const result = await membrane.diffuse({ name: 'original', age: 30 });

      expect(result).toEqual({ name: 'only-name' });
    });
  });

  describe('by-reference pass-through (the release-blocking case)', () => {
    it('should return array/tuple bases as real arrays, not a copy', async () => {
      const rows = [{ id: 1 }, { id: 2 }];
      const tuple: [typeof rows, number] = [rows, 2];
      const callback = jest.fn(async (base: [typeof rows, number]) => base);

      const membrane = new ObjectReplaceMembrane<
        [typeof rows, number],
        [typeof rows, number]
      >(callback);
      const result = await membrane.diffuse(tuple);

      expect(Array.isArray(result)).toBe(true);
      const [resultRows, count] = result;
      expect(resultRows).toBe(rows);
      expect(count).toBe(2);
      expect(result).toBe(tuple);
    });

    it('should return a class instance by reference, not a stripped copy', async () => {
      class Entity {
        constructor(public readonly id: string) {}
      }
      const entity = new Entity('1');
      const callback = jest.fn(async () => entity);

      const membrane = new ObjectReplaceMembrane(callback);
      const result = await membrane.diffuse({ id: 'ignored' });

      expect(result).toBe(entity);
      expect(result).toBeInstanceOf(Entity);
    });
  });

  describe('nullish resolution', () => {
    it('should resolve null base to empty object', async () => {
      const callback = jest.fn(async (base: any) => ({
        ...base,
        filled: true,
      }));

      const membrane = new ObjectReplaceMembrane(callback);
      const result = await membrane.diffuse(null);

      expect(result).toEqual({ filled: true });
    });

    it('should resolve undefined base to empty object', async () => {
      const callback = jest.fn(async (base: any) => ({
        ...base,
        filled: true,
      }));

      const membrane = new ObjectReplaceMembrane(callback);
      const result = await membrane.diffuse(undefined);

      expect(result).toEqual({ filled: true });
    });

    it('should pass non-null base through unchanged', () => {
      const membrane = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );

      expect(membrane.nullish({ name: 'Alice' })).toEqual({ name: 'Alice' });
    });
  });

  describe('ambient threading', () => {
    it('should pass ambient to callback when provided', async () => {
      const callback = jest.fn(async (base: any) => base);

      const membrane = new ObjectReplaceMembrane(callback);
      const ambient = { tenant: 'acme' };
      await membrane.diffuse({ name: 'test' }, ambient);

      expect(callback).toHaveBeenCalledWith({ name: 'test' }, ambient);
    });

    it('should pass undefined ambient when not provided', async () => {
      const callback = jest.fn(async (base: any) => base);

      const membrane = new ObjectReplaceMembrane(callback);
      await membrane.diffuse({ name: 'test' });

      expect(callback).toHaveBeenCalledWith({ name: 'test' }, undefined);
    });
  });
});
