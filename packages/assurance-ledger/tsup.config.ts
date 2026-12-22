import { defineConfig } from 'tsup';

// The runtime dependencies are bundled, so a repository can link the package (link:) without
// installing its dependencies. TypeScript is never bundled: the ts binding loads the
// repository's own copy when it checks symbols.
const noExternal = ['ajv', 'ajv-formats', 'canonicalize'];

export default defineConfig([
  {
    // The core entry stays small; evidence, covers and the reporter are subpath exports.
    entry: {
      index: 'src/index.ts',
      evidence: 'src/evidence-index.ts',
      covers: 'src/covers.ts',
      'vitest-reporter': 'src/vitest-reporter.ts',
    },
    format: ['cjs', 'esm'],
    dts: true,
    sourcemap: true,
    clean: true,
    shims: true,
    target: 'node20',
    noExternal,
    external: ['typescript'],
  },
  {
    entry: { cli: 'src/cli.ts' },
    format: ['cjs'],
    sourcemap: true,
    shims: true,
    target: 'node20',
    noExternal,
    external: ['typescript'],
  },
]);
