# Generated operations

Which queries and mutations each table gets, how `features` turns them on and off for the whole build or per table, the single-row and count mutations, and what each mutation returns.

- [What each table gets](#what-each-table-gets)
- [Choosing what gets generated](#choosing-what-gets-generated)
- [Per-table operations](#per-table-operations)
- [Single-row update and delete](#single-row-update-and-delete)
- [Mutation return shapes](#mutation-return-shapes)
- [Row counts instead of rows](#row-counts-instead-of-rows)

## What each table gets

For a table whose Drizzle schema key is `users`, under the default [naming](naming.md):

| Field | Arguments | Returns |
| --- | --- | --- |
| `users` | `where`, `orderBy`, `limit`, `offset`, `after`, `distinct` | `[Users!]!` |
| `usersSingle` | `where`, `orderBy`, `offset` | `Users` |
| `usersAggregate` | `where` | `UsersAggregate!` |
| `usersGroupBy` | `groupBy`, `where`, `having` | `[UsersGroupBy!]!` |
| `createUsers` / `createUsersSingle` | `values` | `[Users!]!` / `Users!` |
| `updateUsers` | `set`, `where` | `[Users!]!` |
| `updateUsersSingle` | `set`, `where` (required) | `Users` |
| `updateUsersMany` | `updates: [{ set, where }]` | `[Users]!` |
| `deleteUsers` / `deleteUsersSingle` | `where` (required on `Single`) | `[Users!]!` / `Users` |
| `upsertUsers` / `upsertUsersSingle`, with `features.upsert` | `values`, `onConflict` | `[Users!]!` / `Users` |
| `updateUsersCount` / `deleteUsersCount`, with `features.countMutations` | as `updateUsers` / `deleteUsers` | `Int!` |
| `restoreUsers` / `restoreUsersSingle`, with [`softDelete`](soft-delete.md) | `where` (required on `Single`) | `[Users!]!` / `Users` |

MySQL has no `RETURNING`, so its mutations return `MutationReturn { isSuccess }` and no rows.
The count mutations return their `Int!` there too.

## Choosing what gets generated

Every generated operation is on by default. `features` turns individual ones off, which
keeps them out of the schema, out of `entities`, and out of the type map — a schema for a
read-only API, or one that never exposes aggregates, does not pay for types nobody can
reach:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  features: {
    aggregates: false, // <plural>Aggregate root queries
    groupBy: false, // <plural>GroupBy root queries
    relationAggregates: false, // <relation>Aggregate fields on object types
    distinct: false, // the `distinct` argument on list queries
    insert: false, // create<Table> / create<Table>Single mutations
    update: false, // update<Table> / update<Table>Single mutations (and restore<Table>)
    updateMany: false, // update<Table>Many batch mutation (needs `update`)
    delete: false, // delete<Table> / delete<Table>Single mutations
    upsert: true, // upsert<Table> / upsert<Table>Single mutations (off by default)
    nestedWrites: true, // relation fields on the create/update inputs (off by default; or a per-relation predicate)
    fieldUpdateOperations: true, // increment/push operations on the update input (off by default)
    countMutations: true, // update<Table>Count / delete<Table>Count mutations (off by default)
    requireWhere: true, // require a `where` on plural update/delete/updateMany (off by default)
    uniqueKeyFilters: true, // a `where` field per compound unique constraint (off by default)
  },
});
```

- Any flag left out keeps its default of `true`, so `{ features: { delete: false } }`
  changes nothing else
- `upsert`, `nestedWrites`, `fieldUpdateOperations`, `countMutations`, `requireWhere` and
  `uniqueKeyFilters` are the exceptions: they default to `false`, so they only exist if you
  ask for them
- `groupBy` needs `aggregates`: it reuses those output types, so turning `aggregates` off
  turns the group-by queries off with it
- Turning off `insert` or `update` also drops the input type that only that mutation
  used (`Create<Type>Input` / `Update<Type>Input`)
- A soft-deleting table's `restore` mutations follow `update`, since a restore is an
  `UPDATE` of the marker column: turning `update` off drops them, while `delete` keeps
  soft-deleting
- Turning off every mutation feature omits the `Mutation` type entirely, the same as
  `mutations: false`
- List and single queries are always generated, so `Query` is never empty

## Per-table operations

The choice is rarely build-wide: a schema usually has a handful of tables that must not be
deleted through the API, a handful whose writes belong to a hand-written resolver that
enforces something, and a majority that want everything. Any flag can be a predicate
instead of a boolean, asked once per table with the table's key in the Drizzle schema:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const ownedByCustomResolver = new Set(['orders']);

export const { schema } = buildSchema(db, {
  features: {
    delete: (table) => table !== 'auditLog',
    update: (table) => !ownedByCustomResolver.has(table),
    upsert: (table) => table === 'settings',
  },
});
```

- The table is still fully readable — this decides which operations it offers, not whether
  it is in the schema at all. For that, use [`exclude`](excluding.md)
- `nestedWrites` is the one flag whose predicate is not per table: a nested write reaches
  a second table by definition, so it is asked per relation input instead. What it offers
  on each relation still follows the *target* table's flags — see
  [Nested writes](nested-writes.md) and [Choosing per relation](nested-writes.md#choosing-per-relation)
- `Mutation` is omitted when *no* table generates a mutation, and kept when one still does
- Some operations are built out of others, and the generator knows which. A table that
  asks for `upsert` while its `insert` or `update` is off — an upsert is a second write
  path past the operation you turned off — warns on the console at build time, naming the
  tables, rather than leaving that to be discovered later. So does asking for `updateMany`
  without `update`, `groupBy` without `aggregates`, or `countMutations` with neither plural
  write. `nestedWrites` notes the nested inputs it left out because their table's write is off

## Single-row update and delete

Alongside the plural `update<Table>` / `delete<Table>` mutations, every table gets an
`update<Table>Single` / `delete<Table>Single` variant that targets exactly one row. (Under a
[`typeNameMapper`](naming.md#prefixes-suffixes-and-your-own-mapper) the pair is separated by the noun instead — `updateUsers` /
`updateUser` — and there is no `Single`.)

```graphql
mutation {
    updateUsersSingle(where: { id: { eq: 1 } }, set: { name: "Dan" }) {
        id
        name
    }
}
```

- `where` is **non-null** and must contain at least one filter — `where: {}` is rejected at
  resolve time, so a Single write can never become an unbounded one
- The return type is the single (nullable) row type, not a list: the affected row comes back
  directly, and **no match returns `null`** instead of an empty list
- If `where` matches **more than one row**, the mutation throws a `GraphQLError` and writes
  nothing — the match is checked (`LIMIT 2`) before the write runs
- **MySQL** cannot return the affected row (no `RETURNING`), so its Single variants keep the
  single-match and non-empty-`where` guarantees but return `MutationReturn` like every other
  MySQL mutation
- The variants are generated under `features.update` / `features.delete`, share the plural
  mutations' input types, and appear in `entities.mutations` for custom schemas

## Mutation return shapes

Every mutation that returns rows returns them non-null, with two exceptions:

| Mutation | Returns | Why |
| --- | --- | --- |
| `create<Table>Single` | `Table!`, or `Table` under `conflictDoNothing` | An insert of one row returns that row. It can only fail to produce one when the `conflictDoNothing` build option swallows a conflict, so it is nullable exactly when that option is set |
| `update<Table>Many` | `[Table]!` | Each entry's updated rows **in entry order**. An entry whose `where` matched nothing contributes `null` in its slot, so the response lines up with the request positionally — the nullable element is the whole point |
| everything else | `[Table!]!` / `Table!` / `Table` | — |

The plural mutations still accept a missing `where` (a full-table write) by default. To rule
that out, `features: { requireWhere: true }` makes `where` non-null on
`update<Table>` / `delete<Table>` and rejects a `where` with no filters (or only filters that
match every row, such as `notInArray: []`), exactly like the
Single variants. It also covers `update<Table>Many`: an entry without a `where`, or with one
that has no filters, rejects the whole batch with `DRIZZLE_WHERE_REQUIRED` before any entry
runs. It defaults to `false`.

## Row counts instead of rows

The plural `update<Table>` / `delete<Table>` mutations always `RETURNING *`, which is wasted
work — and wasted bandwidth — when a client only wants to know how many rows were touched.
`features.countMutations` adds a count-returning variant of each:

```graphql
mutation {
    deletePostsCount(where: { status: { eq: "spam" } })
    updatePostsCount(where: { draft: { eq: true } }, set: { draft: false })
}
```

- Both return `Int!` — the number of rows the write affected — and add no new output type
  to the schema
- Arguments are exactly the plural mutation's, so a client swaps one field name for the
  other; `features.requireWhere` applies to them the same way, and on a soft-deleting
  table that opted into `hardDelete` the delete takes `hard` too
- They follow the feature switch of the write they mirror: `update<Table>Count` needs
  `features.update`, `delete<Table>Count` needs `features.delete`
- They obey the same row policies as the plural write — only the answer differs:
  - [`scope`](row-scoping.md) is ANDed into the `where`, so they reach,
  and count, only in-scope rows
  - on a [soft-deleting](soft-delete.md) table `delete<Table>Count` marks the rows rather
  than removing them, and neither mutation reaches a row that is already marked
  - a [`contextValues`](row-scoping.md) column is never reassigned by the
  update
  - [`onWrite`](write-hooks.md) hooks run `before` and `after`, in a transaction, with the
  plural write's payload (`operation: 'update'` / `'delete'`, `single: false`). An
  `after` hook is handed rows, so a table with one gives up the returnless write: the
  statement `RETURNING`s the hook's `columns`, or just the primary key when it names
  none (every column, on a table without a key), and the count is the number of rows
  returned. Without an `after` hook there is no `RETURNING` at all. On MySQL the hook
  gets `rows: []`, as it does on every MySQL mutation
- Their [`extensions.drizzle`](custom-resolvers.md#identifying-generated-fields) is the plural write's
  (`operation: 'update'` / `'delete'`, `targetArg: 'where'`) plus `count: true`, so a
  wrapper that gates writes on `operation` covers them too
- **MySQL** gets them too, and they are arguably most useful there: MySQL's other mutations
  return only `MutationReturn { isSuccess }`, so a row count is strictly more information
- `update<Table>Count` **rejects** nested writes with a `GraphQLError` — a nested write
  needs the parent rows this mutation deliberately does not read back. Use the plural
  mutation for those
- The count is read from whichever field the driver reports it in (`rowCount`,
  `affectedRows`, `rowsAffected`, `changes`, `count`); a driver that reports none is a
  `GraphQLError` rather than a silent `0`
