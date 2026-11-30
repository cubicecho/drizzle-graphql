# Filtering

The `where` argument: the operators each column type gets, relation filters, unique-key lookups, case-insensitive matching and lists of values.

- [Which operators a column gets](#which-operators-a-column-gets)
- [Relation filters](#relation-filters)
- [Lookup by a unique key](#lookup-by-a-unique-key)
- [Case-insensitive matching](#case-insensitive-matching)
- [Case sensitivity of the pattern operators on SQLite](#case-sensitivity-of-the-pattern-operators-on-sqlite)
- [Matching lists of values](#matching-lists-of-values)

## Which operators a column gets

A filter input carries the operators that can express a question about that column type, and
no others. The set follows the column's data type, never its name:

| column type | `eq` `ne` `inArray` `notInArray` `isNull` `isNotNull` | `lt` `lte` `gt` `gte` | pattern operators + `insensitive` |
| --- | --- | --- | --- |
| text / varchar | yes | yes | yes |
| timestamp (`DateTimeFilter`), date (`DateFilter`) | yes | yes | — |
| int, float, bigint, decimal | yes | yes | — |
| uuid | yes | yes | — |
| boolean | yes | — | — |
| enum | yes | — | — |

The pattern operators are `like` / `notLike` / `ilike` / `notIlike`, the safe
`startsWith` / `endsWith` / `contains` and their `i`-prefixed forms, plus the `insensitive`
flag that modifies them. MySQL and SQLite have no `ILIKE`, so there `ilike` / `notIlike`
compile to `lower(column) LIKE lower(pattern)`, the same form `insensitive` uses.

An operand of `null` leaves its operator out, as though it had not been sent. `false` is an
ordinary value: `active: { eq: false }` matches the rows that are false, `ne: false` the rows
that are true, and `has: false` the arrays holding a `false`. Only the flag operators —
`isNull`, `isNotNull` and `isEmpty` — read `false` as "add no condition".

A filter that adds no condition — `{}`, `{ name: { isNull: false } }`, `{ id: { notInArray: [] } }`,
`NOT: { id: { inArray: [] } }`, a relation's `every: {}` — restricts nothing, so it matches every row, and the boolean branches `AND` /
`OR` / `NOT` read it that way, at table and column level alike:

- in `AND`, it drops out: `AND: [X, {}]` is `X`
- in `OR`, it makes the whole group match every row: `OR: [X, {}]` matches all rows, not
  just those `X` does
- under `NOT`, it matches no row: `NOT: {}` is `NOT (every row)`

So an `OR` group with an empty branch adds nothing to its `where`, and a write that requires
a `where` (the `Single` mutations, `features.requireWhere`) rejects it the way it rejects
`where: {}`. An empty `AND: []` or `OR: []` list is treated as absent.

The omissions are the cases where the operator cannot ask anything a caller means:

- **Pattern matching a timestamp, a boolean or an enum member** compares whatever the value
  is rendered as rather than anything in the row, and the answer depends on session
  formatting. On a numeric column it is invalid SQL outright.
- **Ordering two booleans** is equality spelled as a puzzle — `gt: false` is `eq: true`.
- **Ordering enum members** compares their declaration order, which is an artefact of how the
  column was written rather than a fact about the domain. `inArray` says the same thing
  exactly.

Timestamps keep the ordering operators — ranges are the point of having them — and `json` /
`jsonb` and array columns have their own sets entirely (structural containment and membership;
see [Filtering inside JSON documents](json-filtering.md)).

A column given a custom scalar through [`scalars` or `mapColumnType`](scalars.md#overriding-a-columns-scalar) keeps the pattern operators only when
a `LIKE` against the underlying database column would be valid — string-typed and not
numeric — and keeps the ordering operators either way, since a custom scalar says nothing about
whether its column is orderable.

## Relation filters

A table's `where` input also exposes its relations, so you can filter rows by what they're
related to instead of pulling everything and filtering client-side.

A **to-one** relation takes the target table's filter input directly:

```graphql
{
    posts(where: { author: { name: { eq: "FifthUser" } } }) {
        id
    }
}
```

A **to-many** relation takes a `some` / `none` / `every` wrapper
(`<Target>ListRelationFilter`):

```graphql
{
    # users who wrote at least one post containing "drizzle"
    users(where: { posts: { some: { content: { like: "%drizzle%" } } } }) {
        id
    }

    # users with no posts at all
    users(where: { posts: { none: {} } }) {
        id
    }

    # users all of whose posts are published (users with no posts match vacuously)
    users(where: { posts: { every: { isPublished: { eq: true } } } }) {
        id
    }
}
```

- Relation filters compile to correlated `EXISTS` subqueries — the related rows are never
  fetched, and no join duplicates the parent rows
- They nest arbitrarily (`users(where: { posts: { some: { author: { … } } } })`) and combine
  freely with column filters (implicit `AND`) and with `OR`
- They're accepted anywhere a filter is — list and single queries, aggregate queries,
  `update`/`delete` mutations, and the `where` argument on a relation field
- `some: {}` means "at least one related row exists"; `none: {}` means "none exist"
- `every` passes a related row only when its condition is true. A row whose compared column
  is NULL fails it, the same as it fails to match `some`: `every: { title: { eq: "x" } }`
  drops a user with a post whose title is NULL
- Several modes may be given at once and are `AND`ed together
- A relation whose name collides with a column name is skipped — the column keeps the field
- Many-to-many relations declared with `.through()` are filterable too: the `EXISTS`
  subquery joins the junction table to the target, so
  `users(where: { roles: { some: { name: { eq: "admin" } } } })` works the same as a direct
  to-many relation

## Lookup by a unique key

A row with a two-column natural key — a stock line identified by item and location, a
membership identified by user and team — has to be spelled as two ordinary filters that
happen to match one row. Nothing says they belong together, and the query stays valid when
half of it goes missing. `features: { uniqueKeyFilters: true }` adds one `where` field per
compound unique constraint, named after its columns:

```graphql
{
    stockSingle(where: { itemId_locationId: { itemId: "widget", locationId: "eu" } }) {
        quantity
    }
}
```

```graphql
input StockItemIdLocationIdKey {
    itemId: String!
    locationId: String!
}
```

- Every member is non-null, so a half-supplied key is a query-validation error rather than
  a filter that quietly matches more rows than you meant
- The field lives on the table's `Filters` input, so it is accepted anywhere a filter is —
  list and single queries, aggregates, `update<Table>Single` / `delete<Table>Single` — and
  composes with column filters, relation filters, `OR` / `AND` / `NOT`
- Composite primary keys get a field like any other unique constraint
- Single-column constraints do not: `eq` on the column already names the row
- Partial unique indexes (`uniqueIndex().on(…).where(…)`) do not either: they are unique
  only among the rows the predicate matches, so with soft-deleted rows included
  (`deleted: INCLUDE`) the key can match more than one
- A field name a column or relation already holds is skipped, the same way a relation
  yields to a same-named column
- It compiles to exactly the equalities you would have written by hand; the guarantee is in
  the input type, not in the SQL

## Case-insensitive matching

Every filter on a string column carries an `insensitive` flag alongside its operators. Set it
and each comparison in that object compares `lower(column)` against `lower(operand)`:

```graphql
{
    users(where: { email: { eq: "Dan@Example.com", insensitive: true } }) {
        id
    }

    users(where: { username: { inArray: ["dan", "SAM", "Alex"], insensitive: true } }) {
        id
    }
}
```

This is what a natural key — an email, a username, a slug, an account code, a SKU — actually
wants, and `ilike` is the wrong tool for it: `%`, `_` and `\` in an `ilike` operand are
wildcards, so `100%_off` would silently match rows it should not unless the caller escapes them
by hand. Under `insensitive` the operand stays a literal and stays a bound parameter.

- It covers every operator beside it: `eq` / `ne`, the ordering comparisons, `inArray` /
  `notInArray`, `like` / `notLike`, and the safe `startsWith` / `endsWith` / `contains`
  (the `i`-prefixed forms are already case-insensitive and are unaffected)
- It applies to the operators in its own object only. A nested `AND` / `OR` / `NOT` branch is
  a separate object and sets its own flag
- `lower()` is the same function the case-insensitive LIKE operators already fall back to on
  the dialects without a native `ILIKE`, so the behaviour is identical on all three. Because
  the left side is a plain `lower(column)`, a `lower(column)` expression index can serve the
  lookup — which `ilike '%…%'` never can
- The flag appears only on filters whose column can take string operators, so it is absent
  from the numeric, uuid, boolean, timestamp and enum filters (see
  [Which operators a column gets](#which-operators-a-column-gets))

**On MySQL, plain comparisons may already ignore case.** MySQL compares strings under the
column's collation, and its default (`utf8mb4_0900_ai_ci`, like every `*_ai_ci` collation) is
case- **and** accent-insensitive. So without `insensitive`, `eq: "dan"` matches `Dan` and `dän`
there, and the same holds for `ne`, the ordering comparisons, `inArray`, `orderBy`, `min` /
`max`, `distinct`, `groupBy` and the `like` / `startsWith` / `endsWith` / `contains` operators.
PostgreSQL compares exactly. That is the database's configured behaviour, not something this
library adds: give a column a binary or `*_as_cs` collation (`varchar(…) COLLATE utf8mb4_bin`)
where it has to compare exactly.

Relations joined on such a column follow the same rule: an `items` row whose `code` is `ABC`
belongs to the `codes` row `abc` wherever the column's collation says they are equal, in the
relation field, its `<relation>Aggregate` and the batched loader alike. Batched relations
regroup their rows in JS, so the library folds the keys the way the collation does — case
for `*_ci`, accents for `*_ai_ci` (and the older `*_ci` collations), trailing spaces for the
PAD SPACE collations — reading the collation from the drizzle column's `.collate()` when it
declares one and otherwise from `information_schema` (once per column). The fold covers case,
accents and padding; a collation's rarer equivalences (`ß` = `ss`, ligatures) are not
reproduced, so such keys still compare by their folded text.

## Case sensitivity of the pattern operators on SQLite

`like` / `notLike` and the safe `startsWith` / `endsWith` / `contains` are case-sensitive, as
they are on PostgreSQL: `contains: "App"` matches `Apple` and not `apple`. SQLite's own `LIKE`
folds ASCII case, so on SQLite they compile to `GLOB` instead, with `%` / `_` translated to its
`*` / `?` and every other wildcard in the operand matched literally. The `i`-prefixed operators
and `insensitive: true` fold case on SQLite as everywhere else.

In a raw `like` / `notLike` / `ilike` / `notIlike` pattern, `\` escapes the character after it
on all three dialects, as PostgreSQL's and MySQL's `LIKE` do by default: `100\%` matches the
text `100%`, `a\_b` matches `a_b` only, and `\\` matches one backslash. (Written in a GraphQL
string literal, each of those backslashes is itself doubled.)

Case folding is the database's own. Both sides of a case-insensitive comparison on MySQL and
SQLite are lowered by the database's `lower()`, and SQLite's folds only ASCII: there
`iContains: "école"` does not match `École`, though `iContains: "École"` and
`iContains: "COLE"` do.

## Matching lists of values

`inArray` / `notInArray` take a list of candidate values and compile to SQL `IN` / `NOT IN`.

**An empty list is answered, not rejected.** A caller building a filter from a variable often
ends up with an empty list, and that list has a well-defined meaning: nothing is `IN ()` and
everything is `NOT IN ()`.

```graphql
{
    # no rows
    posts(where: { id: { inArray: [] } }) {
        id
    }

    # every row
    posts(where: { id: { notInArray: [] } }) {
        id
    }
}
```

The same rule applies to the Postgres array-column operators: `hasSome: []` matches nothing
(overlapping with no elements is never true) and `hasEvery: []` matches everything (every
array contains all zero of them).

**The list's own order can be the sort order.** SQL returns `IN` matches in whatever order it
likes, so a caller that fetches rows by a ranked list of ids normally has to re-sort them
client-side. Setting `matchFilterOrder` on an `orderBy` entry sorts by the row's position in
that column's `inArray` list instead of by the column's value:

```graphql
{
    posts(
        where: { id: { inArray: [7, 3, 12] } }
        orderBy: { id: { direction: asc, priority: 1, matchFilterOrder: true } }
    ) {
        id # → 7, 3, 12
    }
}
```

- `direction: asc` keeps the list's order; `desc` reverses it
- It needs an `inArray` filter on the same column, at the top level of `where` — an
  `inArray` buried inside an `OR` branch raises an error rather than being guessed at
- It interleaves with the other `orderBy` entries by `priority` like any ordering key, and
  works on relation fields as well as root lists
- It compiles to a `CASE` ladder over the list values, so it behaves identically on all
  three dialects and every value stays a bound parameter
- With `insensitive: true` on that filter, the ladder compares `lower()` of both sides as the
  filter does, so `inArray: ["ALICE"]` ranks the row holding `alice` first
- It cannot be combined with `after` or `distinct`: a row's position in the request's own
  filter list is not a value of the row, so it cannot be encoded into a cursor or rebuilt
  against a subquery. Selecting `cursor` under it yields `null` rather than an error
