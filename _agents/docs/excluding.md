# Exclude tables and columns

`exclude` leaves a table or a column out of the generated schema entirely, for every caller and on every surface.

[`features`](generated-operations.md) decides which *kinds* of operation exist. `exclude` decides
which tables and columns exist at all — for the table holding session tokens, or the column
holding a password hash:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  exclude: {
    tables: ['magicLinks', 'sessions'],
    columns: { apiKeys: ['keyHash'] },
  },
});
```

Both lists are keyed by the **Drizzle schema key**, not the database name and not the
generated GraphQL name.

An excluded **table** generates nothing: no object type, no queries, no mutations, no
aggregates, and no relation field on any other table that points at it. The `sessions` field of `Users`
is gone, and so is `users(where: { sessions: { … } })` — the table is unreachable, not
merely unnamed.

An excluded **column** disappears from every surface at once:

| Surface | Effect |
| --- | --- |
| `<Type>` object type | field removed |
| `Create<Type>Input` / `Update<Type>Input` | field removed (nested-write payloads too) |
| `<Type>Filters` | field removed |
| `<Type>OrderBy` | field removed |
| `<Type>MinAggregate` / `<Type>MaxAggregate` / … | field removed |
| `<Type>DistinctColumn` / `<Type>GroupByColumn` | value removed |
| `<Type>ConflictTarget` / `<Type>UpdateColumn` (upsert `onConflict`) | value removed |

What to know before using it:

- **The exclusion is all-or-nothing on purpose.** A column you can filter on but not
  select is an oracle: `where: { keyHash: { eq: '…' } }` confirms a value without ever
  returning it. Ordering and grouping leak the same way, more slowly. There is no
  read-only or write-only variant of `exclude` for this reason.
- **Nothing changes below the schema.** An excluded column is still written by its
  default, still read by the primary-key and cursor machinery, and still usable by your
  own resolvers. Only the generated schema stops mentioning it.
- **A cursor carries the primary key in readable form.** A [cursor](pagination.md#cursor-pagination)
  is base64url JSON of the row's ordering values, and the primary key is always one of
  them. Excluding the primary key removes the field, but anyone holding a cursor can still
  decode the key's value. If the key itself must stay secret, wrap the cursors in your own
  opaque or encrypted form. A `defaults.<table>.orderBy` that names an excluded column
  throws at build time, because its values would ride along in every cursor too.

Names that match nothing throw at build time, so renaming a column fails the build instead
of quietly un-hiding it. Excluding a `NOT NULL` column with no default is allowed — the
table becomes readable but not insertable — and warns on the console, since that is more
often a mistake than a plan.

> `exclude` is a static decision: the column is absent for every caller. Deciding per
> request *which fields* a caller may reach is a job for
> [`graphql-shield`](https://the-guild.dev/graphql/shield) or an equivalent layer above the
> schema. Deciding per request *which rows* a caller may reach is
> [`scope`](row-scoping.md), which a layer above cannot do, because a nested relation field never
> passes through a root resolver.
