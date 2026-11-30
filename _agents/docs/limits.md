# Bound the page size

`limits` gives list queries and to-many relation fields a default page and a maximum, for the whole build, per table or per relation.

Nothing stops a client asking a list query for every row it has. `limits` sets a page size for
a request that names none, a ceiling for one that does, or both:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  limits: {
    defaultLimit: 25,
    maxLimit: 100,
    tables: {
      posts: { defaultLimit: 50 },
      auditLog: { maxLimit: 10, clampToMax: true },
    },
  },
});
```

| Key | Effect |
| --- | --- |
| `defaultLimit` | The `limit` applied when the request passes none |
| `maxLimit` | The largest `limit` a request may ask for |
| `clampToMax` | `false` (default) rejects a `limit` above `maxLimit`; `true` reduces it |
| `tables` | Per-table overrides, keyed by the table's key in your Drizzle schema; a name that is not a table fails the build |
| `relations` | A policy for to-many relation fields apart from root lists — see [Relation fields](#relation-fields) |

A per-table policy overrides the global one key by key, so `auditLog` above still inherits
`defaultLimit: 25`. Everything is optional and nothing is bounded by default.

What to know before using it:

- **`maxLimit` alone also bounds a request that passes no `limit`.** No limit means every
  row, which is above any maximum, so such a request runs at `maxLimit`.
- **A rejection is the default because truncation lies.** Silently cutting a page down to
  `maxLimit` tells a paginating client it has reached the end when it has not. `clampToMax:
  true` opts into that when you would rather never fail a query.
- **A negative `limit` or `offset` is always rejected** with `DRIZZLE_INVALID_INPUT_VALUE`,
  whether or not `limits` is configured — on root lists, single queries, relation fields and
  `resolveSelection`. SQLite reads `LIMIT -1` as "no limit", so a negative value would
  otherwise walk straight past `maxLimit`; `0` stays valid and returns no rows.

The policy applies to root list queries and to to-many relation fields, on both the eager and
the lazy relation paths. A relation takes the policy of the table it *reads*, not its parent's:
with `tables: { posts: { maxLimit: 10 } }`, `users { posts(limit: 50) }` is rejected. Cursor
pagination inherits it — a page defaults to `defaultLimit` and the `cursor` values stay usable.

## Relation fields

One policy for root lists and relations prices a nested list at a whole root page per parent:
with `defaultLimit: 500`, `clients { apis { id } }` is costed as up to 500 × 500 rows, though
each client has two or three APIs. `relations` gives to-many relation fields a page of their
own, and its `tables` overrides one relation:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

buildSchema(db, {
  limits: {
    defaultLimit: 500,
    maxLimit: 1000,
    relations: {
      defaultLimit: 20, // every to-many relation field
      tables: {
        // keyed by the table the relation is declared on, then the relation name
        clients: { apis: { defaultLimit: 50 } },
      },
    },
    tables: { apis: { defaultLimit: 100 } }, // the `apis` root list
  },
});
```

`relations` and its per-relation entries take the same keys as a table policy (`defaultLimit`,
`maxLimit`, `clampToMax`). For a relation field, each key is resolved on its own, first match
wins: the relation's own entry, then `relations`, then the target table's `tables` entry, then the
top level. Above, `clients { apis }` defaults to 50, every other relation to 20, and all of them
still reject a `limit` above 1000. Without `relations`, a relation field is bounded exactly like
the root list of the table it reads.

The relation policy applies wherever a relation is read: the eager `with:` load, the batched
loader (paginated windows included), mutation payloads, and the nested entries of
`resolveSelection` and `selectionToWith`. The SDL does not change — the `limit` argument has no
default value in it. A name in `relations.tables` that is not a table, not a relation of that
table, or a to-one relation fails the build.

What it does not touch: `<tableName>Single` queries, which are already one row; aggregate,
group-by and `<relation>Aggregate` fields, which count over the whole table rather than
returning rows; and to-one relation fields, which take no `limit` at all.
