import {
  PlainLiteralObject,
  IMembrane,
  PermeateCallback,
  CollectionMergeStrategy,
  ProjectionMergeStrategy,
  StreamMergeStrategy,
} from './membrane.types';
import { CollectionMembrane } from './membranes/collection-membrane';
import { NullableMembrane } from './membranes/nullable-membrane';
import { ObjectMembrane } from './membranes/object-membrane';
import { ObjectProjectionMembrane } from './membranes/object-projection-membrane';
import { ObjectReplaceMembrane } from './membranes/object-replace-membrane';
import { OptionalMembrane } from './membranes/optional-membrane';
import { ProxyMembrane } from './membranes/proxy-membrane';
import { ScalarMembrane } from './membranes/scalar-membrane';
import { SequenceMembrane } from './membranes/sequence-membrane';
import { StreamMembrane } from './membranes/stream-membrane';

/**
 * Static factory for creating membranes.
 */
export class Membrane {
  /**
   * Creates an ObjectMembrane that merges base with callback-produced
   * permeate data, base fields winning on conflict.
   *
   * Annotate the callback's `base` parameter (`async (base: User) => ...`) —
   * `TBase` is only inferable from an explicit annotation; without one it
   * falls back to `object` and downstream types silently widen.
   */
  static object<
    TBase extends object,
    TPermeate = unknown,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TBase, TPermeate, TAmbient>,
  ): ObjectMembrane<TBase, TPermeate, TAmbient> {
    return new ObjectMembrane(callback);
  }

  /**
   * Creates an ObjectReplaceMembrane whose callback's return value
   * replaces base wholesale, by reference — no merge. Use this instead
   * of `Membrane.object` when base is an array/tuple or a class
   * instance you need to survive intact.
   *
   * Annotate the callback's `base` parameter — see `Membrane.object`.
   */
  static objectReplace<
    TBase extends object,
    TPermeate = TBase,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TBase, TPermeate, TAmbient>,
  ): ObjectReplaceMembrane<TBase, TPermeate, TAmbient> {
    return new ObjectReplaceMembrane(callback);
  }

  /**
   * Creates a CollectionMembrane for array data with overwrite, preserve, or append strategy.
   *
   * Annotate the callback's `base` parameter — see `Membrane.object`.
   */
  static collection<
    TItem,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TItem[], TItem[], TAmbient>,
    strategy?: CollectionMergeStrategy,
  ): CollectionMembrane<TItem, TAmbient> {
    return new CollectionMembrane(callback, strategy);
  }

  /**
   * Creates a SequenceMembrane that chains membranes, piping each output as base to the next.
   */
  static sequence<
    TBase,
    TPermeate = unknown,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    first: IMembrane<TBase, TPermeate, TAmbient>,
    ...rest: IMembrane<TBase, TPermeate, TAmbient>[]
  ): SequenceMembrane<TBase, TPermeate, TAmbient> {
    return new SequenceMembrane(first, rest);
  }

  /**
   * Creates an ObjectProjectionMembrane that merges base and permeate,
   * then returns only keys present in permeate (subtractive).
   *
   * Annotate the callback's `base` parameter — see `Membrane.object`.
   */
  static objectProjection<
    TBase extends object,
    TPermeate extends object = PlainLiteralObject,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TBase, TPermeate, TAmbient>,
    strategy?: ProjectionMergeStrategy,
  ): ObjectProjectionMembrane<TBase, TPermeate, TAmbient> {
    return new ObjectProjectionMembrane(callback, strategy);
  }

  /**
   * Creates a ProxyMembrane that wraps permeate in a Proxy falling back to base.
   *
   * Annotate the callback's `base` parameter — see `Membrane.object`.
   */
  static proxy<
    TBase extends object,
    TPermeate extends object,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TBase, TPermeate, TAmbient>,
  ): ProxyMembrane<TBase, TPermeate, TAmbient> {
    return new ProxyMembrane(callback);
  }

  /**
   * Creates a ScalarMembrane for primitive values (string, number, boolean).
   *
   * Annotate the callback's `base` parameter — see `Membrane.object`.
   */
  static scalar<
    TBase extends string | number | boolean,
    TPermeate extends TBase = TBase,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TBase, TPermeate, TAmbient>,
  ): ScalarMembrane<TBase, TPermeate, TAmbient> {
    return new ScalarMembrane(callback);
  }

  /**
   * Creates a StreamMembrane that processes each AsyncIterable chunk through the callback.
   *
   * Annotate the callback's `base` parameter — see `Membrane.object`.
   */
  static stream<
    TItem,
    TPermeate = unknown,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TItem, TPermeate, TAmbient>,
    strategy?: StreamMergeStrategy,
  ): StreamMembrane<TItem, TPermeate, TAmbient> {
    return new StreamMembrane(callback, strategy);
  }

  /**
   * Wraps a membrane so that `diffuse(null | undefined)` returns `null`
   * when the callback does not augment the resolved empty value.
   */
  static nullable<
    TBase,
    TPermeate = unknown,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    membrane: IMembrane<TBase, TPermeate, TAmbient>,
  ): NullableMembrane<TBase, TPermeate, TAmbient> {
    return new NullableMembrane(membrane);
  }

  /**
   * Creates an OptionalMembrane: a nullish base reaches the callback as
   * `null`, and the callback's return value — `null` or a value — is the
   * result. Use it instead of `Membrane.nullable` when the callback must
   * see "nothing" rather than an empty value it may fill in.
   *
   * Annotate the callback's `base` parameter — see `Membrane.object`.
   */
  static optional<
    TBase,
    TPermeate = TBase | null,
    TAmbient extends PlainLiteralObject = PlainLiteralObject,
  >(
    callback: PermeateCallback<TBase | null, TPermeate, TAmbient>,
  ): OptionalMembrane<TBase, TPermeate, TAmbient> {
    return new OptionalMembrane(callback);
  }
}
