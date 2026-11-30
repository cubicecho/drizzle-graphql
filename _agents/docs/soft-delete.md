# Soft delete

`softDelete` turns a table's delete into an update that marks the row, hides marked rows from every read, and adds restore mutations and a `deleted` argument.

- [What a relation field sees](#what-a-relation-field-sees)
- [Purging a row](#purging-a-row)

`softDelete` turns a table's `delete` mutation into an UPDATE that marks the row, and hides
marked rows from every read:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  softDelete: {
    posts: 'deletedAt',
    // The NOT NULL form has to spell out both values:
    flags: { column: 'isArchived', deletedValue: true, restoredValue: false },
  },
});
```

Keyed by the **Drizzle schema key**, like `scope` and `exclude`. A function form is also
accepted, for a convention applied across the schema:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { getColumns } from 'drizzle-orm';
import { db } from './database';

export const { schema } = buildSchema(db, {
  softDelete: (table) => ('deletedAt' in getColumns(table) ? 'deletedAt' : undefined),
});
```

What a declared table gets:

| Path | Effect |
| --- | --- |
| `deletePosts`, `deletePostsSingle` | UPDATE that writes the marker; returns the rows as they now stand — or a real DELETE under [`hard: true`](#purging-a-row), where the table opted in |
| `restorePosts`, `restorePostsSingle` | the inverse — matches **only** marked rows and clears the marker; generated only where the table's `update` feature is on |
| `posts`, `postsSingle`, cursor pages | marked rows are not returned |
| `postsAggregate`, `postsGroupBy` | counted over unmarked rows only |
| `user.posts`, `user.postsAggregate` | hidden on both the batched and the eager (`with:`) path |
| relation filters — `users(where: { posts: { some: {} } })`, `none`, `every`, `.through()` junctions | a marked post neither matches nor blocks `none`, with the same default as the relation field (see below) |
| `orderBy` through a to-one | a marked target the relation field hides sorts as `NULL` |
| `updatePosts`, `updatePostsMany`, a second `deletePosts` | a marked row is simply not matched |
| nested `connect` / `disconnect` / `set` | a marked row cannot be attached or detached; a many-to-many `set` keeps the links to marked rows |
| `CreatePostsInput`, `UpdatePostsInput`, nested `create` payloads | the marker column is **removed** — only the mutations write it |
| every insert — root, upsert, nested `create`, a many-to-many link | a NOT NULL marker drizzle declares no default for is written as `restoredValue`; an upsert's conflict branch never overwrites it |

Every read path also gains a `deleted` argument for the cases the default hides:

```graphql
{
    live: posts { id }                      # the default — EXCLUDE
    trash: posts(deleted: ONLY) { id }      # the trash view, no second field needed
    all: posts(deleted: INCLUDE) { id }
}
```

The marker column stays **readable and filterable** — it is only the write inputs that lose it,
the same trade `contextValues` makes.

Defaults come from the column's type: `new Date()` for a timestamp, an ISO string for text (a
`'string'`-mode date or datetime column gets the column's own text form, as an ordinary write
of it would), `Date.now()` for a number, `true` for a boolean. A NOT NULL column has no "absent" state, so
the predicate has to compare against a constant: any NOT NULL column other than a boolean must
give `deletedValue` (a constant, not a function) and `restoredValue`, or the build throws.

**What counts as marked** follows the config, not the column's nullability. With no
`deletedValue`, a nullable column reads as "holding a value at all means deleted" — the
timestamp form, `deletedAt IS NOT NULL`. Name a constant and reads compare against it instead,
on a nullable column as much as a NOT NULL one:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  // `is_deleted boolean DEFAULT false`: nullable, because it was added to an existing table
  softDelete: { docs: { column: 'isDeleted', deletedValue: true, restoredValue: false } },
});
```

Here a row is deleted when the column holds `true`; `false` **and NULL** are both alive, so the
rows written before the column existed are not swept into the trash view.

## What a relation field sees

By default the scope covers the table's own query fields **and** every relation field that
points at it, with one exception: a *required* to-one relation (`optional: false`, so the
field is `Kind!`) reads marked rows. Hiding one there can only ever produce `Cannot return
null for non-nullable field Item.kind` and take the whole parent down with it — there is no
usable result to protect.

Marking a lookup row usually means *retired*: keep it off the pickers and the lists, keep
rendering it on the historical rows that reference it. `scope: 'root'` says exactly that:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  softDelete: {
    kinds: { column: 'isRetired', deletedValue: true, restoredValue: false, scope: 'root' },
  },
});
```

| | `scope: 'all'` (default) | `scope: 'root'` |
| --- | --- | --- |
| `kinds`, `kindsSingle`, `kindsAggregate` | marked rows hidden | marked rows hidden |
| `item.kind` (required to-one) | **shown** | shown |
| `item.altKind` (nullable to-one) | hidden (resolves `null`) | shown |
| `kind.items`, `kind.itemsAggregate` | hidden | shown |

The `deleted` argument is generated on relation fields either way, so a request can override
whichever default applies — `altKind(deleted: EXCLUDE)` under `'root'`, `altKind(deleted:
INCLUDE)` under `'all'`.

A relation filter (`items(where: { kind: { name: … } })`) and an `orderBy` through a to-one
use the same default as the relation field, so they match and sort over exactly the rows the
field shows. They take no `deleted` argument of their own.

`scope` changes reads only. A nested `connect` / `disconnect` / `set` still refuses to attach a
marked row under either setting, and the table's own writes are unaffected.

### Junction rows

A `.through()` relation links only through the junction rows the junction table's own `scope`
and soft delete keep, on every path that reads it: the relation field (eager or batched,
paginated or `distinct`), `<relation>Aggregate`, and a relation filter. A marked junction row is
a removed link, so the junction is always read at `EXCLUDE`:

- The relation's `deleted` argument is about the **target** rows. `tags(deleted: INCLUDE)`
  brings back marked tags that are still linked, never a tag whose link was marked.
- The junction's own `softDelete.scope` only decides what the junction table's own fields
  return. `'root'` keeps a retired row rendering where a relation points *at* it; a relation
  passes *through* a junction row and never renders it, so there is nothing for `'root'` to
  keep, and a marked link stays hidden under either setting.

Drizzle's `with:` joins the junction itself and offers no way to add a condition to it, so a
relation whose junction has a `scope` or soft delete is loaded by its field resolver's batch
loader rather than with its parent — still one query per relation per request, not one per
parent. A junction joined on more than one column per side cannot be loaded that way, so
selecting such a relation while its junction has a policy fails with
`DRIZZLE_UNSUPPORTED_RELATION` instead of returning links the policy hides.

## Purging a row

Soft delete and purge are not alternatives — emptying the trash, reclaiming a unique key and
clearing a table in development all need the row actually gone. `hardDelete: true` puts a
`hard` argument on the table's delete mutations:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  softDelete: { articles: { column: 'deletedAt', hardDelete: true } },
});
```

```graphql
mutation {
    trash: deleteArticles(where: { id: { eq: 1 } }) { id }             # UPDATE — marks the row
    purge: deleteArticles(where: { id: { eq: 3 } }, hard: true) { id } # DELETE — removes it
}
```

`hard: true` reads at `INCLUDE` rather than `EXCLUDE`, so it reaches rows that are **already
marked** — which is the case it mostly exists for; a `scope` still confines what it can reach,
exactly as it confines every other write. `deleteArticles(hard: true)` with no `where` empties
the table, marked rows included.

Opt-in per table, since it is destructive: no `hard` argument is generated where it was not
asked for, so the schema itself says which tables can be purged. `restore` never takes one.

One thing to weigh: an argument is harder to gate than a field — schema-level permission
middleware registers rules per field name, so `deleteArticles` with and without `hard: true`
is one rule that has to inspect arguments. The opted-in fields say so on their marker, so a
wrapper can find them without parsing the schema's arguments:

```ts
import { drizzleExtension } from '@vantreeseba/drizzle-graphql';
import type { GraphQLField } from 'graphql';

export function canPurge(field: GraphQLField<unknown, unknown>) {
  const meta = drizzleExtension(field); // { kind: 'mutation', operation: 'delete', hardDelete: true, … }
  return meta?.kind === 'mutation' && meta.hardDelete === true;
}
```

Three things it deliberately does not do:

- **It does not cascade.** Marking a post does not mark its comments. A comment whose post is
  marked is still returned by `comments`; its `post` field resolves to `null` (or to the
  marked row, when the field is non-null or the table is `scope: 'root'` — see above).
  Declare the child table too if that is not what you want.
- **It does not free the row's unique keys.** A marked row still occupies its primary key and
  every unique index, so inserting a new row with the same natural key fails the constraint.
  A partial unique index (`WHERE deleted_at IS NULL`) is the usual answer; `hardDelete`
  (above) is the other one.
- **It does not refuse.** Like `scope`, an unreachable row answers the same as a row that does
  not exist.

The soft-delete predicate is ANDed **before** a `scope` predicate, both after the client's
`where` — so a scope still confines what `deleted: INCLUDE` can reach.

> **MySQL.** `ON DUPLICATE KEY UPDATE` takes no predicate, so an upsert that conflicts with a
> marked row overwrites that row's columns. The marker is left set, so the row stays deleted until
> `restore<Table>`. On PostgreSQL and SQLite the conflict branch carries the predicate and updates
> nothing.

A table with no declaration keeps a real `DELETE`, and gets no `restore` mutation and no `deleted`
argument.
