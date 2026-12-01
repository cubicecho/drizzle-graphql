# Custom resolvers and middleware

Write your own resolver that returns a generated type with `resolveSelection` and `selectionToWith`, load the columns a field you add reads with `fieldColumns`, and identify generated fields from middleware with `drizzleExtension` and `identifyRows`.

- [Resolvers that return a generated type](#resolvers-that-return-a-generated-type)
- [Fields you add to a generated type](#fields-you-add-to-a-generated-type)
- [Identifying generated fields](#identifying-generated-fields)

## Resolvers that return a generated type

When you replace or wrap a generated resolver — to add a permission check that needs the
row, to run a write inside your own transaction, to enforce a rule the schema cannot
express — you become responsible for returning a row shaped like the type you replaced.
That means translating the GraphQL selection set into the relational query builder's
`with:` tree: relation field resolvers only fill in relations the parent did not already
provide.

Two exports do that for you:

```ts
import { resolveSelection, selectionToWith } from '@vantreeseba/drizzle-graphql';
import type { GraphQLResolveInfo } from 'graphql';
import { db } from './database';

type Context = { userId: number };

// The whole read: selected columns, relation arguments, eager loading, cursor
// pagination, and the transport remapping of the result, against any executor.
export const me = async (_parent: unknown, _args: unknown, context: Context, info: GraphQLResolveInfo) =>
  db.transaction((tx) =>
    resolveSelection(info, {
      db,
      table: 'users',
      context, // the resolver's context: required when the build configures `scope`
      single: true,
      where: { id: { eq: context.userId } },
      executor: tx, // defaults to `db`; pass a transaction to see its own writes
    }),
  );

// Or just the `with:` tree, if you are building the query yourself.
export const meByHand = async (_parent: unknown, _args: unknown, context: Context, info: GraphQLResolveInfo) =>
  db.query.users.findFirst({
    where: { id: context.userId },
    with: selectionToWith(info, { db, table: 'users', context }),
  });
```

`selectionToWith` resolves fragments and inline fragments against `info.fragments`,
intersects the selection against the relations config (so scalars and any fields you added
yourself drop out instead of becoming invalid `with:` keys), follows aliases back to the
relation they select, compiles each relation's `where` / `orderBy` / `limit` / `offset`
into its nested entry, and leaves `<relation>Aggregate` selections out — they are not
`with:` entries. It returns `undefined` when the selection asks for no relations.

`resolveSelection` additionally accepts `single`, `orderBy`, `limit`, `offset`, `after` and
`deleted`, and returns the rows already remapped to their GraphQL transport forms.

Both apply the build's row policies the way the generated fields do, so an override is not a
way around them. `resolveSelection` scopes and soft-delete-filters the root table, applies the
table's `limits` and `defaults.orderBy` to the root list, and applies all four to every nested
relation. `selectionToWith` applies them to the nested relations in the tree it returns. The
root query you run with it is yours to scope.

They find the build through the resolve info: the field's return type, the root table's type in
the executing schema, or the parent type, whichever the build generated. That works for a schema
assembled from `entities.types`, and for one a tool such as `mapSchema` rebuilt, because the
build is found through each type's `extensions.drizzle`. Two things follow:

- **Pass `context`.** Scope hooks take the request context, which resolve info does not
  carry. When the build configures `scope`, a call without `context` throws instead of
  reading unscoped. Soft delete, limits and default ordering need no context.
- **Pass `info`, not a parsed tree, when one database has several builds.** A parsed
  selection tree carries no type to find the build by. Over a database with exactly one
  build, that build's policies and scalar overrides apply. With several builds, the call
  throws if any of them has policies or scalar overrides, since picking one could apply the
  wrong ones.

Both take the naming options the build used — `typeNameMapper`, `derivedTypeNameMapper`,
`typeNamePrefix` and `typeNameSuffix`. The translation matches selections against the
published GraphQL type names, so a build that renames its types has to say so here too. If
the build used `typeNameMapper: 'singularize'`, pass the exported `singularizeMapper`.

## Fields you add to a generated type

A field you add to a generated object type (with `extendSchema`, `addResolversToSchema` or
`mapSchema`) is resolved from the row the generated read returned, and that read selects only
the columns the query names. A `Posts.label` built from `content` would get no `content` from
`{ posts { id label } }`. `fieldColumns` names the columns each added field reads, keyed by
the table's Drizzle schema key and then the field's name:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { extendSchema, type GraphQLObjectType, parse } from 'graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  fieldColumns: { posts: { label: ['content'] } },
});

export const extended = extendSchema(schema, parse('extend type Posts { label: String }'));
const posts = extended.getType('Posts') as GraphQLObjectType;
posts.getFields().label!.resolve = (post) => `post: ${post.content}`;
```

Whenever a query selects the field, every generated read of the table selects those columns as
well: root lists and single rows, relation fields and mutation results. GraphQL returns only what
the query asked for, so they never reach the response. A table or column that doesn't
exist throws at build time, and so does a field named like one of the table's columns, which
selects itself already. The field's own name isn't checked: you add it after the build.

## Identifying generated fields

Every generated field and object type publishes what it is under `extensions.drizzle`, so
wrappers — `graphql-middleware`, envelop, `graphql-shield`, an audit log, a cache
invalidator — can ask the schema instead of parsing field names. Names are configurable
(`prefixes`, `suffixes`, `typeNameMapper`), which makes name parsing ambiguous by
construction; this is not.

```ts
import { drizzleExtension } from '@vantreeseba/drizzle-graphql';
import type { GraphQLResolveInfo } from 'graphql';

export async function audit(args: Record<string, unknown>, info: GraphQLResolveInfo) {
  const meta = drizzleExtension(info.parentType.getFields()[info.fieldName]);
  // {
  //   table: 'users',        // the Drizzle schema key
  //   kind: 'mutation',      // 'query' | 'mutation' | 'relation' | 'aggregate' | 'type'
  //   operation: 'update',   // 'select' | 'insert' | 'update' | 'updateMany' | 'upsert'
  //                          // | 'delete' | 'restore' | 'aggregate' | 'groupBy'
  //                          // | 'relation' | 'relationAggregate'
  //   single: true,          // one row, or a list
  //   targetArg: 'where',    // 'where' | 'values' | 'updates': where the rows live
  //   primaryKey: ['id'],    // key columns of `table`, in schema order
  // }

  if (meta?.kind === 'mutation') {
    console.info(meta.table, meta.operation, meta.targetArg && args[meta.targetArg]);
  }
}
```

`drizzleExtension` returns `undefined` for anything this library did not generate, which is
the check to make before treating a field as one of ours. Relation fields (and
`<relation>Aggregate` fields) additionally carry `relation` and `parentTable`, with `table`
naming the relation's **target** — so the `posts` field of `Users` reads as
`{ table: 'posts', parentTable: 'users', relation: 'posts' }`. Object types carry
`{ table, kind: 'type', primaryKey }`, which is what a stitching layer needs to map a type
back to its source. The [count mutations](generated-operations.md#row-counts-instead-of-rows) carry their plural
write's `operation` plus `count: true` — they write the same rows but resolve to an `Int!`, so
a wrapper that reads the result as rows should check `count` first.

Because the row identity of a mutation lives in a different argument for every operation,
`identifyRows` reads whichever one applies and hands back primary-key values:

```ts
import { identifyRows } from '@vantreeseba/drizzle-graphql';
import type { GraphQLResolveInfo } from 'graphql';

export async function afterWrite(
  args: Record<string, unknown>,
  info: GraphQLResolveInfo,
  invalidate: (table: string, rows: Record<string, unknown>[]) => Promise<void>,
) {
  const target = identifyRows(info.parentType.getFields()[info.fieldName], args);
  // { table: 'users', primaryKey: ['id'], rows: [{ id: 3 }], complete: true }

  if (target?.complete) await invalidate(target.table, target.rows);
}
```

It understands `values` (one object or a list), `where` (`eq` for one row, `inArray` for
many, an equality on every column of a composite key), and the per-entry `where` inside a
batch update's `updates`. Check `complete` before treating `rows` as the affected set: it
is `false` when the arguments do not pin the rows down — an insert whose key the database
generates, a filter on something other than the primary key, a key operand that is `null`
(which filters nothing, so the write reaches every row), a second operator beside a key
column's `eq`, an unbounded update, a
table with no primary key at all, or an upsert whose `onConflict` targets another unique key
or can skip a conflicting row (`action: NOTHING`, a `where`). On MySQL, where an upsert has
no `target` and conflicts on whichever unique key it hits, `complete` assumes the primary
key: do not rely on it for a table with other unique keys.

> `extensions.drizzle` is stable API. The point of publishing it is that consumers stop
> parsing names, which only holds if the shape does not move: fields are added to it, never
> removed or repurposed.
