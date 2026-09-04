import { ObjectReplaceMembrane } from '../membranes/object-replace-membrane';
import { SequenceMembrane } from '../membranes/sequence-membrane';

describe('SequenceMembrane', () => {
  it('should delegate to single membrane', async () => {
    const callback = jest.fn(async (base: any) => ({
      ...base,
      step: 1,
    }));
    const membrane = new ObjectReplaceMembrane(callback);

    const seq = new SequenceMembrane(membrane, []);
    const result = await seq.diffuse({ name: 'test' });

    expect(result).toEqual({ name: 'test', step: 1 });
  });

  it('should run membranes left-to-right, piping output', async () => {
    const first = new ObjectReplaceMembrane(
      jest.fn(async (base: any) => ({ ...base, first: true })),
    );
    const second = new ObjectReplaceMembrane(
      jest.fn(async (base: any) => ({ ...base, second: true })),
    );

    const seq = new SequenceMembrane(first, [second]);
    const result = await seq.diffuse({ name: 'test' });

    expect(result).toEqual({ name: 'test', first: true, second: true });
  });

  describe('nullish resolution', () => {
    it('should delegate nullish to first membrane', () => {
      const first = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => base),
      );

      const seq = new SequenceMembrane(first, []);
      const result = seq.nullish(null);

      expect(result).toEqual(Object.create(null));
    });

    it('should resolve null base through first membrane in diffuse', async () => {
      const first = new ObjectReplaceMembrane(
        jest.fn(async (base: any) => ({ ...base, step: 1 })),
      );

      const seq = new SequenceMembrane(first, []);
      const result = await seq.diffuse(null);

      expect(result).toEqual({ step: 1 });
    });
  });

  it('should thread ambient through all membranes', async () => {
    const cb1 = jest.fn(async (base: any) => base);
    const cb2 = jest.fn(async (base: any) => base);

    const seq = new SequenceMembrane(new ObjectReplaceMembrane(cb1), [
      new ObjectReplaceMembrane(cb2),
    ]);

    const ambient = { tenant: 'acme' };
    await seq.diffuse({ name: 'test' }, ambient);

    expect(cb1).toHaveBeenCalledWith({ name: 'test' }, ambient);
    expect(cb2).toHaveBeenCalledWith({ name: 'test' }, ambient);
  });
});
