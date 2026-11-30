# Ordering and pagination

Which order rows come back in, default orderings, cursor pagination with `after`, and `distinct`.

- [Ordering of a page](#ordering-of-a-page)
- [Default ordering](#default-ordering)
- [Cursor pagination](#cursor-pagination)
- [Distinct](#distinct)

## Ordering of a page

SQL gives no ordering guarantee for a query that has no `ORDER BY`, so paging through an
unordered result can return the same row twice or skip one entirely. To keep pages stable,
a query that returns only part of a table is ordered by its primary key when the request
supplies no `orderBy` and the table has no [default ordering](#default-ordering):

- list queries with `limit` and/or `offset`
- `<tableName>Single` queries, which are an implicit `limit 1`
- to-many relation fields with `limit` and/or `offset`

When the request does supply an `orderBy` (or the table has a default ordering), the primary
key is appended to it, ascending, as a tiebreak — on every list query and to-many relation
field, paginated or not. A non-unique ordering otherwise leaves the order of tied rows to the
database, so a tie could straddle a page boundary and come back on both pages or neither, and
the same query could return tied rows in one order without `cursor` and another with it. Key
columns the `orderBy` already orders by are not appended again, and a table without a primary
key gets no tiebreak. This is the same tiebreak a [cursor](#cursor-pagination) encodes, so tied
rows come back in one order with or without `cursor`, `limit` or `offset`. On a relation field
the tiebreak goes on under
`orderBy: {}` too, so per-parent slices are deterministic and the eager and lazy paths return
the same slice — the slice a root list page with the same arguments returns. A
[`distinct`](#distinct) query is ordered by its `orderBy` plus the primary key whether or not it
is paginated, on a root list and a relation field alike, and a [cursor](#cursor-pagination)
page always is.

Composite primary keys are ordered by every key column, and an unpaginated list query with no
`orderBy` of a table with no `defaults` entry is left unordered so no sort is paid for.

`offset` works without `limit` on every dialect. SQLite and MySQL only accept `OFFSET` after a
`LIMIT`, so there an offset-only page is sent with a limit meaning "no limit" (`-1` on SQLite,
2^53 - 1 on MySQL). `offset: 0` skips nothing, so it is the same as no `offset`: it sends no
`OFFSET` and does not by itself make the query a page that needs ordering.

`<Type>OrderBy` offers every column that has a meaningful order. JSON columns (see
[Filtering inside JSON documents](json-filtering.md)) and SQLite
`blob({ mode: 'bigint' })` columns, whose bytes sort as text, are left out. A table left with
nothing to order by — no such column, and no to-one relation to a table that has one — gets no
`<Type>OrderBy` and no `orderBy` argument, on its lists or on relation fields pointing at it, and
likewise no `<Type>DistinctColumn` or `distinct` argument when no column qualifies for that.

## Default ordering

A table usually has one ordering that is right nearly every time it is read — newest first,
priority first, name alphabetical. `defaults` names that ordering once, and every query that
does not ask for its own gets it:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  defaults: {
    todos: { orderBy: { priority: 'desc', createdAt: 'desc' } },
    users: { orderBy: { name: 'asc' } },
  },
});
```

```graphql
# ordered by priority desc, then createdAt desc — nothing in the query says so
{ todos { id title } }
```

Keys are the table's key in your Drizzle schema and the column's property name, so a typo in
either fails at `buildSchema` time rather than silently doing nothing. Each column takes
`'asc'`, `'desc'`, or a `{ direction, priority? }` object mirroring the `orderBy` argument.
Columns sort highest `priority` first, and the shorthand leaves it unset, so the shorthand
falls back to the order the keys are written in — the object form is there for when you would
rather state the precedence than depend on that:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  defaults: {
    todos: {
      orderBy: {
        createdAt: { direction: 'desc', priority: 1 },
        priority: { direction: 'desc', priority: 2 }, // highest priority sorts first
      },
    },
  },
});
```

It applies to list queries, `<tableName>Single` queries, and to-many relation fields on both
the eager and the lazy relation paths — a relation takes the default of the table it *reads*,
not its parent's. To-one relation fields are a single row and take no ordering.

What to know before using it:

- **Any `orderBy` in the request wins outright.** The default is a fallback for a missing
  argument, not a base that client ordering is appended to. To ask for *no* ordering, pass
  `orderBy: {}` — an empty object is still an argument, so it suppresses the default.
- **A default ordering makes an unpaginated list query pay for a sort.** That is the point,
  and a table with no `defaults` entry does not pay it.

Cursor pagination composes with it: a default-ordered page is ordered by those columns plus
the primary key tiebreak, and its `cursor` values encode that same total order, so paging works
without the client restating the ordering.

## Cursor pagination

`OFFSET` pagination degrades linearly and shifts under concurrent writes. List queries also
support keyset pagination: every row returned by a list query exposes an opaque `cursor`
field, and passing it back as `after` resumes strictly after that row.

```graphql
{
    posts(orderBy: { createdAt: { direction: desc, priority: 1 } }, limit: 10) {
        id
        createdAt
        cursor
    }
}

# next page — same orderBy, plus the last row's cursor
{
    posts(
        orderBy: { createdAt: { direction: desc, priority: 1 } }
        limit: 10
        after: "eyJvIjogW1siY3JlYXRlZEF0IiwgImRlc2MiXSwgWyJpZCIsICJhc2MiXV0sIC4uLn0"
    ) {
        id
        createdAt
        cursor
    }
}
```

- The cursor encodes the row's position in the query's **total order** — your `orderBy`
  columns plus the primary key as an ascending tiebreak — so pages are stable even when
  the ordered columns aren't unique, and inserts or deletes mid-scroll don't shift the
  window
- `after` compiles to a keyset predicate built from drizzle's `and`/`or`/`gt`/`lt`
  comparisons (not SQL row-value syntax), so mixed-direction `orderBy` works
- `NULL`s in ordered columns sort where the entry's `nulls: first | last` says or, without
  it, at each dialect's native `ORDER BY` placement — PostgreSQL sorts them largest (last
  in `asc`), MySQL and SQLite smallest (first in `asc`). The predicate matches either way,
  so rows with `NULL` in an ordered column are paged through, not skipped, and `nulls` is
  part of the ordering a cursor is tied to
- Dates and bigints round-trip losslessly through the cursor, at the column's own precision:
  a PostgreSQL `timestamp` / `timestamptz` (microseconds unless declared `precision: 3` or
  less) or a MySQL `datetime` / `timestamp` with `fsp` above 3 holds more than the
  millisecond JS `Date` that `mode: 'date'` reads it into, so the cursor carries the
  database's own text of the value instead, and rows a microsecond apart are still distinct
  pages. A `date` column's cursor resumes from the calendar day it names, whatever the
  server's or the connection's timezone
- A cursor is opaque by convention only. It is base64url-encoded JSON of the row's
  ordering values, primary key included, so a client can decode it and read those values,
  even for a primary key hidden by [`exclude`](excluding.md). It is not
  signed or encrypted. If the ordering values must stay private, wrap the cursor in your
  own opaque or encrypted token before it leaves the server, and unwrap it on the way back
  in
- A cursor is only valid under the ordering it was issued for — reusing it with a
  different `orderBy` (or a malformed/corrupted cursor) returns a `GraphQLError`
- `after` cannot be combined with `distinct`, with `matchFilterOrder`, or with an `orderBy`
  that orders through a relation (`cursor` resolves to `null` there), and a table with
  no primary key cannot use cursor pagination (its `cursor` field resolves to `null`)
- If a table has a real column named `cursor`, the column wins and the meta field is
  skipped

To-many relation fields take `after` and `distinct` too, with the same meaning they have on
a root list of the same table — a relation field is a list of the target table, so it gets
that table's whole pagination surface:

```graphql
{
    users {
        id
        posts(orderBy: { createdAt: { direction: desc, priority: 1 } }, limit: 10, after: "…") {
            id
            cursor
        }
    }
}
```

Drizzle's `with:` clause cannot express either one — keyset needs a predicate over the
request's own total order, `distinct` needs a window pass, and a `cursor` has to be computed
from the raw row. So a relation field that is passed `after` or `distinct`, or that selects
`cursor`, drops out of the eager fetch and resolves through the request-scoped batch loader
instead, which implements all three. That is still **one query per relation** across every
parent in the batch (`distinct` runs its key-selection pass as a subquery of it, as on a root
list) — never one per parent. Nothing about the arguments changes; only how many round-trips
the request costs.

## Distinct

List queries take a `distinct` argument — a list of columns from the `<Type>DistinctColumn`
enum. Rows sharing the same combination of those columns collapse to one:

```graphql
{
    # the first post of each author
    posts(distinct: [authorId], orderBy: { createdAt: { direction: asc, priority: 1 } }) {
        id
        authorId
        createdAt
    }
}
```

- Which row survives each group is decided by `orderBy` — the first one wins. With no
  `orderBy`, the table's [default ordering](#default-ordering) decides, and failing that the
  lowest primary key
- `where` is applied **before** rows are collapsed; `limit` and `offset` are applied
  **after**, so `limit: 10` returns ten distinct rows
- Several columns are treated as one combined key, not as independent ones
- `distinct` is also available on to-many relation fields, where it means one row per
  distinct value **per parent** — the window is partitioned by the foreign key as well as
  the requested columns
- `distinct` is not on single queries — those return one row either way
- JSON columns are not in `<Type>DistinctColumn` (see
  [Filtering inside JSON documents](json-filtering.md))

It runs as a `row_number() over (partition by …)` subquery that picks the surviving rows'
primary keys, and the main query is narrowed to them in the same statement — however many rows
survive, nothing is bound per row. It needs the same window-function support as per-parent
paginated relations (**PostgreSQL**, **MySQL 8.0+**, or **SQLite 3.25+**), and a table with no
primary key cannot use it.
