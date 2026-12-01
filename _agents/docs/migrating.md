# Migrating to 19

What changes for code written against version 18, and the column types to check when coming from an older major.

## Each schema keeps its own config

Every `buildSchema` call now owns its scalar overrides, enum naming, column exclusions and
`fieldUpdateOperations` state. Before 19 these were process-wide and reinstalled by each build,
so when two schemas were built over the same tables (a multi-tenant server, a test suite) the
earlier schema mapped request values by the *later* build's config: a column the later build
overrode or stopped overriding came back in the wrong form, and an atomic
`{ increment: 1 }` could stop being read as an operation. Each schema now behaves by its own
config however many are built after it. A single schema per process behaves exactly as
before, and the generated SDL is unchanged.

Two places had no build to read the config from, and change:

- **`extractFilters` and `extractOrderBy` called without a context**, and
  **`createRelationResolverFactory` without a filter context**, convert values by the
  built-in rules only. They used to apply the most recent build's scalar overrides. If a
  column's override scalar produces a value the built-in conversion would change, compile the
  `where` / `orderBy` through `resolveSelection` instead (it finds the build through the
  resolve info and applies its overrides), or convert the operand yourself.
- **`resolveSelection` / `selectionToWith` with a parsed selection tree**, over a database
  with several builds, now throw when any of those builds has scalar overrides, as they
  already did when one has row policies. Pass the resolver's `info`, which identifies the
  build.

## Import `GraphQLDateTime` and `GraphQLUUID` from this library

`DateTime` errors now carry a code, like every other error the library raises: a value the scalar
cannot output (an invalid `Date`, which is how a BC date, a year past 275760 or an infinity reads)
is `DRIZZLE_UNREPRESENTABLE_VALUE`, and an argument it cannot parse, as a literal or a variable, is
`DRIZZLE_INVALID_INPUT_VALUE`. `UUID` errors are coded the same way. The messages, coercion and
printed SDL are unchanged.

To code them, the exported `GraphQLDateTime` and `GraphQLUUID` are now the library's own copies of
`graphql-scalars`' scalars rather than those scalars themselves. A schema you compose by hand
around `entities` that also uses `graphql-scalars`' `GraphQLDateTime` (or `GraphQLUUID`)
therefore holds two types named `DateTime` (or `UUID`), and graphql refuses it with `Schema must
contain uniquely named types but contains multiple types named "DateTime"`. Import them from here
instead:

```diff
-import { GraphQLDateTime, GraphQLUUID } from 'graphql-scalars'
+import { GraphQLDateTime, GraphQLUUID } from '@vantreeseba/drizzle-graphql'
```

The same goes for a schema stitched or merged with the generated one. A
[`scalars` / `mapColumnType` override](scalars.md#overriding-a-columns-scalar) naming `graphql-scalars`'
`GraphQLDateTime` or `GraphQLUUID` keeps working unchanged: it is swapped for the library's instance. `buildSchema`
cannot see what you compose afterwards, so the duplicate is only reported by graphql when that
schema is built.

## `limits.tables` names are checked

A `limits.tables` key that is not a table in the schema now fails the build, as an unknown name
in `scope`, `softDelete`, `onWrite` or `exclude` already did. Before, a misspelled key (say
`limits.tables.Post` for `Posts`) was silently ignored and that table stayed on the global policy.
Fix the key to the table's schema key.

## Coming from an older major

Check these in client documents and generated client code. The [changelog](https://github.com/cubicecho/drizzle-graphql/blob/main/CHANGELOG.md) says which release changed each.

| Column or type | Was | Is |
| --- | --- | --- |
| `date`, either mode, every dialect | `Date`, `DateTime`, `JSON` or `String`, depending on mode, dialect and position | `Date` with `DateFilter` in every position, as `YYYY-MM-DD`. A datetime string is rejected |
| MySQL `timestamp` / `datetime` | `JSON` (`mode: 'date'`) or `String` | `DateTime` with `DateTimeFilter`, as ISO-8601 |
| SQLite `integer({ mode: 'timestamp' })` / `'timestamp_ms'` | `JSON` | `DateTime` with `DateTimeFilter` |
| SQLite `integer()` in number mode | `Int` | `Float`. A variable typed `Int` is an error in its place |
| SQLite `blob({ mode: 'buffer' })` | `JSON` | `[Int!]` |
| MySQL `int({ unsigned: true })`, `serial()` | `Int` | `Float` |
| PostgreSQL and MySQL `bigint({ mode: 'string' })` | `String` | `BigInt` with `BigIntFilter`, no `like` |
| PostgreSQL array column, output | `[T!]` | `[T]`. Inputs and filters keep non-null elements |
| Column of a declared database enum | `<Table><Column>Enum` | one `<EnumName>Enum` per database enum |
| `BooleanFilter`, `*EnumFilter`, `DateTimeFilter` | every string operator | [the operators that fit the type](filtering.md#which-operators-a-column-gets) |
| SQLite `like`, `startsWith`, `endsWith`, `contains` | case-insensitive | case-sensitive |

To keep the old per-column enum names, return them from `enumNameMapper`:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  enumNameMapper: ({ tableName, columnName }) =>
    `${tableName}${columnName.charAt(0).toUpperCase()}${columnName.slice(1)}Enum`,
});
```
