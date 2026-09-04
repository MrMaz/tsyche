import { PlainLiteralObject } from '../membrane.types';

/**
 * Orchestrates input → callback → output membrane pipeline.
 * Pre-built and reusable; ambient is passed per-call.
 *
 * `TScoped` is what the callback actually receives — the input
 * membrane's `diffuse()` result — and defaults to `TInput` (an
 * identity input membrane). `TResult` defaults to `TOutput &
 * TPermeateOut`. When the output membrane is a `NullableMembrane`,
 * `TResult` includes `| null`.
 */
export interface IPermeator<
  TInput,
  TOutput,
  TScoped = TInput,
  TPermeateOut = unknown,
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
  TResult = TOutput & TPermeateOut,
> {
  permeate(
    base: TInput,
    callback: (
      permeate: TScoped,
      ambient?: TAmbient,
    ) => Promise<TOutput | null | undefined>,
    ambient?: TAmbient,
  ): Promise<TResult>;
}
