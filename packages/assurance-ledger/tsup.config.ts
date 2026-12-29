import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { defineConfig } from 'tsup';

// The runtime dependencies are bundled, so a repository can link the package (link:) without
// installing its dependencies. TypeScript is never bundled: the ts binding loads the
// repository's own copy when it checks symbols.
const noExternal = ['ajv', 'ajv-formats', 'canonicalize', 'yaml'];

// yaml's Node build is CommonJS that requires "process", which an ES module bundle can't do.
// Its browser build is the same parser as ES modules.
const yaml = join(
  dirname(createRequire(import.meta.url).resolve('yaml/package.json')),
  'browser',
  'index.js',
);
const esbuildOptions = (options: { alias?: Record<string, string> }) => {
  options.alias = { ...options.alias, yaml };
};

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
    esbuildOptions,
    external: ['typescript'],
  },
  {
    entry: { cli: 'src/cli.ts' },
    format: ['cjs'],
    sourcemap: true,
    shims: true,
    target: 'node20',
    noExternal,
    esbuildOptions,
    external: ['typescript'],
  },
]);
