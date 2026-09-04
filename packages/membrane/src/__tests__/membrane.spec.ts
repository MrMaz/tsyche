import { Membrane } from '../membrane';
import { CollectionMembrane } from '../membranes/collection-membrane';
import { NullableMembrane } from '../membranes/nullable-membrane';
import { ObjectMembrane } from '../membranes/object-membrane';
import { ObjectProjectionMembrane } from '../membranes/object-projection-membrane';
import { ObjectReplaceMembrane } from '../membranes/object-replace-membrane';
import { ProxyMembrane } from '../membranes/proxy-membrane';
import { ScalarMembrane } from '../membranes/scalar-membrane';
import { SequenceMembrane } from '../membranes/sequence-membrane';
import { StreamMembrane } from '../membranes/stream-membrane';

describe('Membrane factory', () => {
  describe('.object()', () => {
    it('should return an ObjectMembrane instance', () => {
      const membrane = Membrane.object(jest.fn(async (base: any) => base));

      expect(membrane).toBeInstanceOf(ObjectMembrane);
    });

    it('should diffuse correctly', async () => {
      const membrane = Membrane.object(
        jest.fn(async (base: any) => ({ ...base, extra: true })),
      );
      const result = await membrane.diffuse({ name: 'test' });

      expect(result).toEqual({ name: 'test', extra: true });
    });
  });

  describe('.objectReplace()', () => {
    it('should return an ObjectReplaceMembrane instance', () => {
      const membrane = Membrane.objectReplace(
        jest.fn(async (base: any) => base),
      );

      expect(membrane).toBeInstanceOf(ObjectReplaceMembrane);
    });

    it('should diffuse correctly', async () => {
      const membrane = Membrane.objectReplace(
        jest.fn(async (base: any) => ({ ...base, extra: true })),
      );
      const result = await membrane.diffuse({ name: 'test' });

      expect(result).toEqual({ name: 'test', extra: true });
    });
  });

  describe('.collection()', () => {
    it('should return a CollectionMembrane instance', () => {
      const membrane = Membrane.collection(
        jest.fn(async (base: any) => base),
        'overwrite',
      );

      expect(membrane).toBeInstanceOf(CollectionMembrane);
    });

    it('should diffuse correctly', async () => {
      const membrane = Membrane.collection(
        jest.fn(async () => [{ id: 3 }]),
        'append',
      );
      const result = await membrane.diffuse([{ id: 1 }, { id: 2 }]);

      expect(result).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    });
  });

  describe('.sequence()', () => {
    it('should return a SequenceMembrane instance', () => {
      const first = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const membrane = Membrane.sequence(first);

      expect(membrane).toBeInstanceOf(SequenceMembrane);
    });

    it('should sequence multiple membranes', async () => {
      const first = Membrane.objectReplace(
        jest.fn(async (base: any) => ({ ...base, first: true })),
      );
      const second = Membrane.objectReplace(
        jest.fn(async (base: any) => ({ ...base, second: true })),
      );

      const seq = Membrane.sequence(first, second);
      const result = await seq.diffuse({ name: 'test' });

      expect(result).toEqual({ name: 'test', first: true, second: true });
    });
  });

  describe('.objectProjection()', () => {
    it('should return an ObjectProjectionMembrane instance', () => {
      const membrane = Membrane.objectProjection(
        jest.fn(async (base: any) => ({ id: base.id })),
      );

      expect(membrane).toBeInstanceOf(ObjectProjectionMembrane);
    });

    it('should diffuse correctly', async () => {
      const membrane = Membrane.objectProjection(
        jest.fn(async (base: any) => ({ id: base.id })),
      );
      const result = await membrane.diffuse({
        id: '1',
        name: 'John',
        password: 'hash',
      });

      expect(result).toEqual({ id: '1' });
    });
  });

  describe('.proxy()', () => {
    it('should return a ProxyMembrane instance', () => {
      const membrane = Membrane.proxy(jest.fn(async (base: any) => base));

      expect(membrane).toBeInstanceOf(ProxyMembrane);
    });

    it('should diffuse correctly', async () => {
      const membrane = Membrane.proxy<
        { name: string },
        { name: string; extra: boolean }
      >(jest.fn(async (base: { name: string }) => ({ ...base, extra: true })));
      const result = await membrane.diffuse({ name: 'test' });

      expect(result.name).toBe('test');
      expect(result.extra).toBe(true);
    });
  });

  describe('.scalar()', () => {
    it('should return a ScalarMembrane instance', () => {
      const membrane = Membrane.scalar(async (base: string) => base);

      expect(membrane).toBeInstanceOf(ScalarMembrane);
    });

    it('should diffuse correctly', async () => {
      const membrane = Membrane.scalar(async (base: string) =>
        base.toUpperCase(),
      );
      const result = await membrane.diffuse('hello');

      expect(result).toBe('HELLO');
    });
  });

  describe('.stream()', () => {
    it('should return a StreamMembrane instance', () => {
      const membrane = Membrane.stream(jest.fn(async (base: any) => base));

      expect(membrane).toBeInstanceOf(StreamMembrane);
    });

    it('should diffuse correctly', async () => {
      const membrane = Membrane.stream(
        jest.fn(async (base: any) => ({ ...base, extra: true })),
      );

      async function* source() {
        yield { id: 1 };
        yield { id: 2 };
      }

      const result = await membrane.diffuse(source());
      const items = [];
      for await (const item of result) {
        items.push(item);
      }

      expect(items).toEqual([
        { id: 1, extra: true },
        { id: 2, extra: true },
      ]);
    });
  });

  describe('.nullable()', () => {
    it('should return a NullableMembrane instance', () => {
      const inner = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );
      const membrane = Membrane.nullable(inner);

      expect(membrane).toBeInstanceOf(NullableMembrane);
    });
  });
});
