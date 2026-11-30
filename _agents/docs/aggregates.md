# Aggregates and group by

The `<table>Aggregate` and `<table>GroupBy` queries and the `<relation>Aggregate` fields on object types.

- [Aggregate queries](#aggregate-queries)
- [Group by](#group-by)
- [Relation aggregates](#relation-aggregates)

## Aggregate queries

Every table also gets an aggregate query field — `<tableName>Aggregate` (e.g. `usersAggregate`),
following the same naming rules as the other generated queries:

```graphql
{
    postsAggregate(where: { authorId: { eq: 1 } }) {
        count
        avg {
            views
        }
        sum {
            views
        }
        min {
            createdAt
        }
        max {
            createdAt
            title
        }
        countNonNull {
            publishedAt
        }
        countDistinct {
            authorId
        }
    }
}
```

- `count` — number of matching rows (`Int!`)
- `avg` / `sum` — one nullable `Float` field per numeric column. On MySQL `avg` is computed
  as a `DOUBLE`, since MySQL's own `AVG` over an integer column is a `DECIMAL` rounded to four
  places
- `min` / `max` — one field per orderable column (numbers, strings, enums, dates, bigints),
  typed exactly like that column is in the table's own type. PostgreSQL `uuid`, `macaddr`,
  `macaddr8`, `bit` and pgvector `sparsevec` columns are left out, because PostgreSQL has no
  `min` / `max` for them,
  and so is a SQLite `blob({ mode: 'bigint' })` column, whose bytes compare as text (`9` above
  `10`)
- `countNonNull` — `Int!` per column: how many matching rows have a non-null value there.
  Every column qualifies, since `count(col)` is valid whatever the type
- `countDistinct` — `Int!` per column: how many distinct non-null values there are. Limited to
  the columns with an equality operator: the `min` / `max` columns plus the ones listed above
  that compare but have no `min` / `max`

Columns that have no meaningful ordering — booleans, arrays, JSON, buffers, and geometry —
are left out of these types, and the `avg` / `sum` / `min` / `max` fields themselves are
omitted when no column qualifies.

The optional `where` argument takes the same filter input as the table's list query, and is
applied to every aggregate in the selection. All requested aggregates are computed in a
single `SELECT`, and on an empty result set `count` is `0` while the other values are `null`.

Add `groupBy` to get the same numbers one row per group — see [Group by](#group-by).

## Group by

Every table with aggregates also gets a `<tableName>GroupBy` query (e.g. `postsGroupBy`): the
same aggregates as `<tableName>Aggregate`, computed once per distinct combination of the
columns you group by.

```graphql
{
    postsGroupBy(
        groupBy: [authorId, published]
        where: { createdAt: { gte: "2024-01-01T00:00:00Z" } }
        having: { count: { gte: 5 } }
    ) {
        group {
            authorId
            published
        }
        count
        avg {
            views
        }
        max {
            createdAt
        }
    }
}
```

- `groupBy` is required and takes one or more values of the table's `<Type>GroupByColumn`
  enum. It holds the `countDistinct` columns plus booleans — anything the database can group on.
  An empty list is an error, and repeated columns are ignored
- `group` is a `<Type>GroupKeys!` object with one nullable field per groupable column, typed
  like the table's own column. Columns the query did not group by come back as `null`, which
  a column whose grouped value really is `NULL` is indistinguishable from
- Every other field is the same one `<tableName>Aggregate` returns — `count`, `avg`, `sum`,
  `min`, `max`, `countNonNull`, `countDistinct` — with the identical types and rules
- `where` filters rows before grouping; `having` filters groups after aggregating
- The result is `[<Type>GroupBy!]!`, one row per group, in whatever order the database
  returns them. Add your own ordering client-side if you need it

`having` mirrors the aggregate selection, with an `AggregateNumberFilter` (`eq`, `ne`, `gt`,
`gte`, `lt`, `lte`, all `Float`) in place of each value:

```graphql
{
    postsGroupBy(groupBy: [authorId], having: { count: { gt: 3 }, avg: { views: { gte: 100 } } }) {
        group {
            authorId
        }
        count
    }
}
```

- `having: { count: … }` filters on the row count; `avg` / `sum` / `min` / `max` take one
  filter per numeric column (the comparison is numeric, so a `max` over a text or date
  column has no `having` entry even though the aggregate type returns it),
  `countNonNull` one per column, and `countDistinct` one per column `countDistinct` exposes
- The operand is a `Float` whatever the aggregate's own type, so `count: { gt: 1.5 }` works:
  on PostgreSQL, where an integer aggregate would otherwise give the parameter its integer
  type, the aggregate is compared as `numeric`
- Every entry in a `having` is ANDed together
- A group filter does not need to be in the selection — `having: { count: { gt: 3 } }` works
  whether or not you asked for `count`

The whole thing is one `SELECT … GROUP BY … HAVING …`. Set `features: { groupBy: false }` to
leave these queries (and their `<Type>GroupBy`, `<Type>GroupKeys`, `<Type>GroupByColumn` and
`<Type>Having` types) out of the schema; turning off `aggregates` removes them too.

## Relation aggregates

Every to-many relation also gets an `<relationName>Aggregate` field on the parent type, so you
can count or summarise related rows without fetching them:

```graphql
{
    users {
        id
        postsAggregate {
            count
        }
        publishedPosts: postsAggregate(where: { published: { eq: true } }) {
            count
            max {
                createdAt
            }
        }
    }
}
```

- The field returns the target table's own `<Type>Aggregate` type — the same one the root
  `<tableName>Aggregate` query returns, so `count` / `avg` / `sum` / `min` / `max` behave
  identically
- `where` takes the target table's filter input, including [relation filters](filtering.md#relation-filters),
  and applies only to the related rows
- A parent with no related rows gets `count: 0` and `null` for every other aggregate
- To-one relations get no aggregate field — there is nothing to aggregate over
- A relation joined on several columns (`from: [a, b], to: [x, y]`) is grouped by all of
  them, so each parent counts only the rows that match it on every column. A many-to-many
  (`.through()`) relation whose junction has a composite key gets no aggregate field
- The field is skipped if its name would collide with a column or another relation
- Set `features: { relationAggregates: false }` (globally or per table) to leave these
  fields out

All parents in a selection are aggregated with a single
`SELECT <fk>, … WHERE <fk> IN (…) GROUP BY <fk>` per request, so `postsAggregate` on a list of
users is one extra query, not one per user. Differently-aliased selections with different
`where` arguments are batched separately. A batch whose parent keys would bind more than
10,000 parameters (10,000 parents on a single-column key, 5,000 on a two-column one) is split
into several such queries, which keeps it within SQLite's 32,766- and Postgres/MySQL's
65,535-parameter limits; the batched relation fields split the same way.
