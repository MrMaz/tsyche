// Re-export interfaces from their dedicated files
export type { IMembrane } from './interfaces/membrane.interface';
export type { IPermeator } from './interfaces/permeator.interface';

/**
 * Plain object type
 */
export type PlainLiteralObject = Record<string, unknown>;

/**
 * Callback that receives base and returns permeate data to merge with it.
 * Ambient is passed at diffuse()/permeate() time, not construction time.
 *
 * `TBase` is a real parameter position (not a rank-2 generic), so it is
 * inferable from an explicitly-typed callback parameter, e.g.
 * `async (base: User) => ({ role: 'admin' })`.
 */
export type PermeateCallback<
  TBase = unknown,
  TPermeate = unknown,
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> = (base: TBase, ambient?: TAmbient) => Promise<TPermeate>;

/**
 * `overwrite`: permeate wins on conflict, base fills remaining;
 * `preserve`: base fields take precedence.
 *
 * Used by merge-based membranes (`ObjectProjectionMembrane`,
 * `CollectionMembrane`, `StreamMembrane`) where both base and permeate
 * can contribute to the result. `ObjectMembrane` always merges with
 * base winning — see `Membrane.objectReplace` for a no-merge
 * alternative where the callback's return value wins wholesale.
 */
export type ObjectMergeStrategy = 'overwrite' | 'preserve';

/**
 * A reusable, membrane-kind-agnostic hook callback: one value assignable
 * to `PermeateCallback<T, T, TAmbient>` for any `T` (object, array,
 * tuple, scalar). `PermeateCallback` itself can't be polymorphic like
 * this — `TBase` has to be a real parameter position for the factories
 * to infer it — but a rank-2 callback you own is still assignable to
 * the concrete alias at every membrane kind. Because `TBase` can't be
 * inferred from a polymorphic callback, supply explicit type arguments
 * at the construction site: `Membrane.object<Entity, Entity, Ctx>(hook)`.
 */
export type PassthroughPermeateCallback<
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> = <TBase>(base: TBase, ambient?: TAmbient) => Promise<TBase>;

/**
 * `overwrite`: permeate wins at each index, base fills remaining;
 * `preserve`: base wins at each index, permeate fills remaining;
 * `append`: concatenates [...base, ...permeate].
 */
export type CollectionMergeStrategy = 'overwrite' | 'preserve' | 'append';

/**
 * Options for configuring a Permeator.
 */
export interface PermeatorOptions<
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> {
  onError?: MembraneErrorHandler<TAmbient>;
}

/**
 * `overwrite`: permeate wins on conflict per chunk;
 * `preserve`: chunk wins on conflict (base preserved).
 */
export type StreamMergeStrategy = 'overwrite' | 'preserve';

/**
 * Which step of the permeate() pipeline an error originated in.
 */
export type PermeatePhase = 'input' | 'callback' | 'output';

/**
 * Context passed to a `MembraneErrorHandler` alongside the error:
 * which pipeline step threw, and the ambient context that call was
 * made with (if any).
 */
export interface MembraneErrorContext<
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> {
  phase: PermeatePhase;
  ambient?: TAmbient;
}

/**
 * Error handler for permeated membranes. Must throw (return type `never`).
 * Receives the original error and the phase/ambient it occurred under;
 * can normalize it to a domain-specific exception.
 */
export type MembraneErrorHandler<
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
> = (error: unknown, context: MembraneErrorContext<TAmbient>) => never;
