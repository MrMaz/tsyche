import {
  PlainLiteralObject,
  IMembrane,
  IPermeator,
  PermeatorOptions,
  PermeatePhase,
} from '../membrane.types';

/**
 * Three-step pipeline:
 * input.diffuse(base) → callback(permeate, ambient) → output.diffuse(result).
 *
 * `TScoped` — what the callback receives — is inferred from the input
 * membrane's `diffuse()` return type, not reconstructed from `TInput`
 * and a phantom permeate type (that combination is not actually
 * inferable from a concrete `IMembrane` value, since no method
 * signature mentions the permeate type parameter on its own).
 *
 * `TResult` is inferred the same way from the output membrane. When
 * the output is a `NullableMembrane`, `TResult` includes `| null`.
 */
export class MutablePermeator<
  TInput,
  TOutput,
  TScoped = TInput,
  TPermeateOut = unknown,
  TAmbient extends PlainLiteralObject = PlainLiteralObject,
  TResult = TOutput & TPermeateOut,
> implements IPermeator<
  TInput,
  TOutput,
  TScoped,
  TPermeateOut,
  TAmbient,
  TResult
> {
  constructor(
    private readonly input: IMembrane<TInput, unknown, TAmbient, TScoped>,
    private readonly output: IMembrane<
      TOutput,
      TPermeateOut,
      TAmbient,
      TResult
    >,
    private readonly options?: PermeatorOptions<TAmbient>,
  ) {}

  async permeate(
    base: TInput,
    callback: (
      permeate: TScoped,
      ambient?: TAmbient,
    ) => Promise<TOutput | null | undefined>,
    ambient?: TAmbient,
  ): Promise<TResult> {
    let phase: PermeatePhase = 'input';
    try {
      const permeate = await this.input.diffuse(base, ambient);
      phase = 'callback';
      const callbackResult = await callback(permeate, ambient);
      phase = 'output';
      return await this.output.diffuse(callbackResult, ambient);
    } catch (error) {
      if (this.options?.onError)
        this.options.onError(error, { phase, ambient });
      throw error;
    }
  }
}
