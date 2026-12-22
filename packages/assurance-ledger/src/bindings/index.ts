import type { AssuranceModule } from '../modules';

import { type FilesBindingOptions, filesBinding } from './files';
import { tsBinding } from './ts';

export { filesBinding, normalizeText, type FilesBindingOptions } from './files';
export { tsBinding, type TsBindingOptions } from './ts';

/**
 * The provisional built-in bindings, `files-provisional@0.1` and
 * `ts-provisional@0.1`. Nothing registers them by default: a ledger opts in by
 * requiring those ids, and the CLI registers them only when the config sets
 * `builtins: true` (or lists them in `modules`).
 */
export function builtinModules(
  options: FilesBindingOptions = {},
): AssuranceModule[] {
  return [filesBinding(options), tsBinding(options)];
}
