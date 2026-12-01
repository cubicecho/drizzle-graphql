# Atomic column updates

`features.fieldUpdateOperations` lets an update increment, multiply or append in the database instead of writing a value the client computed.

By default `Update<Table>Input` sets columns to values, so "increment the view count" is a read followed
by a write of the number the read returned — two round-trips, and a lost update whenever two
clients read the same number. `features.fieldUpdateOperations` replaces qualifying columns'
update fields with an operations input, so the arithmetic happens in the database:

```graphql
mutation {
    updatePostsSingle(where: { id: { eq: 1 } }, set: { views: { increment: 1 } }) {
        views
    }
}
```

compiles to `SET views = views + 1`. The flag changes the update inputs only; insert inputs
are untouched.

- **Numeric columns** (`Int`, `Float`, `BigInt`, `Decimal`) take
  `set` / `increment` / `decrement` / `multiply` / `divide`
- **Array columns** take `set` / `push`, where `push` appends to the existing array
- Exactly one operation per column. Passing two, or `{}`, is a `GraphQLError` naming the
  column — graphql-js has no `@oneOf` on the version range this library supports, so it is
  enforced at resolve time rather than by the type
- `set` is the plain assignment: where the flag is off a client sends `{ views: 5 }`, and where it
  is on, `{ views: { set: 5 } }`
- The input types are named for the **scalar**, not the column — every `Int` column in the
  schema shares one `IntFieldUpdate` — and a column claimed by a [`scalars` / `mapColumnType` override](scalars.md#overriding-a-columns-scalar)
  keeps its plain field, since the override decides what that column accepts

Two things follow the database's own semantics rather than being guarded:

- `increment`/`multiply` on an integer column can overflow, and `divide` on one **rounds**
  the way the dialect rounds (PostgreSQL truncates toward zero; use a `Float` or `Decimal`
  column if you need the fraction)
- `divide: 0` raises the driver's division-by-zero error, surfaced as a `GraphQLError`

The arithmetic itself is exact wherever the column is:

- On MySQL a `BigInt` or `Decimal` operand is cast to a `DECIMAL` as wide as the operand, so
  `increment: "1"` on a BIGINT past 2^53, or on a `decimal(30, 10)`, keeps every digit rather
  than going through MySQL's DOUBLE string-to-number conversion
- A SQLite `blob({ mode: 'bigint' })` column stores its value as text in a BLOB. Its
  operations read that text as a 64-bit integer, compute in SQLite's integer arithmetic and
  write the result back in the same form; a result outside the 64-bit range raises SQLite's
  `integer overflow` error, and `divide: 0` a `GraphQLError`, instead of storing a wrong value
