# Filter inside JSON documents

The `path` filter on `json` / `jsonb` columns, how values are compared, and what whole-document comparison means.

`json` / `jsonb` columns get a `path` filter that compares the value at one path inside the
document, alongside the whole-document `eq` / `ne` operators and, on PostgreSQL and MySQL,
structural `contains` (SQLite stores JSON as text and has no containment operator):

```graphql
{
    users(where: { meta: { path: { path: ["profile", "level"], gt: 2 } } }) {
        id
    }
}
```

`path` walks the document key by key from the root; an all-digits key indexes an array
(`["tags", "0"]`). Several predicates may be given at once and are `AND`ed:

```graphql
{
    users(
        where: {
            meta: {
                path: [
                    { path: ["profile", "role"], eq: "admin" }
                    { path: ["profile", "level"], gte: 3 }
                ]
            }
        }
    ) {
        id
    }
}
```

Available operators are `eq` / `ne` / `lt` / `lte` / `gt` / `gte`, the safe string matchers
`startsWith` / `endsWith` / `contains` (plus their case-insensitive `i`-prefixed forms), and
`isNull` / `isNotNull`. A missing key and a JSON `null` both read as null.

**How the value is compared** is decided by the operand: a GraphQL number compares
numerically, a boolean as a boolean, and anything else as text. Pass `as: TEXT | NUMBER |
BOOLEAN` when the operand's type doesn't match the document's — comparing a numeric field
against a `String` variable, say:

```graphql
{
    users(where: { meta: { path: { path: ["profile", "level"], as: NUMBER, eq: "3" } } }) {
        id
    }
}
```

A number or boolean read only sees a value of that JSON type, and a value of any other type
never matches rather than failing the query, on every dialect:

- `as: NUMBER` (or a number operand) matches a JSON number only. The string `"3"` does not
  equal `3`, and `gt: 0` against `"admin"` returns no rows
- `as: BOOLEAN` (or a boolean operand) matches a JSON `true` / `false` only, never the string
  `"true"` or the number `1`
- `as: TEXT` (or a string operand) reads any scalar as its text, so `eq: "3"` matches both the
  number `3` and the string `"3"`, and `eq: "true"` matches a JSON `true`

The type comes from `jsonb_typeof` / `json_typeof` on PostgreSQL, `JSON_TYPE` on MySQL and
`json_type` on SQLite. Each read also keeps its own dialect from comparing by some unrelated
rule: SQLite's cross-type ordering would otherwise sort every string above every number, and
its `json_extract` hands a JSON boolean back as `1` / `0`.

**Whole-document `eq` / `ne`** compare documents, not their text. Object key order and
whitespace do not matter; array order does, and so does the difference between `1` and `true`.
PostgreSQL compares as `jsonb` (so a plain `json` column, which has no `=` of its own, works
too), MySQL against `CAST(? AS JSON)`, and SQLite by matching the two documents' nodes both ways.
Like `=` / `<>` on any column, neither matches a row whose column is SQL `NULL`.

**JSON columns cannot be ordered.** A JSON document has no meaningful order — PostgreSQL's
`json` has none at all, and MySQL's JSON ordering is not one a cursor can resume from — so
JSON columns are left out of `<Type>OrderBy` (and so out of cursor pagination and every relation
`orderBy`) and out of `<Type>DistinctColumn`, and naming one in `defaults.<table>.orderBy` fails
the build. Order by a generated column or a path you extract yourself instead.

Note that `contains` means different things at the two levels, because a path names a scalar:
on the column it is structural JSON containment (Postgres `@>` / MySQL `JSON_CONTAINS`),
inside a `path` filter it is substring matching on the extracted value.

Path filters combine with `AND` / `OR` / `NOT` like any other operator, and are accepted
everywhere a filter is — list, single and aggregate queries, `update` / `delete`, and the
`where` argument on a relation field.
