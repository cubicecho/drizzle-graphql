# Common mistakes

Mistakes an application makes with this library, most of which raise no error, each with what happens and the fix.

- [Leaving a table out of the relations config](#leaving-a-table-out-of-the-relations-config)
- [Passing schema to drizzle instead of relations](#passing-schema-to-drizzle-instead-of-relations)
- [Using names from the upstream drizzle-graphql](#using-names-from-the-upstream-drizzle-graphql)
- [Naming tables by anything but the Drizzle schema key](#naming-tables-by-anything-but-the-drizzle-schema-key)
- [Sending null as a filter operand](#sending-null-as-a-filter-operand)
- [Leaving where off a plural update or delete](#leaving-where-off-a-plural-update-or-delete)
- [Reading null in a write as write null](#reading-null-in-a-write-as-write-null)
- [Serving lists with no limit](#serving-lists-with-no-limit)
- [Bounding depth with relationsDepthLimit](#bounding-depth-with-relationsdepthlimit)
- [Expecting scope to refuse, or to cover inserts](#expecting-scope-to-refuse-or-to-cover-inserts)
- [Building a scope predicate from the imported table](#building-a-scope-predicate-from-the-imported-table)
- [Hiding a column with a permission rule](#hiding-a-column-with-a-permission-rule)
- [Treating a cursor as opaque](#treating-a-cursor-as-opaque)
- [Expecting several mutations to be atomic](#expecting-several-mutations-to-be-atomic)
- [Sending a side effect from an after hook](#sending-a-side-effect-from-an-after-hook)
- [Reading a column the client did not select in a hook](#reading-a-column-the-client-did-not-select-in-a-hook)
- [Declaring optional: false on a relation that can dangle](#declaring-optional-false-on-a-relation-that-can-dangle)
- [Renaming types and not telling resolveSelection](#renaming-types-and-not-telling-resolveselection)
- [Using extractFilters on a whole where argument](#using-extractfilters-on-a-whole-where-argument)
- [Using the graphql-scalars DateTime in a composed schema](#using-the-graphql-scalars-datetime-in-a-composed-schema)
- [Using conflictDoNothing](#using-conflictdonothing)
- [Expecting rows from a MySQL mutation](#expecting-rows-from-a-mysql-mutation)
- [Expecting a SQLite filter to ignore case](#expecting-a-sqlite-filter-to-ignore-case)

## Leaving a table out of the relations config

The tables are read from the `relations` given to `drizzle()`. A table missing there is silently absent from the GraphQL schema; the build fails only when there is none at all. List every table in the first argument, even one with no relations.

```ts
import { buildRelations } from 'drizzle-orm';
import { auditLog, posts, users } from './schema';

export const relations = buildRelations({ users, posts, auditLog }, {});
```

## Passing schema to drizzle instead of relations

`drizzle({ client, schema })` compiles and `buildSchema` then throws `Schema not found in drizzle instance`. Drizzle 1.0 takes `relations`.

```ts
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { relations } from './schema';

export const db = drizzle({ client: new PGlite(), relations });
```

## Using names from the upstream drizzle-graphql

This package has one object type per table and its own mutation names. `insertIntoUsers`, `deleteFromUsers`, `UsersItem` and `UsersSelectItem` do not exist: they are `createUsers`, `deleteUsers` and `Users`. The table is in [generated operations](generated-operations.md#what-each-table-gets).

## Naming tables by anything but the Drizzle schema key

Every option that names a table or column takes the property name in your schema object (`users`, `createdAt`), not the database name (`created_at`) or the GraphQL name (`Users`). `exclude`, `scope`, `contextValues`, `softDelete`, `limits`, `defaults` and `onWrite` throw on an unknown name. `scalars`, the `features` predicates, `eagerLoadRelations` and the `describe*` hooks are not checked: a wrong name there does nothing.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

// Not 'Users': that is the GraphQL type.
export const { schema } = buildSchema(db, { features: { delete: (table) => table !== 'users' } });
```

## Sending null as a filter operand

An operand of `null` leaves its operator out, so `where: { id: { eq: $id } }` with a null or missing `$id` matches **every row**, in a plural update or delete too. Use `isNull` to match nulls, make the variable non-null, and turn on `requireWhere`, which rejects a filter that matches everything.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, { features: { requireWhere: true } });
```

## Leaving where off a plural update or delete

`updateUsers` and `deleteUsers` with no `where` write the whole table. `requireWhere` (above) makes it non-null. The `Single` forms always need one, and write nothing when it matches two rows.

## Reading null in a write as write null

In a **create** or **upsert**, an explicit `null` for a NOT NULL column means "use the default", so `id: $id` with a null variable inserts a new row. In an **update**, it is an error (`DRIZZLE_NOT_NULL`) and nothing is written. Leave the field out to keep a column as it is. See [errors](errors.md#null-and-generated-columns-in-a-write).

## Serving lists with no limit

A list query or to-many relation field with no `limit` returns every row. The `complexity` hints only price it, and only once a complexity rule is installed.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, { limits: { defaultLimit: 25, maxLimit: 100 } });
```

## Bounding depth with relationsDepthLimit

Any positive value gives exactly the unlimited schema, since a deeper level is the same types again. Only `0` changes anything: it removes every relation field. Bound depth [in front of the schema](security.md#depth).

## Expecting scope to refuse, or to cover inserts

`scope` filters. An out-of-scope update or delete matches nothing and returns `[]` with no error, and a plain insert is not checked: a client can create a row in another tenant. Pair it with `contextValues`, which stamps the column and removes it from the inputs.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { eq } from 'drizzle-orm';
import { db } from './database';

export const { schema } = buildSchema(db, {
  scope: { posts: (ctx, table) => eq(table.orgId, ctx.orgId) },
  contextValues: { posts: { orgId: (ctx) => ctx.orgId } },
});
```

## Building a scope predicate from the imported table

Reads run against an aliased copy of the table. A predicate that names the imported `posts` refers to a table the query does not have, and the read fails with `Internal server error`. Build it from the `table` argument, as above, or return a filter object.

## Hiding a column with a permission rule

A rule that denies the field leaves the column filterable and sortable, so `where: { keyHash: { eq: "…" } }` still confirms a value. [`exclude`](excluding.md) removes it from every surface.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, { exclude: { columns: { apiKeys: ['keyHash'] } } });
```

## Treating a cursor as opaque

A cursor is base64url JSON of the row's ordering values and its primary key, even when the key is excluded. A client can decode it. Wrap it in a token of your own if those values are private.

## Expecting several mutations to be atomic

Each mutation field commits on its own, so a failure in the second leaves the first in place.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, { transactions: 'auto' });
```

## Sending a side effect from an after hook

An `after` hook runs before the commit, and a later failure rolls the write back with the email already sent. Queue it with `onCommit`, or write an [outbox row](write-hooks.md#side-effects-outside-the-database) through `tx`.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const notify = async (ids: number[]) => console.info('created', ids);

export const { schema } = buildSchema(db, {
  onWrite: {
    posts: {
      insert: {
        after: ({ rows, onCommit }) => onCommit(() => notify(rows.map((row) => row.id))),
        columns: ['id'],
      },
    },
  },
});
```

## Reading a column the client did not select in a hook

`rows` holds the columns the mutation selected, so `row.id` is `undefined` for `updateUsers(…) { name }`. Name what the hook reads in `columns`, as above.

## Declaring optional: false on a relation that can dangle

The field becomes `Target!`. A dangling key, or a `where` that filters the row out, then fails with `Cannot return null for non-nullable field`. Declare it only where the foreign key is `NOT NULL` and enforced. Nullability is never inferred from the column.

## Renaming types and not telling resolveSelection

`resolveSelection` and `selectionToWith` match the selection against GraphQL type names. In a build with `typeNameMapper`, `typeNamePrefix`, `typeNameSuffix` or `derivedTypeNameMapper`, a call without the same options does not find the selected fields and fails. For `'singularize'`, pass the exported function.

```ts
import { resolveSelection, singularizeMapper } from '@vantreeseba/drizzle-graphql';
import type { GraphQLResolveInfo } from 'graphql';
import { db } from './database';

export const users = (_parent: unknown, _args: unknown, context: unknown, info: GraphQLResolveInfo) =>
  resolveSelection(info, { db, table: 'users', context, typeNameMapper: singularizeMapper });
```

## Using extractFilters on a whole where argument

Called without a filter context it throws on a relation filter and ignores the build's scalar overrides. Pass the `where` to `resolveSelection` instead, as [composing schemas](composing-schemas.md) does.

## Using the graphql-scalars DateTime in a composed schema

`DateTime` and `UUID` here are separate instances with coded errors. A schema holding both fails with `Schema must contain uniquely named types but contains multiple types named "DateTime"`.

```ts
import { GraphQLDateTime, GraphQLUUID } from '@vantreeseba/drizzle-graphql';
import type { GraphQLFieldConfig } from 'graphql';

export const now: GraphQLFieldConfig<unknown, unknown> = { type: GraphQLDateTime, resolve: () => new Date() };
export const requestId: GraphQLFieldConfig<unknown, unknown> = { type: GraphQLUUID };
```

## Using conflictDoNothing

It is deprecated and build-wide: a swallowed insert returns `null` with no reason, and MySQL ignores it. Turn on `features.upsert` and send `onConflict: { action: NOTHING }` on the request that wants it.

```graphql
mutation {
  upsertUsersSingle(values: { id: 1, name: "Dan" }, onConflict: { action: NOTHING }) {
    id
  }
}
```

## Expecting rows from a MySQL mutation

MySQL mutations return `{ isSuccess }`, `onWrite` gets `rows: []`, and the upsert's conflict branch takes no `scope`. `features.countMutations` gives a row count there.

## Expecting a SQLite filter to ignore case

`like`, `startsWith`, `endsWith` and `contains` compile to `GLOB` and are case-sensitive, as on PostgreSQL. Use `iContains` and the other `i`-prefixed operators, or `insensitive: true`. On MySQL the column's collation decides.
