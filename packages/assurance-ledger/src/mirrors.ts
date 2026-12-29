import {
  type ModuleRegistry,
  locatorScheme,
  requiredBindings,
} from './modules';
import type { LedgerView } from './reader';
import type { ClaimContent, MirrorReport, MirrorStatus } from './types';

/**
 * A claim's mirror status (core §5), read with the bindings required at the
 * end of the ledger: the first one covering the scheme that implements
 * `readMirror` and `compare`. `not-checked` without an outside state, without
 * such a binding, or when the target can't be read.
 */
export async function mirrorStatus(
  view: LedgerView,
  registry: ModuleRegistry,
  content: ClaimContent,
  outsideState?: string,
): Promise<MirrorStatus> {
  const locator = content.mirror;
  if (!locator || outsideState === undefined || outsideState === '')
    return 'not-checked';
  // the first required binding for the scheme that can read and compare mirrors (matching uses the first in order)
  const scheme = locatorScheme(locator);
  const binding = requiredBindings(view.modules, registry).find(
    (b) => b.schemes.includes(scheme) && b.readMirror && b.compare,
  );
  if (!binding?.readMirror || !binding.compare) return 'not-checked';
  let text: string | null | undefined;
  try {
    text = await binding.readMirror(locator, outsideState);
  } catch {
    return 'not-checked';
  }
  if (text === null) return 'missing';
  if (typeof text !== 'string') return 'not-checked';
  try {
    return binding.compare(text, content.text) ? 'matches' : 'drifted';
  } catch {
    return 'not-checked';
  }
}

/**
 * Mirror status of every settled claim with a `mirror`, in claim order.
 */
export async function mirrors(
  view: LedgerView,
  registry: ModuleRegistry,
  outsideState?: string,
): Promise<MirrorReport[]> {
  const out: MirrorReport[] = [];
  for (const c of view.claims.values()) {
    if (c.withdrawn || !c.content?.mirror) continue;
    out.push({
      claim: c.id,
      status: await mirrorStatus(view, registry, c.content, outsideState),
    });
  }
  return out;
}
