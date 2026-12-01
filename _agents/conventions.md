# Conventions

The long form of the rules in [`AGENTS.md`](../AGENTS.md): code style, TypeScript, tests, commits, releases, the build and the architectural patterns.

- [Code Style (Biome)](#code-style-biome)
- [TypeScript Patterns](#typescript-patterns)
- [Testing](#testing)
- [Commits](#commits)
- [Release Process](#release-process)
- [Build System](#build-system)
- [Key Architectural Patterns](#key-architectural-patterns)

## Code Style (Biome)

Config lives in `biome.json`.

| Setting | Value |
|---------|-------|
| Indentation | 2 spaces |
| Quotes | Single |
| Semicolons | Always |
| Trailing commas | All |
| Line width | 120 |
| Arrow parens | Always |
| Line endings | LF |

Key lint rules enforced:
- `style/useImportType: error` — use `import type` for type-only imports
- `correctness/noUnusedImports: error`
- `correctness/noUnusedVariables: error`
- `suspicious/noExplicitAny: off` — library internals need `any` for generics
- `style/noNonNullAssertion: off`

Run `npx biome check --write .` before committing.

## TypeScript Patterns

### Strict mode
All strict compiler flags are on (see `tsconfig.json`). Notable constraints:
- `noUncheckedIndexedAccess` — index access returns `T | undefined`
- `exactOptionalPropertyTypes: false` — optional props accept `undefined`
- `noImplicitAny: true`

### Imports
Use `import type` for type-only imports:
```typescript
import type { GraphQLSchema } from 'graphql';   // type-only — required by Biome
import { buildSchema } from '@/index';           // runtime value
```

Internal imports use the `.ts` extension explicitly:
```typescript
import type { BuildSchemaConfig } from './types.ts';
```

Path alias `@/` maps to `src/` (configured in both `tsconfig.json` and `vitest.config.ts`).

### Naming Conventions
- **Files**: `kebab-case.ts`
- **Types / Interfaces**: `PascalCase`
- **Variables / functions**: `camelCase`
- **Constants**: `SCREAMING_SNAKE_CASE`

### Type Exports
All public types live in `src/types.ts` and are re-exported from `src/index.ts`. Never duplicate types — infer them from Drizzle where possible.

## Testing

Tests live in `tests/` and run with [Vitest](https://vitest.dev/).

```bash
npm test                               # run all tests once
npx vitest run tests/pglite/           # PGlite only (fast, no Docker)
npx vitest run -t "some test name"     # filter by name
```

### Test structure
- Use `describe` / `it` / `expect` with **explicit imports** from `vitest` (not globals)
- Use `beforeAll` / `afterAll` for server / Docker setup and teardown
- Use `beforeEach` / `afterEach` for table setup and teardown between tests
- Create a fresh `Context` object per test file for isolation
- Use `describe.sequential` when tests share mutable database state
- Never assert a graphql validation error verbatim: 16 and 17 word them differently and the suite runs against both. `tests/util/validation-messages.ts` has matchers for the ones already hit; add to it rather than pinning a sentence

### Test types
| Test | Infrastructure | Speed |
|------|---------------|-------|
| `tests/pglite/*.test.ts` | PGlite (embedded Postgres WASM) | Fast |
| `tests/sqlite*.test.ts` | SQLite in-memory | Fast |
| `tests/pg*.test.ts` | Docker (PostgreSQL) | Slow |
| `tests/mysql*.test.ts` | Docker (MySQL) | Slow |

### Docker
The Docker suites run on the local socket (`~/.docker/run/docker.sock` if it exists, else `/var/run/docker.sock`). Set `DOCKER_HOST` to run them on another host; the active `docker` context and `DOCKER_CONTEXT` are ignored. With no Docker there, the suites fail rather than skip.

Most `tests/mysql-*.test.ts` files get their container from `tests/util/mysql-container.ts`, which passes that host to every `docker` call; don't call `docker` from a test directly. Set `MYSQL_TEST_CONTAINER` to the name of a running `mysql:8` container on that host (root password `mysql`) to reuse it; it isn't stopped afterwards. The containers the helper starts are labelled `drizzle-graphql.test=<suite>`, so this lists what a killed run left:

```bash
docker --host unix:///var/run/docker.sock ps --filter label=drizzle-graphql.test
```

### Example test (PGlite — preferred for new tests)
```typescript
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildSchema } from '@/index';
import { createCtx, setupServer, setupTables, teardownServer, teardownTables } from './common';
import type { Context } from './common';

const DATA_DIR = `./tests/.temp/pgdata-myfeature-${Date.now()}`;
const ctx: Context = createCtx();

beforeAll(async () => { await setupServer(ctx, 4099, DATA_DIR); });
afterAll(async () => { await teardownServer(ctx, DATA_DIR); });
beforeEach(async () => { await setupTables(ctx); });
afterEach(async () => { await teardownTables(ctx); });

describe.sequential('my feature', () => {
  it('returns expected data', async () => {
    const result = await ctx.gql.queryGql(`{ users { id name } }`);
    expect(result.errors).toBeUndefined();
    expect(result.data?.users).toHaveLength(0);
  });
});
```

### Adding tests for new functionality
- Add PGlite tests in `tests/pglite/` for coverage that doesn't need a specific DB engine
- Add DB-specific tests in the corresponding `tests/pg.test.ts`, `tests/mysql.test.ts`, or `tests/sqlite.test.ts` when the behavior differs per engine
- Mirror in the `*-custom.test.ts` file when testing the `entities` output (custom resolver use case)

## Commits

The `!` marker only works because `.releaserc.json` sets both `commit-analyzer` and
`release-notes-generator` to the `conventionalcommits` preset. semantic-release defaults to the
`angular` preset, whose header pattern is `/^(\w*)(?:\((.*)\))?: (.*)$/` — it does not allow a
`!`, so under that default a `fix(deps)!:` header parses to a `null` type and the commit becomes
invisible to *both* plugins: no version bump, and no changelog entry either. That is not
hypothetical; it is how the drizzle-orm rc.4 peer-floor bump shipped as 8.2.1. Do not remove the
preset, and if you are ever unsure, add an explicit `BREAKING CHANGE:` footer as well — the footer
is parsed independently of the header and works under either preset.

The preset is pinned to `conventional-changelog-conventionalcommits@9` on purpose. Version 10
requires `conventional-changelog-writer@9` or newer, and semantic-release 25 resolves
`conventional-changelog-writer@8`, so v10 throws `Missing helper` at the `generateNotes` step —
*after* `analyzeCommits` has already succeeded, which means a dry run that only checks the computed
version will not catch it. Bump the preset past 9 only once semantic-release ships a writer 9.

## Release Process

Releases are automated via **semantic-release** on every push to `main`.

### How it works
1. Merge a PR to `main` (or push directly)
2. GitHub Actions runs `.github/workflows/release.yaml`
3. `semantic-release` analyzes commits since the last release tag
4. If releasable commits exist (any `feat`, `fix` or `perf`):
   - Bumps version in `package.json` (semver based on commit types)
   - Rebuilds the package and writes `llms.txt` (npm's `prepack` and `prepare` lifecycles)
   - Publishes to npm
   - Updates `CHANGELOG.md`
   - Creates a GitHub release with generated release notes
   - Commits `CHANGELOG.md` + `package.json` back to `main` (tagged `[skip ci]`)
5. If no releasable commits (only `chore`, `docs`, etc.), nothing is published

### Credentials
`release.yaml` passes only the `GITHUB_TOKEN` Actions provides. It holds no npm token: the job has `id-token: write` and `package.json` sets `publishConfig.provenance`.

### Versioning rules (semver)
- `fix:` → patch: `0.8.5` → `0.8.6`
- `feat:` → minor: `0.8.5` → `0.9.0`
- `feat!:` or `BREAKING CHANGE:` → major: `0.8.5` → `1.0.0`

### Manual / emergency release
```bash
npm run build
npm run pack
npm publish package.tgz
```

## Build System

`tsdown.config.ts` uses [tsdown](https://tsdown.dev/) — the rolldown-based successor to tsup — to produce a dual ESM + CJS package. `npm run build` invokes the `tsdown` binary directly; there is no wrapper script.

| Output file | Format |
|-------------|--------|
| `dist/index.js` | ESM |
| `dist/index.cjs` | CommonJS |
| `dist/index.d.ts` | TypeScript declarations (ESM) |
| `dist/index.d.cts` | TypeScript declarations (CJS) |

The `exports` map in `package.json` gates which format is loaded at import time. The `files` field in `package.json` controls what gets published: `dist/`, `llms.txt`, `_agents/docs/` and `_agents/skills/`, and never the rest of `_agents/`.

tsdown defaults to `.mjs` / `.d.mts` for the ESM half, which the `exports` map does not point at, so `outExtensions` in `tsdown.config.ts` pins all four names. That map is the published contract: change the extensions there and consumers break, so the config must keep producing exactly the four files in the table above.

`npm run build` is wired to npm's `prepare` lifecycle, so it also runs on `npm pack` and during semantic-release publishing. Any change to the build has to work when invoked that way, not just directly. `prepack` runs the build and `agent-docs llms`, which writes `llms.txt` before npm packs.

## Key Architectural Patterns

### Database engine detection
`dialectOf` in `src/util/builders/dialects.ts` tests the handle with `is()` from drizzle-orm against each dialect's database class (`MySqlAsyncDatabase`, `PgAsyncDatabase`, `SQLiteAsyncDatabase`, in that order) and returns that dialect's generator and primary-key lookup. `buildSchema` and the selection helpers both go through it:
```typescript
const generatorOutput = dialectOf(db)!.generateSchemaData(db, schema, relations, generatorOptions);
```

Each engine has its own builder in `src/util/builders/`. PostgreSQL and SQLite share the build in `schema-data.ts` and `build-context.ts`; all three share the helpers under `common/`.

### Public API surface
Everything public is exported from `src/index.ts`. The type definitions live in `src/types.ts` but are re-exported from `index.ts`. Consumers should only import from the package root (`@vantreeseba/drizzle-graphql`), never from deep paths.

### Error handling
Throw early with descriptive, prefixed messages. Do not catch drizzle-orm or graphql errors — let them propagate to the caller:
```typescript
if (!schema) {
  throw new Error('Drizzle-GraphQL Error: Schema not found in drizzle instance...');
}
```

### Dual-package exports
The `exports` field in `package.json` is the authoritative routing table. Never import from `dist/` paths directly in consuming code.

### TypeScript 7
The devDependency is on `^7.0.2`. Do not move the build back to `tsup`: tsup 8.5.1 bundles a vendored `rollup-plugin-dts` 6.1.1 that throws `Cannot read properties of undefined (reading 'useCaseSensitiveFileNames')` against a TS 7 compiler, so `dist/*.d.ts` never gets written. An npm `override` cannot reach a copy compiled into `tsup/dist/rollup.js`. tsdown builds declarations through `rolldown-plugin-dts`, which peers TypeScript 7 directly. tsdown does warn that the TS 7 API is still experimental; that warning is expected, not a failure.
