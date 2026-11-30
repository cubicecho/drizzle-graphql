# Relations and N+1

How nested relations are loaded, when a relation field is non-null, and how to replace a relation's resolver without loading it twice.

- [How relations are loaded](#how-relations-are-loaded)
- [Relation nullability](#relation-nullability)
- [Overriding a relation's resolver without overfetching](#overriding-a-relations-resolver-without-overfetching)

## How relations are loaded

Generated schemas resolve nested relations without N+1 query explosions:

- **Queries** — root queries (`entities.queries.*`) eagerly load every requested
  relation in a single round-trip using Drizzle's relational query builder
  (`with:`), including nested relations and per-relation `where` / `orderBy` /
  `limit` / `offset` arguments.
- **Mutations (PostgreSQL & SQLite)** — after an insert, upsert, update or `updateMany`, if the selection set
  includes relation fields, the affected rows are re-fetched by primary key through one
  relational query so their relations are eagerly loaded (single- and composite-column
  primary keys are supported). `delete` and `restore` mutations keep using the
  request-scoped batch loader. MySQL mutations return only a success flag (no row
  payload), so this step does not apply there.
- **Custom schemas** — each relation field also has a standalone resolver, exported as
  `entities.fieldResolvers[TableName][relationName]`. When you wire generated types
  into your own schema and your root resolver does **not** pre-fetch relations, these
  resolvers batch all sibling loads of one GraphQL execution into a single `IN (…)` query,
  preventing N+1. Per-parent
  `limit` / `offset` on a to-many relation is applied across the whole batch using a
  `ROW_NUMBER() OVER (PARTITION BY …)` window function — still one query, not one per
  parent. A relation joined on several columns (`from: [a, b], to: [x, y]`) is batched,
  grouped and partitioned by all of them, matching the parents with
  `(a = … AND b = …) OR …` instead of `IN (…)`, nested as a balanced tree so a batch of
  thousands of parents stays within SQLite's expression-depth limit. A batch over 10,000 key
  parameters runs as several queries, each parent read whole by one of them. The parent's join values are bound as the
  column holds them, not in their GraphQL output form, so a relation joined on a timestamp,
  `date`, `bigint` or decimal column works on this path and in `<relation>Aggregate` too. A
  parent row this library remapped keeps its original values for that; a parent your own
  resolver built in GraphQL form (an ISO string for a timestamp, say) has them mapped back the
  way an input value would be, which cuts a `'string'`-mode microsecond timestamp to
  milliseconds — return the row as drizzle read it to keep the full precision.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { entities } = buildSchema(db);

// Keyed by the table's Drizzle schema key, then the relation's name.
export const usersPostsResolver = entities.fieldResolvers.users?.posts;
```

> Per-parent paginated relations (a to-many relation field with `limit` or `offset`)
> and the `distinct` argument rely on SQL window functions. These require **PostgreSQL**,
> **MySQL 8.0+**, or **SQLite 3.25+**. Everything else has no such requirement.

## Relation nullability

A **to-many** relation field is always `[Target!]!`. A **to-one** relation field is
nullable by default, but honors the relation's declared optionality: declaring
`optional: false` on a Drizzle `one` relation — the assertion that the related row always
exists, i.e. a `NOT NULL` foreign key — emits the field as `Target!`:

```ts
import { buildRelations, createRelationsHelper } from 'drizzle-orm';
import { posts, users } from './schema';

const r = createRelationsHelper({ users, posts });

export const relations = buildRelations(
  { users, posts },
  {
    posts: {
      // posts.author_id is NOT NULL → author: Users!
      author: r.one.users({ from: r.posts.authorId, to: r.users.id, optional: false }),
    },
  },
);
```

Only the explicit `optional: false` declaration is honored — required-ness is never
inferred from column nullability, since a `NOT NULL` `from` column does not guarantee a
related row exists when the constraint lives on the other side of the join. Note that on a
required relation, a `where` argument that filters out the related row (or a dangling
foreign key) resolves to `null` and therefore surfaces as a GraphQL non-null error.

## Overriding a relation's resolver without overfetching

By default the eager `with:` pre-fetch is driven purely by the GraphQL selection set:
any selected relation is fetched from the database, even if you intend to resolve it
yourself (from a cache, another service, a dataloader, …). To override a relation's
resolver, first opt it out of eager loading with `eagerLoadRelations` so the parent
query stops fetching it, then supply your resolver with
[`@graphql-tools/schema`](https://the-guild.dev/graphql/tools):

```ts
import { addResolversToSchema } from '@graphql-tools/schema';
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

type Context = { postsByAuthor: (id: number) => Promise<unknown[]> };

const { schema } = buildSchema(db, {
  // Exclude users.posts from the parent query's `with:` clause. Other relations keep eager-loading.
  eagerLoadRelations: (table, relation) => !(table === 'users' && relation === 'posts'),
});

export const finalSchema = addResolversToSchema({
  schema,
  resolvers: {
    Users: {
      posts: (parent: { id: number }, _args: unknown, context: Context) => context.postsByAuthor(parent.id),
    },
  },
});
```

`eagerLoadRelations` accepts:

- `true` (default) — eager-load every relation.
- `false` — never eager-load; every relation resolves lazily through its
  (request-batched) field resolver.
- `(tableName, relationName) => boolean` — decide per relation. Returning `false`
  excludes that relation from `with:` (and from the mutation eager re-fetch).

Opting a relation out does **not** remove its field — it keeps resolving lazily via the
request-scoped batch loader, so the field still works even before you override it — in a
mutation payload as well, where the write returns the join column the relation correlates on
even though the selection never named it. A
many-to-many (`.through()`) relation whose junction has a composite key cannot be loaded
lazily (`DRIZZLE_UNSUPPORTED_RELATION`); leave it eager-loaded. Table
and relation names are the Drizzle schema keys (`users`, `posts`), matching the keys
of `entities.fieldResolvers`.
