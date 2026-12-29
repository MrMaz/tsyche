import { oneLine, parseOkf, textField } from '../formats/okf-document';
import type { BindingModule } from '../modules';

import { type FilesBindingOptions, filesBinding, normalizeText } from './files';

const asFile = (locator: string) => locator.replace(/^okf:/, 'file:');

/**
 * PROVISIONAL binding for Open Knowledge Format documents, registered as
 * `okf-provisional@0.1`. These rules are this package's choice, not a spec's.
 *
 * - Scheme `okf`: `okf:<repo-relative POSIX path>` of a concept's `.md` file.
 * - Matching, resolving and outside states: as the `file` binding's.
 * - Mirror: the document's `description`, not the whole file. A file without
 *   one is `missing`: the text it mirrored is gone.
 * - Changed paths (`brief --changed`): a `.md` file maps to `okf:<path>`.
 */
export function okfBinding(options: FilesBindingOptions = {}): BindingModule {
  const files = filesBinding(options);
  return {
    kind: 'binding',
    id: 'okf-provisional',
    version: '0.1',
    schemes: ['okf'],
    matches: (a, b) => files.matches(asFile(a), asFile(b)),
    async readMirror(locator, outsideState) {
      const file = await files.readMirror?.(asFile(locator), outsideState);
      if (typeof file !== 'string') return file;
      const doc = parseOkf(file);
      const text = doc && textField(doc.frontmatter, 'description');
      // as import reads it into a claim
      return text ? oneLine(text) : null;
    },
    compare: (mirrorText, claimText) =>
      normalizeText(mirrorText) === normalizeText(claimText),
    locatorsForPath: (path) =>
      path.endsWith('.md')
        ? (files.locatorsForPath?.(path) ?? []).map((l) =>
            l.replace(/^file:/, 'okf:'),
          )
        : [],
    resolves: (locator) =>
      files.resolves?.(asFile(locator)) ?? {
        status: 'not-checked',
        reason: 'not supported',
      },
  };
}
