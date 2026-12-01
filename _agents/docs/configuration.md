# Configuration reference

Every key of the second argument to `buildSchema`, with its default and the page that explains it. The doc comments on `BuildSchemaConfig` in the package's `.d.ts` are the source of truth.

| Key | Default | What it does |
| --- | --- | --- |
| `mutations` | `true` | `false` omits the `Mutation` type entirely |
| `features` | see [Choosing what gets generated](generated-operations.md#choosing-what-gets-generated) | which operations are generated, per operation |
| `exclude` | none | [tables and columns left out](excluding.md) of the generated schema entirely, or [left out of the write inputs](excluding.md#columns-clients-may-read-but-not-write) |
| `fieldColumns` | none | [the columns a field you add](custom-resolvers.md#fields-you-add-to-a-generated-type) to a generated type reads from its row |
| `relationsDepthLimit` | unlimited | `0` generates no relation fields (a flat, columns-only schema); any other value behaves like the default |
| `prefixes` / `suffixes` / `typeNameMapper` | see [Naming](naming.md#prefixes-suffixes-and-your-own-mapper) | operation and type names |
| `typeNamePrefix` / `typeNameSuffix` / `derivedTypeNameMapper` | none | [names of the derived types](naming.md#renaming-the-derived-types) — filters, inputs, aggregates, shared inputs |
| `scalars` / `mapColumnType` | built-in detection | [override a column's GraphQL type](scalars.md#overriding-a-columns-scalar), by name or by rule |
| `enumNameMapper` | shared `<EnumName>Enum` per database enum | [names the enum a column maps to](enums.md) |
| `enumValueNameMapper` | the stored value | [names the enum's values](enums.md#enum-value-names); `'constant'` for CONSTANT_CASE |
| `describeColumn` / `describeTable` / `describeRelation` | none | [GraphQL descriptions](descriptions.md) |
| `deprecateColumn` | none | `@deprecated` on a column's output and optional input fields |
| `conflictDoNothing` | `false` | **Deprecated** — use [`onConflict: { action: NOTHING }`](upsert.md) per request. PostgreSQL and SQLite: `ON CONFLICT DO NOTHING` on every insert, which makes `create<Table>Single` nullable; ignored on MySQL |
| `complexity` | on | [cost hints](security.md#query-cost) in field extensions; `false` turns them off |
| `transactions` | `'none'` | `'auto'` wraps a multi-mutation request in one [transaction](transactions.md) |
| `limits` | unbounded | [default and maximum page size](limits.md), globally, per table, or for relation fields |
| `defaults` | none | [per-table default `orderBy`](pagination.md#default-ordering) for requests that omit one |
| `scope` | none | [row-level predicate](row-scoping.md) every read and write of a table is confined to |
| `contextValues` | none | [columns the server stamps from context](row-scoping.md#columns-the-server-owns) instead of accepting from the client |
| `softDelete` | none | [tables that mark rows deleted](soft-delete.md) instead of removing them |
| `onWrite` | none | [hook that runs inside the mutation's own transaction](write-hooks.md) |
| `onError` | replaces driver errors | [error handling](errors.md) hook — log, or surface a different error |
| `eagerLoadRelations` | `true` | [which relations are pre-fetched](relations.md#overriding-a-relations-resolver-without-overfetching) with the parent query |
