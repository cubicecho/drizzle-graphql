# Row scoping and multi-tenancy

`scope` confines every read and write of a table to a predicate built from the request context, and `contextValues` has the server supply a column instead of the client.

- [Columns the server owns](#columns-the-server-owns)

`scope` attaches a predicate, derived from the request context, to every read and write of a
table:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { eq } from 'drizzle-orm';
import { db } from './database';

export const { schema } = buildSchema(db, {
  scope: {
    posts: (ctx, table) => eq(table.orgId, ctx.orgId),
    // A filter object works too, in the same shape as the generated `where` argument:
    comments: (ctx) => ({ post: { orgId: { eq: ctx.orgId } } }),
  },
});
```

Keyed by the **Drizzle schema key**. `ctx` is your GraphQL context value; `table` is the table
the current statement runs against — for a relational read that is Drizzle's *aliased* copy, so
always build the predicate from that argument rather than from the imported table object.

The predicate is ANDed on **last**, after whatever the client sent, so a client filter can only
narrow the scope, never widen it. It reaches every path that touches the table:

| Path | Effect |
| --- | --- |
| `posts`, `postsSingle` | out-of-scope rows are not returned |
| `postsAggregate`, `postsGroupBy` | counted over in-scope rows only |
| `user.posts`, `user.postsAggregate` | scoped on both the batched and the eager (`with:`) path |
| cursor pages | the keyset page is taken within the scope |
| relation filters — `users(where: { posts: { some: … } })`, `none`, `every`, to-one, `.through()` | only in-scope posts can match, block `none` or fail `every` — on reads, aggregates, `groupBy`, and the `where` of updates and deletes |
| `orderBy` through a to-one — `comments(orderBy: { post: { title: … } })` | an out-of-scope post sorts as `NULL` |
| `updatePosts`, `updatePostsMany`, `deletePosts` | an out-of-scope row is simply not matched |
| `upsertPosts` (conflict branch) | a conflicting row outside the scope is left alone, not taken over |
| nested `connect` / `disconnect` / `set` | only in-scope rows can be attached or detached; a many-to-many `set` keeps the links to out-of-scope rows |

Two things it deliberately does not do:

- **It does not refuse.** A scoped `deletePosts(where: { id: { eq: 4 } })` on another
  tenant's row returns `[]`, the same answer as a row that does not exist. Telling the caller
  "that row exists but is not yours" is the leak the scope is there to close.
- **It does not apply to a plain insert.** There is no existing row to filter. `contextValues`
  is the write-side half.

A relation filter or an ordering through a relation sees exactly the rows the relation field
would return. Through a `.through()` relation, the junction table's own `scope` and soft delete
apply as well — to the relation field, its `<relation>Aggregate` and a relation filter alike,
so a link row the caller cannot read links nothing on any of them (see
[junction rows](soft-delete.md#junction-rows)). A scope that returns a filter object is the server's own predicate, so the
relations it reaches through are read without their targets' scopes.

Returning `undefined` means *no restriction for this context*, so one hook can let an
administrator through:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { eq } from 'drizzle-orm';
import { db } from './database';

export const { schema } = buildSchema(db, {
  scope: {
    posts: (ctx, table) => (ctx.isAdmin ? undefined : eq(table.orgId, ctx.orgId)),
  },
});
```

A table with no entry is unscoped.

## Columns the server owns

`contextValues` supplies a column's value from the request context instead of accepting it from
the client:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  contextValues: {
    posts: {
      orgId: (ctx) => ctx.orgId,
      authorId: (ctx) => ctx.userId,
    },
  },
});
```

- The column is **removed from `CreatePostsInput` and `UpdatePostsInput`**, so a client cannot
  send it at all — the SDL itself says the column is server-owned. It stays readable on the
  object type.
- Every insert stamps it, including rows created by a nested `create` and junction rows a
  many-to-many `connect` / `set` inserts.
- Updates never write it, so an update cannot hand a row to another owner. Neither does the
  conflict branch of an upsert: it is left out of the default overwrite and of the columns
  `onConflict.update` can name.
- A relation whose foreign key is such a column gets no
  [nested-write](nested-writes.md) field from either side: every nested operation on it would
  write that column. The build notes which relations it left out.

Together the two close the loop: `contextValues` decides which tenant a new row belongs to, and
`scope` decides which rows a request can see and change afterwards.

> **MySQL.** `ON DUPLICATE KEY UPDATE` takes no predicate, so a MySQL upsert's conflict
> branch cannot be scoped. Scope the table's `update` and rely on `contextValues` for the insert
> half.

Names that match nothing throw at build time, the same as `exclude` — a renamed column fails the
build instead of quietly ceasing to be scoped.
