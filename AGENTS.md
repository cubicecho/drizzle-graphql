# AGENTS.md

`@vantreeseba/drizzle-graphql` generates a typed GraphQL schema from a Drizzle ORM schema, for PostgreSQL, MySQL and SQLite. The output is a `GraphQLSchema` plus typed `entities` that consumers can compose.

This repo is `github.com/cubicecho/drizzle-graphql` (the `origin` remote): issues, pull requests and the CHANGELOG's links all point there. `github.com/vantreeseba/drizzle-graphql` is the `upstream` remote it forks from, and is not where work lands.

## Commands

| Command | Does |
| --- | --- |
| `npm ci` | installs what the lockfile says, then builds through `prepare` |
| `npm run build` | ESM, CJS and declarations into `dist/` |
| `npm run lint` | Biome, writing nothing. `npm run lint:fix` (`npx biome check --write .`) fixes; `npm run format` formats only |
| `npm run typecheck` | `src/`, then `tests/`, where the `expectTypeOf` assertions are checked |
| `npm test` | the whole suite (`vitest run`) |
| `npx vitest run tests/pglite/` | PGlite only: fast, no Docker |
| `npx vitest run -t "name"` | tests matching a pattern |
| `npm run llms` | writes `llms.txt` from `_agents/docs/` and the exports; gitignored |
| `npm run docs:check` | page sizes, links, the README pointer, and what ships; run `llms` first |
| `npm run pack` | builds and packs into `package.tgz`, for a manual publish |

`tests/pg*.test.ts` and most `tests/mysql*.test.ts` start Docker containers, on the local Docker unless `DOCKER_HOST` names another ([details](_agents/conventions.md#docker)). PGlite and SQLite tests run without Docker. `npm run pack` runs `prepack` twice, because npm also treats `prepack` as the pre-script of a script named `pack`.

## Stack

TypeScript 7, strict, ESM and CJS output through tsdown. Biome, Vitest. `drizzle-orm`, `graphql` and `graphql-scalars` are peer dependencies, provided by the consumer; `pluralize` is the only runtime one. CI runs the suite against both majors of `graphql` and `graphql-scalars` and against a second `drizzle-orm` candidate, and the devDependency pins are deliberate. Read [`_agents/peer-dependencies.md`](_agents/peer-dependencies.md) before touching any of them.

## Layout

| Path | Holds |
| --- | --- |
| `src/index.ts`, `src/types.ts` | the public API: everything public is exported from `index.ts`, and the public types live in `types.ts` |
| `src/util/builders/` | one builder per dialect, the build they share, and the read and write resolvers |
| `src/util/builders/common/` | the helpers all three dialects share, behind the `common.ts` barrel |
| `src/util/builders/nested-writes/` | nested writes |
| `src/util/` | config resolution, type conversion, data mapping, selection, scalars, the batch loader, the vendored resolve-info parser |
| `tests/` | `pglite/` (embedded Postgres), `schema/` (fixtures), `util/` (helpers), and one or more files per dialect |
| `_agents/docs/`, `_agents/skills/` | pages and a skill for agents using the package; they ship with it |
| `_agents/` | contributor notes; they don't ship |
| `site/` | the project's Pages site |
| `.github/workflows/` | `checks.yaml` (called by the next two), `ci.yaml`, `release.yaml`, `pages.yml` |

## Always

- Run `npx biome check --write .`, `npm run typecheck` and the tests before committing, and `npm run llms` and `npm run docs:check` after an API or docs change.
- Update `_agents/docs/` with an API change. The README keeps the pitch, the install and one quick start, with absolute links.
- Make the first sentence of an export's doc comment stand alone: `agent-docs llms` takes it as the index entry.
- Use `import type` for type-only imports, and the explicit `.ts` extension on internal ones. `@/` maps to `src/`.
- Name files `kebab-case.ts`, types `PascalCase`, variables and functions `camelCase`, constants `SCREAMING_SNAKE_CASE`.
- Throw early with a descriptive, prefixed message. Let drizzle-orm and graphql errors propagate.
- Infer types from Drizzle where possible; never duplicate one.
- Test new functionality: PGlite tests by default, per-dialect tests where behaviour differs, and the `*-custom.test.ts` mirror when it concerns `entities`. Import `describe` / `it` / `expect` from `vitest` explicitly, and use `describe.sequential` for shared database state.
- Read relation columns through `relationColumns` / `unwrapRelationColumn`, pass every `findMany` / `findFirst` config through `omitUndefinedKeys`, and follow the other drizzle shape rules in [`_agents/peer-dependencies.md`](_agents/peer-dependencies.md).
- Follow the long form of these rules, with examples, in [`_agents/conventions.md`](_agents/conventions.md).

## Ask first

- A new dependency, a public API change, or a wider or narrower peer range (the matrix in `ci.yaml` moves with it).
- Changing an extension `tsdown.config.ts` emits: the `exports` map is the published contract.
- Moving `conventional-changelog-conventionalcommits` past 9, or `drizzle-orm` off its exact pin.

## Never

- Assert a graphql validation error verbatim: 16 and 17 word them differently. Use `tests/util/validation-messages.ts`.
- Move the build back to `tsup`, or remove the `conventionalcommits` preset from `.releaserc.json`.
- Import from `dist/` or a deep path in consuming code.
- Hand-edit or commit `llms.txt` or `_agents/docs/exports/`, write the package's version in prose, or edit the version or `CHANGELOG.md`; releases write those.
- Add `Co-Authored-By` trailers to commits.

## Git and releases

Branches are `feat/…`, `fix/…` and `chore/…`. Integrate remote changes with `git pull --no-rebase`. Commits follow [Conventional Commits](https://www.conventionalcommits.org/), and semantic-release publishes from `main` by them:

| Type | Version bump | Use for |
| --- | --- | --- |
| `feat` | minor | new functionality |
| `fix`, `perf` | patch | bug fixes, speed |
| `feat!` / `BREAKING CHANGE` footer | major | breaking API changes |
| `chore`, `docs`, `refactor`, `test`, `ci`, `build` | none | deps and tooling, documentation, internal restructuring, tests, CI, the build |

For example `feat: add singularTypes option to BuildSchemaConfig`, `fix: resolve MySQL enum handling for nullable columns`, `feat!: rename buildSchema return type to GeneratedData`, `chore: update drizzle-orm peer dep to 1.0`. Why `!` works, the release steps and an emergency release are in [`_agents/conventions.md`](_agents/conventions.md#commits).

## Pointers

- [`_agents/domain-model.md`](_agents/domain-model.md): the terms, the flow and the actors.
- [`_agents/conventions.md`](_agents/conventions.md): code, tests, commits, releases, the build and the patterns.
- [`_agents/peer-dependencies.md`](_agents/peer-dependencies.md): the peer ranges and the drizzle shapes behind them.
- [`_agents/coding-standards-todos.md`](_agents/coding-standards-todos.md): the correctness ledger.
- [`_agents/plans/upsert-and-nested-writes.md`](_agents/plans/upsert-and-nested-writes.md): a past design.
