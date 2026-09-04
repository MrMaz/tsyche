import {
  PlainLiteralObject,
  IMembrane,
  PermeatorOptions,
} from './membrane.types';
import { ImmutablePermeator } from './permeators/immutable-permeator';
import { MutablePermeator } from './permeators/mutable-permeator';

/**
 * Static factory for creating permeators.
 */
export class Permeator {
  /**
   * Creates a MutablePermeator wiring input and output membranes into a pipeline.
   * `TScoped` (what the callback receives) and `TResult` (what `permeate()`
   * resolves to) are both inferred from the input/output membranes' own
   * `diffuse()` return types — when the output is a `NullableMembrane`,
   * `TResult` includes `| null`.
   */
  static mutable<
    TInput,
    TOutput,
    TScoped = TInput,
    TPermeateOut = unknown,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
    TResult = TOutput & TPermeateOut,
  >(
    input: IMembrane<TInput, unknown, TAmbient, TScoped>,
    output: IMembrane<TOutput, TPermeateOut, TAmbient, TResult>,
    options?: PermeatorOptions<TAmbient>,
  ): MutablePermeator<
    TInput,
    TOutput,
    TScoped,
    TPermeateOut,
    TAmbient,
    TResult
  > {
    return new MutablePermeator(input, output, options);
  }

  /**
   * Creates an ImmutablePermeator that runs the full pipeline
   * but always returns the original base unchanged.
   */
  static immutable<
    TInput,
    TOutput,
    TScoped = TInput,
    TPermeateOut = unknown,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
    TResult = TOutput & TPermeateOut,
  >(
    input: IMembrane<TInput, unknown, TAmbient, TScoped>,
    output: IMembrane<TOutput, TPermeateOut, TAmbient, TResult>,
    options?: PermeatorOptions<TAmbient>,
  ): ImmutablePermeator<
    TInput,
    TOutput,
    TScoped,
    TPermeateOut,
    TAmbient,
    TResult
  > {
    return new ImmutablePermeator(input, output, options);
  }
}
