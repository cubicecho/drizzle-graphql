# Naming

How the generated types, fields and `entities` keys get their names, and the options that change them: `typeNameMapper`, `prefixes`, `suffixes`, `typeNamePrefix`, `typeNameSuffix` and `derivedTypeNameMapper`.

- [Types and fields](#types-and-fields)
- [Prefixes, suffixes and your own mapper](#prefixes-suffixes-and-your-own-mapper)
- [Renaming the derived types](#renaming-the-derived-types)

## Types and fields

By default every name comes from the table's key in the Drizzle schema: `tasks` gives type
`Tasks`, queries `tasks` / `tasksSingle`, mutations `createTasks` / `createTasksSingle`.
Most schemas use plural table keys and want singular type names, which is the preset:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, { typeNameMapper: 'singularize' });
```

`tasks` then gives type `Task`, queries `tasks` (list) and `task` (single), and each write
as a pair named the same way: `createTasks` / `createTask`, `updateTasks` / `updateTask`,
`deleteTasks` / `deleteTask` — plural for the form that operates on a set of rows, singular
for the one that operates on exactly one. Irregular
plurals go through `pluralize`, so `people` gives `Person` / `people` / `person` and
`addresses` gives `Address` rather than the `addresss` a naive suffix would produce. A table
key that is already singular is pluralized for the list side, and a capitalized key is
uncapitalized for the field side, so `tasks`, `task` and `Tasks` all land on the same names.

For anything else, pass your own function — it is asked per table and may return `undefined`
to leave that table with the default naming. The preset is exported as `singularizeMapper`
so it can be wrapped:

```ts
import { buildSchema, singularizeMapper } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  typeNameMapper: (table) => (table === 'auditLog' ? undefined : singularizeMapper(table)),
});
```

With a mapper in play the singular/plural forms are what keep the list and single fields
apart, so `suffixes` may be empty on both sides. Without one, they must still differ.

## Prefixes, suffixes and your own mapper

`prefixes` and `suffixes` rename operations without touching type names:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  prefixes: { insert: 'add', update: 'edit', delete: 'remove' }, // default: create / update / delete
  suffixes: { list: 'All', single: '' }, // default: '' / 'Single'
});
```

Both suffixes reach every operation that comes in a list/single pair, mutations included:
the config above gives `usersAll` / `users` on the query side and `addUsersAll` / `addUsers`,
`editUsersAll` / `editUsers`, `removeUsersAll` / `removeUsers` on the mutation side. The
variants that carry their own disambiguator — `usersAggregate`, `usersGroupBy`,
`updateUsersMany`, `updateUsersCount`, `deleteUsersCount` — take neither suffix.

The list and single suffixes cannot be identical unless a `typeNameMapper` is also given —
`users` and `usersSingle` would otherwise collapse onto one field name, and `buildSchema`
throws rather than generating a schema that silently drops one of them. With a mapper the
plural and singular nouns keep every pair apart on their own, so both suffixes may be empty
and no operation carries a `Single` at all. A table the mapper returns `undefined` for is
back on the default naming and still needs the suffixes to differ.

That check compares the configured suffixes, which is only part of what a name is made of.
Every generated root field is also registered by name, and a build that puts two operations
on one field name throws naming the field rather than dropping whichever registered first —
whatever combination of prefixes, suffixes and mapper produced it.

A `typeNameMapper` of your own returns both nouns for a table:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  typeNameMapper: (table) => (table === 'users' ? { singular: 'user', plural: 'users' } : undefined),
});
// type User; queries `users` / `user`; mutations `createUsers` / `createUser`,
// `updateUsers` / `updateUser`, `deleteUsers` / `deleteUser`
```

A table it returns `undefined` for keeps the default naming.

## Renaming the derived types

`typeNameMapper` names the table. Everything derived from it — `UsersFilters`, `UsersOrderBy`,
`CreateUsersInput`, `UsersAggregate`, and the shared inputs like `InnerOrder` and `StringFilter` —
follows the default template. Two schemas built from different databases therefore collide when
they are stitched into one gateway: both publish a `StringFilter`, and the two are not the same
type.

`typeNamePrefix` and `typeNameSuffix` move a whole build into its own namespace:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, { typeNamePrefix: 'Shop' });
// type ShopUsers; input ShopUsersFilters, ShopCreateUsersInput, ShopInnerOrder, ShopStringFilter…
```

The prefix must be a valid GraphQL name start (`/^[_A-Za-z][_0-9A-Za-z]*$/`) and the suffix a valid
continuation (`/^[_0-9A-Za-z]+$/`); anything else throws at build time rather than producing a
schema graphql-js will reject.

For control over one kind of type rather than all of them, `derivedTypeNameMapper` is asked for
every type the build constructs:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  typeNamePrefix: 'Shop',
  derivedTypeNameMapper: ({ kind, table }) => (kind === 'filter' && table ? `${table}Where` : undefined),
});
// input usersWhere; everything it declined keeps the prefix: ShopUsers, ShopUsersOrderBy…
```

`kind` is one of `object`, `filter`, `listRelationFilter`, `orderBy`, `createInput`, `updateInput`,
`updateManyInput`, `upsertInput`, `nestedWriteInput`, `fieldUpdateInput`, `aggregate`, `having`, `groupBy`,
`groupKeys`, `onConflict`, `uniqueKey`, `columnEnum`, `columnFilter` and `shared`. `table` is the
Drizzle schema key the type belongs to, where it belongs to one, and `operation` further identifies
it (the aggregate's `avg`, the column filter's `String`, the unique key's field name). An answer is
used **verbatim** — the prefix and suffix are the fallback, not a wrapper around it. Return
`undefined` to fall back.

Custom scalars (`BigInt`, `Decimal`, …), PostgreSQL enum types and `PgGeometryObject` keep their own
names under all three options: their definition does not vary between builds, so a gateway merges
them rather than colliding on them.

The [`resolveSelection` and `selectionToWith` helpers](custom-resolvers.md#resolvers-that-return-a-generated-type) match selections
against GraphQL type names, so an override in a renamed build passes the same three options back:

```ts
import { resolveSelection } from '@vantreeseba/drizzle-graphql';
import type { GraphQLResolveInfo } from 'graphql';
import { db } from './database';

export const allUsers = (_parent: unknown, _args: unknown, context: unknown, info: GraphQLResolveInfo) =>
  resolveSelection(info, { db, table: 'users', context, typeNamePrefix: 'Shop' });
```
