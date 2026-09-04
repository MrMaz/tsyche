# tsyche

Personal `@tsyche` scope for small, focused TypeScript packages. A pnpm/turborepo monorepo — each package is independently versioned and published.

## Packages

| Package                                                                                                                                                | Description                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@tsyche/membrane`](packages/membrane#readme) [![npm](https://img.shields.io/npm/v/@tsyche/membrane)](https://www.npmjs.com/package/@tsyche/membrane) | Type-safe async before/after pipelines for TypeScript service boundaries — input enrichment, output mapping, request context, and enforced immutability. Zero dependencies. |

## Development

```bash
pnpm install
pnpm check   # lint, format, build, test across all packages
```

## License

BSD-3-Clause
