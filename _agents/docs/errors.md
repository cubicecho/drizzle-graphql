# Errors

What a generated resolver's errors look like, the codes they carry, how `onError` changes them, and when a `null` in a write is an error.

- [What an error carries](#what-an-error-carries)
- [Null and generated columns in a write](#null-and-generated-columns-in-a-write)

Database drivers put a lot into an error message. Drizzle rethrows them with the full SQL
statement and its bound parameters attached, and Postgres itself names the table, the column
and the constraint that was violated. None of that belongs in a GraphQL response, so by
default every error a generated resolver throws is passed through a sanitizer:

- errors drizzle-graphql raises itself (`Unable to update with no values specified!`,
  `Field 'x' is not a valid date!`, filter misuse, …) are written for the client and pass
  through unchanged
- anything else becomes `Internal server error` with `extensions.code:
  "INTERNAL_SERVER_ERROR"`, and the original is kept on the error's `originalError` so a
  server-side logger can still see it

`onError` overrides this. Return an error to surface that one, or return nothing to let the
default apply — which makes it a pure logging hook:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  onError: (error) => {
    console.error('drizzle-graphql resolver failed', error);
    // no return value: the default sanitizing still applies
  },
});
```

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { GraphQLError } from 'graphql';
import { db } from './database';

// A database failure arrives as a GraphQLError. Its `originalError` is Drizzle's error, and the
// driver's own is the `cause` of that. 23505 is PostgreSQL's unique violation.
const isUniqueViolation = (error: unknown) => {
  const drizzleError = error instanceof GraphQLError ? error.originalError : error;
  return drizzleError instanceof Error && (drizzleError.cause as { code?: string } | undefined)?.code === '23505';
};

export const { schema } = buildSchema(db, {
  onError: (error) =>
    isUniqueViolation(error)
      ? new GraphQLError('That record already exists', { extensions: { code: 'CONFLICT' } })
      : undefined,
});

// Surface raw database errors, in development only.
export const development = buildSchema(db, { onError: (error) => error as Error });
```

The hook covers root queries and mutations, relation and aggregate fields, and the
standalone `entities.fieldResolvers`. The default is exported as `defaultErrorMapper` if you
want to fall back to it explicitly.

## What an error carries

Every error the library raises itself carries its context as data, so nothing downstream has
to match on prose:

```json
{
    "message": "'where' matched more than one row — nothing was written!",
    "path": ["updateUsersSingle"],
    "extensions": {
        "code": "DRIZZLE_MULTI_ROW_MATCH",
        "drizzle": { "table": "users", "operation": "update", "field": "updateUsersSingle" }
    }
}
```

- `code` classifies the failure — `DRIZZLE_MULTI_ROW_MATCH`, `DRIZZLE_WHERE_REQUIRED`,
  `DRIZZLE_LIMIT_EXCEEDED`, `DRIZZLE_NO_VALUES`, `DRIZZLE_INVALID_FILTER`,
  `DRIZZLE_INVALID_CURSOR`, `DRIZZLE_INVALID_INPUT_VALUE`, and so on. The full union is
  exported as `DrizzleErrorCode`.
- `drizzle` says what it was about: the Drizzle schema key of the `table`, the `operation`,
  the generated `field`, and the `relation` for a relation field. The type is exported as
  `DrizzleErrorContext`.

A value the request could not supply is `DRIZZLE_INVALID_INPUT_VALUE` — a `Date` or `DateTime`
that does not parse, a `BigInt` argument that is not an integer, a malformed JSON column value, a negative
`limit` or `offset` — and a write
naming something that is not a column of its table is `DRIZZLE_UNKNOWN_COLUMN`. The mirror
image, a stored value the scalar transporting it cannot represent, is
`DRIZZLE_UNREPRESENTABLE_VALUE`; it says the data is out of range, not that the request was
wrong.

The `drizzle` block is only on errors raised from inside a field. An argument rejected while
GraphQL coerces the request — a `BigInt` variable that is not an integer, say — is rejected
before any resolver runs, so it carries its `code` but no `drizzle` and no `path`.

The **generated** field name is in `extensions.drizzle.field` rather than in the message on
purpose. A schema that republishes these fields under other names — `RenameRootFields`, a
stitched gateway, a hand-written façade — renames the schema, not the inside of a message, so
a message naming `updateUsersSingle` would be telling a client about a field it has never
heard of. The name the client asked for is in `path`, already correct under any rename.

Driver errors are not classified: they are sanitized as above and keep
`code: "INTERNAL_SERVER_ERROR"` with no `drizzle` block, which is also how `onError` can tell
the two apart without inspecting messages.

## Null and generated columns in a write

An `update`'s `set` giving a `NOT NULL` column an explicit `null` is `DRIZZLE_NOT_NULL`, and the
error names the column. Every field of an update input is nullable — that is what makes a partial
`set` possible — so the nullability says nothing about the column, and an update has no default to
fall back on: `null` there can only mean "write null". Nothing is written, including the rest of
the `set`. To leave a column alone, omit it.

An **insert** reads the same `null` the other way. A `NOT NULL` column's field
on a create input is non-null unless the database, drizzle, or a nested `create` can fill it in,
so the only nulls that reach a resolver are ones the schema offered as "I am not supplying this" —
and they let the default apply, which is what makes `id: $id` with a null variable insert a new
row. A `NOT NULL` column with nothing to fill it is rejected while GraphQL coerces the request.
Upserts take the create input, so they follow the insert rule.

A column the database always computes — `generatedAlwaysAs(...)` (stored or virtual, on every
dialect) or PostgreSQL's `generatedAlwaysAsIdentity()` — is in no write input: not create,
update, upsert, `onConflict.update`, field-update operations or a nested `create`. It still reads,
filters and orders like any other column. An identity `generatedByDefaultAsIdentity()` column stays
writable, and optional on create.
