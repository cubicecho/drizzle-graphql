# Scalars

Which GraphQL type each Drizzle column maps to, how its values travel, and how to override a column's type with `scalars` or `mapColumnType`.

- [Overriding a column's scalar](#overriding-a-columns-scalar)

Columns whose values don't fit a built-in GraphQL scalar get a named custom scalar, so the
generated SDL says what a field actually holds instead of falling back to `String`:

| Drizzle column                             | GraphQL type | Transported as                       |
| ------------------------------------------ | ------------ | ------------------------------------ |
| `json` / `jsonb` (and `mode: 'json'`)       | `JSON`       | the parsed value                     |
| `bigint` (`mode: 'bigint'` or `'string'`)   | `BigInt`     | a decimal string                     |
| `uuid`                                      | `UUID`       | a validated UUID string              |
| `timestamp` / `datetime` (either `mode`)    | `DateTime`   | an ISO-8601 string                   |
| SQLite `integer({ mode: 'timestamp' })` / `'timestamp_ms'` | `DateTime` | an ISO-8601 string       |
| `date` (either `mode`)                      | `Date`       | a `YYYY-MM-DD` string                |
| `numeric` / `decimal` (MySQL: signed or `unsigned`) | `Decimal` | a decimal string               |

```graphql
mutation {
    createDocumentSingle(values: { id: "11111111-1111-4111-8111-111111111111", payload: { tags: ["a"], views: 3 }, counter: "9007199254740993" }) {
        payload
        counter
    }
}
```

- **`JSON`** carries the value itself — objects, arrays, numbers, strings, `true`/`false`.
  Reads return the parsed value, not a stringified one, and writes take a literal or a
  variable rather than a string of JSON
- **`BigInt`** is always a decimal string in both directions, so values past
  `Number.MAX_SAFE_INTEGER` survive the round-trip. Integer literals are accepted on input;
  floats and non-numeric strings are rejected. Filters on it are `BigIntFilter` (number
  operators, no `like`)
- **`UUID`** validates the format on the way in, including inside `where` filters
- **`Decimal`** is a decimal string in both directions, so the precision the column declares
  is not lost to a JS float. Non-numeric and non-finite input is rejected
- **`Date`** is a calendar day — no time, no offset — and is the same type in every position
  a `date` column appears in: the object field, the create and update inputs, the
  `DateFilter` operands, aggregate `min` / `max` and group keys. It takes and returns an
  RFC 3339 `full-date` (`2026-09-15`) whichever `mode` the column is declared with; a
  `mode: 'date'` column is read back from its JS `Date` as the UTC day, so no server timezone
  shifts it. Input must name a real day: `2026-02-30`, `2026-13-45` and datetime strings like
  `2026-09-15T10:00:00Z` are rejected. With `graphql-codegen`, map it as
  `scalars: { Date: 'string' }`
- **`DateTime`** is an instant, and is likewise the same type in every position a Postgres
  `timestamp`, MySQL `timestamp` / `datetime` or SQLite integer timestamp column appears in, with `DateTimeFilter` in
  filters, whichever `mode` the column is declared with. It returns an ISO-8601 string in UTC.
  MySQL stores these columns without an offset; the value is written and read as UTC
  (`2026-09-15T10:00:00Z` is stored as `2026-09-15 10:00:00`) whatever the Node process's
  timezone, the way drizzle itself treats them. Postgres `timestamp` without time zone is
  treated the same way, in both modes; `timestamptz` stores the instant, and its text in
  `mode: 'string'` (`2026-09-15 04:00:00-06`) is returned as the same instant in UTC. The
  scalar carries milliseconds, so a `timestamp(6)` value's microseconds are truncated on read
  and on write. A SQLite `integer({ mode: 'timestamp' })` or `integer({ mode: 'timestamp_ms' })`
  column is `DateTime` too; it stores the instant as epoch seconds or milliseconds. Seconds
  mode cannot hold a fraction, so it is floored (never rounded) on write —
  `2026-09-15T10:00:00.999Z` is stored as `1789466400` and reads back as
  `2026-09-15T10:00:00.000Z` — and filter operands on such a column are floored the same way,
  so `eq` with the value you wrote finds the row you wrote it to. The exceptions are `lt` and
  `gte`, which bound at the next whole second: `lt: "…T10:00:00.500Z"` includes the row stored
  at `…T10:00:00Z` and `gte` excludes it

Some columns map to built-in GraphQL types rather than a custom scalar:

| Drizzle column | GraphQL type | Transported as |
| --- | --- | --- |
| SQLite `integer()` (number mode) | `Float` | a JS number, exact up to 2^53 |
| MySQL `int({ unsigned: true })`, `serial()`; `bigint({ mode: 'number' })` (every dialect) | `Float` | a JS number, exact up to 2^53 |
| Postgres `bytea`, SQLite `blob({ mode: 'buffer' })` | `[Int!]` | the bytes, each 0–255 |
| Postgres `point` / `line` (tuple mode), PostGIS `geometry` (tuple mode), `vector`, `halfvec` | `[Float!]` | the tuple or vector |
| Postgres `point({ mode: 'xy' })`, `line({ mode: 'abc' })` | `JSON` | the object, `{ x, y }` / `{ a, b, c }` |

- **SQLite `integer()`** holds any 64-bit integer, a rowid primary key included, so it is a
  `Float`: GraphQL's `Int` is 32-bit and cannot serialize anything past 2^31. Drizzle reads
  the column as a JS number, so values are exact up to `Number.MAX_SAFE_INTEGER`; declare it
  `blob({ mode: 'bigint' })` (a `BigInt`) for more. Its `'boolean'` and `'timestamp'` modes
  keep `Boolean` and `DateTime`
- A **tuple** must have its type's length — 2 for a point, 3 for a line — or the write is
  rejected
- An **array column** (`bigint().array()`, `timestamp().array()`, …) is a list of its element
  type, and each element is converted as a single value would be, in writes and in the `has` /
  `hasSome` / `hasEvery` operands alike. On output the elements are nullable at every depth
  (`integer().array()` reads as `[Int]`), since a Postgres array can hold `NULL` elements; inputs
  and filter operands keep non-null elements (`[Int!]`)

The scalars are exported if you need them in a hand-written schema:

```ts
import {
  GraphQLBigIntString,
  GraphQLDate,
  GraphQLDateTime,
  GraphQLDecimalString,
  GraphQLJSON,
  GraphQLUUID,
} from '@vantreeseba/drizzle-graphql';

export const scalars = [
  GraphQLBigIntString,
  GraphQLDate,
  GraphQLDateTime,
  GraphQLDecimalString,
  GraphQLJSON,
  GraphQLUUID,
];
```

`GraphQLBigIntString` is the `BigInt` scalar — named for what it does rather than what it is
called in SDL, to avoid clashing with the language's own `BigInt`. `GraphQLDate` is this
library's own `Date` scalar, not `graphql-scalars`' (whose `parseValue` returns a JS `Date`).
`GraphQLDateTime` is `graphql-scalars`' `DateTime` with the same name, description, coercion and
messages, except that its errors are [coded](errors.md#what-an-error-carries) like `Date`'s.
It is a separate instance, so a hand-written schema combined with the generated one uses this
export rather than `graphql-scalars`' own; a `scalars` / `mapColumnType` override naming
`graphql-scalars`' instance is swapped for this one automatically. `GraphQLUUID` is the same:
`graphql-scalars`' `UUID` with coded errors, as a separate instance.

## Overriding a column's scalar

Built-in detection is a default, not a ceiling. `scalars` overrides named columns, and
`mapColumnType` applies a rule across every column at build time — the tool for a convention
("every `numeric` column is `Money`") or for a custom column type detection does not know:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { GraphQLScalarType } from 'graphql';
import { GraphQLEmailAddress } from 'graphql-scalars';
import { db } from './database';

const GraphQLMoney = new GraphQLScalarType({ name: 'Money', serialize: String, parseValue: String });

export const { schema } = buildSchema(db, {
  scalars: {
    users: { email: GraphQLEmailAddress }, // by table key, then column key
  },
  mapColumnType: (column) => (column.columnType === 'PgNumeric' ? GraphQLMoney : undefined),
});
```

Either may return a single scalar, or an `{ output, input }` pair when the read and write
types differ. `mapColumnType` returning `undefined` keeps the default, and a column matched
by both is decided by `scalars` alone.
