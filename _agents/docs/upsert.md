# Upsert

`features.upsert` adds mutations that insert rows or update the ones already holding the same unique key, with a per-request `onConflict`.

- [A null key is an absent key](#a-null-key-is-an-absent-key)

`features.upsert` adds a pair of mutations per table that insert rows, or update the ones
that already exist:

```graphql
mutation {
    upsertUsersSingle(values: { id: 1, name: "Dan", email: "dan@example.com" }) {
        id
        name
    }
}
```

With no `onConflict`, a conflict on the **primary key** overwrites every column the request
supplied. `onConflict` changes that:

```graphql
mutation {
    upsertUsers(
        values: [
            { email: "dan@example.com", name: "Dan", visits: 1 }
            { email: "sam@example.com", name: "Sam", visits: 1 }
        ]
        onConflict: {
            target: [email] # must be a unique constraint; defaults to the primary key
            action: UPDATE # or NOTHING, to keep the existing row
            update: [name] # columns to overwrite; defaults to every supplied column
            where: { isConfirmed: { eq: true } } # only overwrite rows that match
        }
    ) {
        id
        name
    }
}
```

- A batch upsert updates each row with **its own** values (`excluded.<column>`), not with
  the last row's
- Columns the request did not supply are never overwritten — a partial upsert does not null
  out the rest of the row. Listing an unsupplied column in `update` is an error rather than
  a silent no-op
- That holds per row: a batch whose rows supply different columns is split into one
  statement per run of consecutive rows that write the same columns, run in one transaction
  (on a synchronous SQLite driver such as better-sqlite3 too), so a row that left a column out
  keeps it. The rows come back in the order they were sent
- `target` must match one of the table's unique constraints exactly; anything else is
  rejected with the list of valid targets, instead of the database's opaque "no unique or
  exclusion constraint matching" error
- `target` can be a partial unique index — the `WHERE deleted_at IS NULL` companion of
  [soft delete](soft-delete.md), say. Its predicate goes into `ON CONFLICT (…) WHERE …`, so a
  conflict is detected only against the rows the index covers. On SQLite the predicate is
  written with its values inline (SQLite matches it to the index as written, so
  `status = 'active'` works), and `action: NOTHING` on such a target is spelled as an update
  that matches no row, since SQLite cannot parse the predicate before `DO NOTHING`
- `contextValues` columns are never overwritten on conflict — see
  [columns the server owns](row-scoping.md#columns-the-server-owns) — and neither are the columns
  [`exclude.inputs`](excluding.md#columns-clients-may-read-but-not-write) leaves out of updates
- `action: NOTHING` inserts nothing and returns nothing for the conflicting row. An `UPDATE`
  with no columns left to write degrades to the same thing
- `values` is the same `Create<Type>Input` the insert mutations take, so turning `insert`
  off does not remove it. With [nested writes](nested-writes.md) on, a table with writable
  relations takes `Upsert<Type>Input` instead — see [Nested upserts](nested-writes.md#nested-upserts)

## A null key is an absent key

Which half of an upsert runs is decided by the key the request supplies, but a GraphQL client
cannot leave an input field out based on a variable's value. So one document carries both
halves with one nullable variable:

```graphql
mutation Save($id: Int, $name: String!) {
    upsertUsersSingle(values: { id: $id, name: $name }) {
        id
    }
}
```

`$id: null` inserts a new row; `$id: 1` overwrites row 1. An explicit `null` for a NOT NULL
column is treated as if the field had been left out, so the column's default fills it in —
the column cannot store null, so null cannot have been meant as the value to write. It works
the same for a database default (`serial`, `defaultRandom()`), a drizzle-side one
(`$defaultFn`), the plain `create*` mutations, and a batch where only some rows carry a key.

The key has to have *something* to fill it in: a primary key declared with no default at all
stays non-null on the create input, so a nullable variable in that position is a validation
error at query time rather than a NOT NULL violation from the database.

Dialect differences:

- **PostgreSQL** and **SQLite** — the full surface above. A table with no primary key and no
  unique constraint has nothing to conflict on, so it gets no upsert mutations at all
- **MySQL** — `ON DUPLICATE KEY UPDATE` fires on whichever unique key was violated and takes
  no predicate, so `<Type>OnConflict` there has only `action` and `update`. Because the
  conflict can be on any unique key, the default overwrite leaves out the primary key as well
  — copying a new row's key over the conflicting row's would move it. `action: NOTHING`
  becomes a no-op `ON DUPLICATE KEY UPDATE <key> = <key>` rather than `INSERT IGNORE`, so
  only a duplicate key is skipped: a value too long for its column or a foreign-key violation
  still fails the write. The mutations return `MutationReturn` like every other MySQL
  mutation

The build-wide `conflictDoNothing` option is deprecated in favour of this: it applies to every
`create*` mutation with no way for a request to opt out. `onConflict: { action: NOTHING }` is
the per-request replacement.
