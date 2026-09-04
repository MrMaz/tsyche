import { ObjectMembrane } from '../membranes/object-membrane';

describe('ObjectMembrane', () => {
  describe('merge behavior', () => {
    it('should preserve base data over permeate modifications', async () => {
      const callback = jest.fn(async (base: any) => ({
        ...base,
        name: 'hook-tried-to-change',
      }));

      const membrane = new ObjectMembrane(callback);
      const result = await membrane.diffuse({ name: 'original', age: 30 });

      expect(result).toEqual({ name: 'original', age: 30 });
    });

    it('should allow callback to add new fields', async () => {
      const callback = jest.fn(async (base: any) => ({
        ...base,
        addedByHook: true,
      }));

      const membrane = new ObjectMembrane(callback);
      const result = await membrane.diffuse({ name: 'original' });

      expect(result).toEqual({ name: 'original', addedByHook: true });
    });
  });

  describe('nullish resolution', () => {
    it('should resolve null base to empty object', async () => {
      const callback = jest.fn(async (base: any) => ({
        ...base,
        filled: true,
      }));

      const membrane = new ObjectMembrane(callback);
      const result = await membrane.diffuse(null);

      expect(result).toEqual({ filled: true });
    });

    it('should resolve undefined base to empty object', async () => {
      const callback = jest.fn(async (base: any) => ({
        ...base,
        filled: true,
      }));

      const membrane = new ObjectMembrane(callback);
      const result = await membrane.diffuse(undefined);

      expect(result).toEqual({ filled: true });
    });

    it('should pass non-null base through unchanged', () => {
      const membrane = new ObjectMembrane(jest.fn(async (base: any) => base));

      expect(membrane.nullish({ name: 'Alice' })).toEqual({ name: 'Alice' });
    });
  });

  describe('ambient threading', () => {
    it('should pass ambient to callback when provided', async () => {
      const callback = jest.fn(async (base: any) => base);

      const membrane = new ObjectMembrane(callback);
      const ambient = { tenant: 'acme' };
      await membrane.diffuse({ name: 'test' }, ambient);

      expect(callback).toHaveBeenCalledWith({ name: 'test' }, ambient);
    });

    it('should pass undefined ambient when not provided', async () => {
      const callback = jest.fn(async (base: any) => base);

      const membrane = new ObjectMembrane(callback);
      await membrane.diffuse({ name: 'test' });

      expect(callback).toHaveBeenCalledWith({ name: 'test' }, undefined);
    });
  });

  describe('class instances', () => {
    class Account {
      #secret = 'hidden';

      constructor(
        public readonly balance: number,
        public readonly doubled: number = balance * 2,
      ) {}

      reveal() {
        return this.#secret;
      }
    }

    it('carries the base prototype: instanceof and public accessors work, #private throws', async () => {
      const account = new Account(100);
      const callback = jest.fn(async (base: Account) => ({
        balance: base.balance,
      }));

      const membrane = new ObjectMembrane(callback);
      const result = await membrane.diffuse(account);

      // Known limitation (see class JSDoc): the merge onto a fresh
      // object carrying the base's prototype means `instanceof` and
      // public accessors work, but `Object.assign` cannot copy
      // `#private` fields, so any method touching one throws.
      expect(result).toBeInstanceOf(Account);
      expect(Object.getPrototypeOf(result)).toBe(Account.prototype);
      expect(result.balance).toBe(100);
      expect(result.doubled).toBe(200);
      expect(() => result.reveal()).toThrow(TypeError);
    });
  });

  describe('array base (known limitation)', () => {
    it('silently loses array-ness because Object.assign cannot copy non-enumerable length', async () => {
      const callback = jest.fn(async () => ({ extra: true }));
      const membrane = new ObjectMembrane<string[], { extra: boolean }>(
        callback,
      );

      const result = await membrane.diffuse(['a', 'b']);

      // `length` is a non-enumerable own property of an array, so
      // Object.assign never copies it onto the fresh object — the
      // result inherits `length: 0` from Array.prototype instead. Use
      // Membrane.objectReplace for array/tuple bases instead.
      expect(Array.isArray(result)).toBe(false);
      expect(result instanceof Array).toBe(true);
      expect(result.length).toBe(0);
      expect(result.extra).toBe(true);
      const [first, second] = result;
      expect(first).toBeUndefined();
      expect(second).toBeUndefined();
    });
  });
});
