import type { Identity, Locator, Proof } from './types';

/**
 * A module the ledger can require as `id@version` (core §4, §9). A checker is
 * given a registry of module implementations; one the ledger requires that
 * isn't in the registry is a `module` failure (core §6).
 */
export interface ModuleBase {
  /**
   * The module id, as in `modules.require` before the `@` (e.g. `ts`).
   */
  id: string;
  /**
   * The version it implements, as in `modules.require` after the `@` (e.g. `0.1`). Compared exactly.
   */
  version: string;
}

/**
 * A locator binding module (core §8): which locator schemes it covers, when two
 * locators match, and optionally how a `source` mirror is read and compared.
 */
export interface BindingModule extends ModuleBase {
  kind: 'binding';
  /**
   * Locator schemes it covers (the part before the first `:`).
   */
  schemes: string[];
  /**
   * Whether two locators match, for the brief (core §5). Called only when they aren't equal.
   */
  matches(a: Locator, b: Locator): boolean;
  /**
   * Read a mirror's text from an outside state the binding interprets.
   * A string is the text found; `null` means the target doesn't exist in that
   * state (`missing`); `undefined` means it couldn't be read (`not-checked`).
   */
  readMirror?(
    locator: Locator,
    outsideState: string,
  ): Promise<string | null | undefined> | string | null | undefined;
  /**
   * Compare a mirror's text with the claim's text. MUST be deterministic (core §5).
   */
  compare?(mirrorText: string, claimText: string): boolean;
  /**
   * The locators a changed file maps to, for `brief --changed`. `path` is
   * relative to the repository root, with `/` separators. Optional: a binding
   * without it contributes no locators.
   */
  locatorsForPath?(path: string): Locator[];
  /**
   * Whether the target a locator points to exists in the working tree, for
   * the evidence check: `resolves`, `unresolved` with why, or `not-checked`
   * with why (the binding can't tell). Optional: a binding without it leaves
   * its locators unchecked.
   */
  resolves?(locator: Locator): ResolveResult | Promise<ResolveResult>;
}

/**
 * What {@link BindingModule.resolves} found.
 */
export type ResolveResult =
  | { status: 'resolves' }
  | { status: 'unresolved'; reason: string }
  | { status: 'not-checked'; reason: string };

/**
 * A proof-scheme module (core §8): given a digest, a proof and an identity, whether it verifies.
 */
export interface ProofSchemeModule extends ModuleBase {
  kind: 'proof-scheme';
  verify(
    digest: string,
    proof: Proof,
    identity: Identity | undefined,
  ): boolean | Promise<boolean>;
}

/**
 * A module the checker knows only as present (a vocabulary or profile it has nothing to run for).
 */
export interface OtherModule extends ModuleBase {
  kind: 'other';
}

export type AssuranceModule = BindingModule | ProofSchemeModule | OtherModule;

/**
 * Split `id@version`.
 */
export function parseModuleRef(ref: string): { id: string; version: string } {
  const at = ref.indexOf('@');
  return at < 0
    ? { id: ref, version: '' }
    : { id: ref.slice(0, at), version: ref.slice(at + 1) };
}

/**
 * The scheme of a locator: the part before the first `:`.
 */
export function locatorScheme(locator: Locator): string {
  const c = locator.indexOf(':');
  return c < 0 ? '' : locator.slice(0, c);
}

/**
 * Module implementations, looked up by id and version.
 */
export class ModuleRegistry {
  private readonly byKey = new Map<string, AssuranceModule>();

  constructor(modules: Iterable<AssuranceModule> = []) {
    for (const m of modules) this.add(m);
  }

  /**
   * Add a module; a later one with the same id and version replaces an earlier one.
   */
  add(module: AssuranceModule): this {
    this.byKey.set(`${module.id}@${module.version}`, module);
    return this;
  }

  /**
   * The module with exactly this id and version, if registered.
   */
  get(id: string, version: string): AssuranceModule | undefined {
    return this.byKey.get(`${id}@${version}`);
  }

  /**
   * Every registered module, in the order first added.
   */
  list(): AssuranceModule[] {
    return [...this.byKey.values()];
  }
}

/**
 * Build a registry from a registry, an array of modules, or nothing.
 */
export function toRegistry(
  modules?: ModuleRegistry | Iterable<AssuranceModule>,
): ModuleRegistry {
  if (modules instanceof ModuleRegistry) return modules;
  return new ModuleRegistry(modules ?? []);
}

/**
 * Required modules (id -> version, in requirement order) resolved against a registry.
 */
export type RequiredModules = ReadonlyMap<string, string>;

/**
 * Proof-scheme modules among those required and present.
 */
export function requiredProofSchemes(
  required: RequiredModules,
  registry: ModuleRegistry,
): Map<string, ProofSchemeModule> {
  const out = new Map<string, ProofSchemeModule>();
  for (const [id, version] of required) {
    const m = registry.get(id, version);
    if (m?.kind === 'proof-scheme') out.set(id, m);
  }
  return out;
}

/**
 * Binding modules among those required and present, in requirement order.
 */
export function requiredBindings(
  required: RequiredModules,
  registry: ModuleRegistry,
): BindingModule[] {
  const out: BindingModule[] = [];
  for (const [id, version] of required) {
    const m = registry.get(id, version);
    if (m?.kind === 'binding') out.push(m);
  }
  return out;
}

/**
 * The first required binding covering every given scheme.
 */
export function bindingFor(
  bindings: readonly BindingModule[],
  ...schemes: string[]
): BindingModule | undefined {
  return bindings.find((b) => schemes.every((s) => b.schemes.includes(s)));
}

/**
 * Whether two locators match (core §5): equal locators always match;
 * otherwise a required binding covering both schemes decides; without one,
 * they don't.
 */
export function locatorsMatch(
  bindings: readonly BindingModule[],
  a: Locator,
  b: Locator,
): boolean {
  if (a === b) return true;
  const binding = bindingFor(bindings, locatorScheme(a), locatorScheme(b));
  if (!binding) return false;
  try {
    return binding.matches(a, b) === true;
  } catch {
    return false;
  }
}
