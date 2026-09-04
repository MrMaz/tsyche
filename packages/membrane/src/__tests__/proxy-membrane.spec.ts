import { ProxyMembrane } from '../membranes/proxy-membrane';

describe('ProxyMembrane', () => {
  it('should overlay permeate properties via Proxy', async () => {
    const callback = jest.fn(async (base: { name: string }) => ({
      ...base,
      extra: true,
    }));

    const membrane = new ProxyMembrane<
      { name: string },
      { name: string; extra: boolean }
    >(callback);
    const result = await membrane.diffuse({ name: 'test' });

    expect(result.name).toBe('test');
    expect(result.extra).toBe(true);
  });

  it('should let permeate win over base for shared keys', async () => {
    const callback = jest.fn(async (base: { name: string }) => ({
      ...base,
      name: 'from-permeate',
      added: true,
    }));

    const membrane = new ProxyMembrane<
      { name: string },
      { name: string; added: boolean }
    >(callback);
    const result = await membrane.diffuse({ name: 'original' });

    expect(result.name).toBe('from-permeate');
    expect(result.added).toBe(true);
  });

  it('should fall back to base for properties not in permeate', async () => {
    const callback = jest.fn(async () => ({ extra: true }));

    const membrane = new ProxyMembrane<
      { name: string; age: number },
      { extra: boolean }
    >(callback);
    const result = await membrane.diffuse({ name: 'test', age: 30 });

    expect(result.name).toBe('test');
    expect(result.age).toBe(30);
    expect(result.extra).toBe(true);
  });

  it('should support has trap for both permeate and base keys', async () => {
    const callback = jest.fn(async () => ({ extra: true }));

    const membrane = new ProxyMembrane(callback);
    const result = await membrane.diffuse({ name: 'test' });

    expect('extra' in result).toBe(true);
    expect('name' in result).toBe(true);
    expect('missing' in result).toBe(false);
  });

  describe('nullish resolution', () => {
    it('should resolve null base to empty object', async () => {
      const callback = jest.fn(async () => ({ extra: true }));

      const membrane = new ProxyMembrane<object, { extra: boolean }>(callback);
      const result = await membrane.diffuse(null);

      expect(result.extra).toBe(true);
    });

    it('should resolve undefined base to empty object', async () => {
      const callback = jest.fn(async () => ({ extra: true }));

      const membrane = new ProxyMembrane<object, { extra: boolean }>(callback);
      const result = await membrane.diffuse(undefined);

      expect(result.extra).toBe(true);
    });

    it('should pass non-null base through unchanged', () => {
      const membrane = new ProxyMembrane(jest.fn(async (base: any) => base));

      expect(membrane.nullish({ name: 'test' })).toEqual({ name: 'test' });
    });
  });

  describe('ambient threading', () => {
    it('should pass ambient to callback', async () => {
      const callback = jest.fn(async (base: any) => base);

      const membrane = new ProxyMembrane(callback);
      const ambient = { tenant: 'acme' };
      await membrane.diffuse({ name: 'test' }, ambient);

      expect(callback).toHaveBeenCalledWith({ name: 'test' }, ambient);
    });
  });

  describe('enumeration and serialization', () => {
    it('should include base keys in Object.keys', async () => {
      const callback = jest.fn(async () => ({ extra: true }));

      const membrane = new ProxyMembrane(callback);
      const result = await membrane.diffuse({ name: 'test', age: 30 });

      expect(Object.keys(result).sort()).toEqual(['age', 'extra', 'name']);
    });

    it('should include base keys when spread', async () => {
      const callback = jest.fn(async () => ({ extra: true }));

      const membrane = new ProxyMembrane(callback);
      const result = await membrane.diffuse({ name: 'test', age: 30 });

      expect({ ...result }).toEqual({ name: 'test', age: 30, extra: true });
    });

    it('should include base keys in JSON.stringify', async () => {
      const callback = jest.fn(async () => ({ extra: true }));

      const membrane = new ProxyMembrane(callback);
      const result = await membrane.diffuse({ name: 'test', age: 30 });

      expect(JSON.parse(JSON.stringify(result))).toEqual({
        name: 'test',
        age: 30,
        extra: true,
      });
    });

    it('should let permeate keys shadow base keys in enumeration too', async () => {
      const callback = jest.fn(async () => ({ name: 'from-permeate' }));

      const membrane = new ProxyMembrane(callback);
      const result = await membrane.diffuse({ name: 'original', age: 30 });

      expect(Object.keys(result).sort()).toEqual(['age', 'name']);
      expect({ ...result }).toEqual({ name: 'from-permeate', age: 30 });
    });
  });
});
