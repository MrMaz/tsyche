import { Membrane } from '../membrane';
import { PassthroughPermeateCallback } from '../membrane.types';
import { Permeator } from '../permeator';

/**
 * Compile-time-only assertions. `Equal<X, Y>` is the standard
 * distributive-conditional trick for exact type equality (as used by
 * `tsd`/`expect-type`); `assertType<true>()` fails to compile if the
 * check is false. These exist to pin down the inference behaviour the
 * README documents as working — if a future change to
 * `PermeateCallback`, `IMembrane`, or `IPermeator` breaks inference,
 * this file fails to type-check (and so fails to run) rather than
 * silently drifting from the docs the way the pre-0.8 rank-2
 * `PermeateCallback` did.
 */
type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2
    ? true
    : false;

// No body needed: supplying an explicit type argument that fails the
// `extends true` constraint is itself a compile error at the call site.
// `_` stays optional and unpassed at every call — it exists only so `T`
// appears in a real position instead of being a phantom parameter.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function assertType<T extends true>(_?: T): void {}

interface UserRequest {
  userId: string;
}

describe('type-level inference', () => {
  it('threads the enriched shape into the permeator callback', () => {
    // README Quick Start: TBase infers from an annotated callback
    // param, and the permeator callback sees the input membrane's
    // enriched shape (not just the raw base).
    const input = Membrane.objectReplace(async (base: UserRequest) => ({
      ...base,
      timestamp: 0,
    }));
    const output = Membrane.objectReplace(
      async (base: { userId: string; timestamp: number; fromDb: boolean }) => ({
        ...base,
        processed: true,
      }),
    );
    const permeator = Permeator.mutable(input, output);

    type ScopedType = Parameters<Parameters<typeof permeator.permeate>[1]>[0];
    assertType<Equal<ScopedType, { userId: string; timestamp: number }>>();

    expect(permeator).toBeDefined();
  });

  it('widens diffuse() to include null via Membrane.nullable()', () => {
    const nullableOutput = Membrane.nullable(
      Membrane.objectReplace(async (base: UserRequest) => base),
    );

    type NullableDiffuseResult = ReturnType<typeof nullableOutput.diffuse>;
    assertType<Equal<Awaited<NullableDiffuseResult>, UserRequest | null>>();

    expect(nullableOutput).toBeDefined();
  });

  it('infers ScalarMembrane.diffuse() from an annotated callback param', () => {
    const scalar = Membrane.scalar(async (base: string) => base.toUpperCase());

    type ScalarDiffuseParam = Parameters<typeof scalar.diffuse>[0];
    assertType<Equal<ScalarDiffuseParam, string | null | undefined>>();

    expect(scalar).toBeDefined();
  });

  it('falls back to `object` when the callback param is unannotated', () => {
    const m = Membrane.object(async (base) => ({ ...base, role: 'admin' }));

    type DiffuseParam = Parameters<typeof m.diffuse>[0];
    assertType<Equal<DiffuseParam, object | null | undefined>>();

    expect(m).toBeDefined();
  });

  it('widens TItem to `unknown` when the collection callback param is unannotated but used', () => {
    const m = Membrane.collection(async (base) => [...base, 'x']);

    type ItemType = NonNullable<Parameters<typeof m.diffuse>[0]>[number];
    assertType<Equal<ItemType, unknown>>();

    expect(m).toBeDefined();
  });

  it('loses TPermeate when only TBase is supplied as an explicit type argument', () => {
    // TypeScript has no partial type-argument inference: supplying `TBase`
    // explicitly does not let `TPermeate` still infer from the callback's
    // return type — it falls back to its default (`unknown`). Annotating
    // the parameter is the only form that infers both.
    const m = Membrane.object<{ name: string }>(async (base) => ({
      ...base,
      role: 'admin',
    }));

    type Result = Awaited<ReturnType<typeof m.diffuse>>;
    assertType<Equal<Result, { name: string }>>();

    expect(m).toBeDefined();
  });

  it('lets a consumer-owned polymorphic hook satisfy PermeateCallback at any membrane kind', () => {
    // PermeateCallback itself can't be this polymorphic (TBase has to be a
    // real parameter position for the factories to infer it), but a rank-2
    // callback you own is still assignable to the concrete alias at every
    // membrane kind, given explicit type arguments at each construction site.
    const hook: PassthroughPermeateCallback = async (base) => base;

    const objectMembrane = Membrane.object<{ id: string }, { id: string }>(
      hook,
    );
    const collectionMembrane = Membrane.collection<{ id: string }>(hook);
    const scalarMembrane = Membrane.scalar<string>(hook);
    const replaceMembrane = Membrane.objectReplace<
      [string[], number],
      [string[], number]
    >(hook);

    expect(objectMembrane).toBeDefined();
    expect(collectionMembrane).toBeDefined();
    expect(scalarMembrane).toBeDefined();
    expect(replaceMembrane).toBeDefined();
  });

  it('gives ObjectMembrane and ObjectReplaceMembrane different result types', () => {
    // The whole point of the split (see object-replace-membrane.ts): a
    // no-merge branch can't honestly claim `TBase & TPermeate`.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const merged = Membrane.object(async (base: { id: string }) => ({
      extra: true,
    }));
    type MergedResult = Awaited<ReturnType<typeof merged.diffuse>>;
    assertType<Equal<MergedResult, { id: string } & { extra: boolean }>>();

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const replaced = Membrane.objectReplace(async (base: { id: string }) => ({
      extra: true,
    }));
    type ReplacedResult = Awaited<ReturnType<typeof replaced.diffuse>>;
    assertType<Equal<ReplacedResult, { extra: boolean }>>();

    expect(merged).toBeDefined();
    expect(replaced).toBeDefined();
  });

  it('preserves a tuple result type through ObjectReplaceMembrane (the release-blocking case)', () => {
    interface Ctx {
      tenant?: string;
      [key: string]: unknown;
    }
    interface Entity {
      id: string;
    }
    const hook: PassthroughPermeateCallback<Ctx> = async (base) => base;

    const m = Membrane.objectReplace<
      [Entity[], number],
      [Entity[], number],
      Ctx
    >(hook);
    type Result = Awaited<ReturnType<typeof m.diffuse>>;
    assertType<Equal<Result, [Entity[], number]>>();

    expect(m).toBeDefined();
  });
});
