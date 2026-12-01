# Nested writes

`features.nestedWrites` adds relation fields to the write inputs, so a row and the rows it is related to are written in one mutation and one transaction.

- [Nested upserts](#nested-upserts)
- [A relation's own `where`](#a-relations-own-where)
- [The target table's own rules](#the-target-tables-own-rules)
- [Choosing per relation](#choosing-per-relation)
- [Many-to-many relations](#many-to-many-relations)

`features.nestedWrites` adds a field per writable relation to every create and update input,
so a row and the rows it is related to can be written in one mutation:

```graphql
mutation {
    createPostsSingle(
        values: {
            title: "Hello"
            author: { connect: { email: { eq: "dan@example.com" } } }
            comments: { create: [{ body: "First" }, { body: "Second" }] }
        }
    ) {
        id
        author {
            name
        }
    }
}
```

Every relation field offers `create` and `connect`; on the update input, a relation whose
foreign key is nullable also offers `disconnect` and — for a to-many relation — `set`:

```graphql
mutation {
    updateUsersSingle(
        where: { id: { eq: 1 } }
        set: { posts: { set: [{ isPublished: { eq: true } }], create: [{ title: "New" }] } }
    ) {
        id
    }
}
```

- `connect`, `disconnect` and `set` take the target's own `Filters` input — a list of them
  on a to-many relation, a single one that must match exactly one row on a to-one — so they
  select rows the same way a query does. A to-one `connect` that matches no row, or several,
  fails with `DRIZZLE_NESTED_WRITE_INVALID` before anything is detached. A to-one
  `disconnect` is just `disconnect: true`, since there is only one row to detach. A filter
  that matches everything is rejected rather than attaching the whole table
- `set` replaces the relation wholesale — everything attached is detached first, then the
  filters attach. It runs before `create`, so a row created in the same write survives it
- A to-one relation takes one operation at a time (`connect` **or** `disconnect` **or**
  `create`), and attaching to it detaches whatever was there
- `disconnect` and `set` only exist where the foreign key is nullable; there is no way to
  detach a row whose key is `NOT NULL`. So on a to-one whose `NOT NULL` key lives on the
  target, `connect` and `create` fail with `DRIZZLE_NESTED_WRITE_INVALID`, changing nothing,
  while a different row is attached: delete that row or move it to another parent first.
  Connecting the row already attached is a no-op, and connecting a row another parent holds
  moves it, as long as this parent has none
- A column the relation fills in becomes nullable on the create input — with
  `author: { create: … }` available, `authorId` is one of two ways to supply it
- Nesting is one level deep: the row a nested `create` inserts takes columns only, and the
  join column is left off, since the write it is part of sets it
- The generated input types are `<Type><Relation>NestedCreateInput`,
  `<Type><Relation>NestedUpdateInput` and `<Type><Relation>NestedUpsertInput` for the
  operations, and
  `<Type><Relation>NestedCreatePayloadInput` for the row a `create` inserts — all named
  outside the root input namespace, so a relation whose name spells a sibling table's
  (`item.type` beside a table named `itemType`) is not a collision
- Many-to-many (`.through()`) relations are written through their [junction table](#many-to-many-relations)
- The whole tree runs in one transaction — a savepoint when the request already carries one
  — so a failure anywhere leaves nothing behind
- A `set` that carries only relation fields is a valid update: it changes what the row is
  attached to without rewriting the row
- When the parent write produces no row — an update whose `where` matched nothing, an
  insert or upsert a conflict turned into a no-op — whatever a parent-side `create` inserted
  for it is rolled back too, so no orphan is left. In a batch only that entry is undone
- An upsert whose conflict branch does not write the parent's join column (an
  `onConflict.update` that leaves it out) would update the existing row without attaching
  what a parent-side `create` or `connect` produced. That fails with
  `DRIZZLE_NESTED_WRITE_INVALID` and rolls the write back; list the column in
  `onConflict.update`, or leave `update` unset so every supplied column is written
- The returned rows reflect the nested write: on a self-referencing relation
  (`reports: { connect: … }` on the row itself), where a child-side statement rewrites the
  parent row, the parent rows are read back after it
- A relation joining on more than one column per side gets no nested-write field: setting
  one key would leave the rest of the join (a tenant column, say) unmatched and unwritten
- A one-to-one whose key on the target is also the target's primary key (a `profiles` table
  keyed by `user_id`) never has that key rewritten by `connect`: moving a row's primary key
  is not attaching it. `connect` accepts a row that already holds the parent's key, as a
  no-op, and fails with `DRIZZLE_NESTED_WRITE_INVALID` for any other row. `create` still
  inserts the related row with the parent's key

## Nested upserts

With `features.upsert` on as well, the upsert of a table that has writable relations takes
`Upsert<Type>Input`: the create input's columns, with relation fields that offer what the
update input's do. So one upsert can save a form whether or not its row exists yet, including
the tags the user removed:

```graphql
mutation Save($id: Int, $title: String!, $tagIds: [Int!]!) {
    upsertPostsSingle(values: { id: $id, title: $title, tags: { set: [{ id: { inArray: $tagIds } }] } }) {
        id
        tags {
            id
        }
    }
}
```

- On the **conflict branch** the operations run exactly as they do on `update<Table>`
- On the **insert branch** they run the same way against a row that has nothing attached
  yet: `set` only attaches, and `disconnect` finds nothing to detach
- The row and every nested statement run in one transaction, and the target tables'
  `onWrite` hooks fire for the nested statements as they do for create and update
- A conflict with a soft-deleted row updates nothing, as `update<Table>` matches nothing, so
  the nested operations do not run either and the mutation returns `null`
- A parent-side `disconnect` has to be written by the conflict branch, like a parent-side
  `connect`: an `onConflict.update` that leaves the join column out fails with
  `DRIZZLE_NESTED_WRITE_INVALID`
- On a parent-side relation whose `where` filters its target, the conflict branch writes
  the key as `update<Table>` does: a key pointing at a row the `where` hides stays in place.
  A `connect` that would replace it fails with `DRIZZLE_NESTED_WRITE_INVALID`, and a
  `disconnect` leaves it, exactly as on the update
- A table with no writable relation has nothing to add, so its upsert keeps
  `Create<Type>Input`. `derivedTypeNameMapper` names the new type with `kind: 'upsertInput'`

## A relation's own `where`

A relation declared with a `where` (`publishedPosts: r.many.posts({ …, where: { published: true } })`)
is written through the same way it is read: only the rows it shows.

- `disconnect`, `set`, and the detaching a to-one attach does, reach only rows that satisfy
  the `where` — `publishedPosts: { set: [] }` leaves the drafts attached. On a to-one whose
  key is on the parent, `disconnect` leaves a key that points at a row the `where` hides,
  and a `connect` that would replace such a key fails with `DRIZZLE_NESTED_WRITE_INVALID`
- `connect` and `set` attach only rows that satisfy it, so the relation shows what was
  attached. A to-one `connect` must match exactly one such row
- There is no `create`: the inserted row is attached whether or not it satisfies the
  `where`, and the relation could come back without it. Create it with its own mutation, or
  through a relation with no `where`
- A many-to-many `set` unlinks only the links to rows the `where` shows
- A relation that inherits its `where` from the other side (declared without `from` / `to`)
  filters the parent rather than the target. Writing through it on a parent row it is
  hidden for fails with `DRIZZLE_NESTED_WRITE_INVALID`. When the key is on the parent
  (`connect`, `create` or `disconnect` on a to-one), the row is judged as the write leaves
  it, so a write that also makes the row visible goes through

## The target table's own rules

A nested write is a write to another table, so it follows that table's rules, not just the
root field's:

- **`scope`** and **`softDelete`** narrow the rows `connect` / `disconnect` / `set` can
  reach — a many-to-many `set` keeps the links to rows it cannot reach — and
  **`contextValues`** stamp the rows a nested `create` inserts. A relation keyed on a
  `contextValues` column is not offered at all, and the payload of a nested `create` leaves
  out the context columns and the soft-delete marker, as the target's own create input does
- **`features`**: each nested input is generated only when the table it writes has that
  write turned on. Whatever is left out is noted on the console at build time, and a
  relation with nothing left loses its field altogether

  | Input | Needs, on the table it writes |
  | --- | --- |
  | `create` | the target's `insert` (and its `update` too on a to-one whose nullable key lives on the target, since attaching detaches the previous row) |
  | `connect` / `disconnect` / `set`, key on the target | the target's `update` |
  | `connect` / `disconnect`, key on the parent | nothing — only the parent's own row changes |
  | many-to-many `connect` | the junction's `insert` (and its `update` too when the junction soft-deletes, since linking again restores a marked link row) |
  | many-to-many `disconnect` | the junction's `delete` |
  | many-to-many `set` | the junction's `insert` and `delete` (and `update`, as for `connect`) |

  An excluded junction table takes its relation's inputs with it. A table whose writes are
  reserved for a hand-written mutation (`insert: false`) cannot be written
  by another table's nested `create` either
- **`exclude.inputs`**: an input that would write a key column
  [left out of that write](excluding.md#columns-clients-may-read-but-not-write) is left out too
- **`onWrite`**: the hooks of the table a nested statement writes run too — see
  [Nested writes and hooks](write-hooks.md#nested-writes-and-hooks)

## Choosing per relation

The target's own switches cannot say "keep this table's generated CRUD, but don't let other
tables write it": turning its `insert` off takes its own `create<Table>` away too. For that,
`nestedWrites` takes a predicate instead of `true`, asked once at build time for each input a
relation's shape allows:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const bench = new Set(['batches', 'batchLines', 'batchSteps']);

export const { schema } = buildSchema(db, {
  features: {
    nestedWrites: ({ table, target, op }) =>
      // the bench tables are written by their own mutations, or by each other
      !(bench.has(target) && !bench.has(table)) &&
      // link existing items, never create one underneath another write
      !(target === 'inventoryItems' && op === 'create'),
  },
});
```

| Argument | Is |
| --- | --- |
| `table` | the Drizzle schema key of the table whose input carries the relation field |
| `relation` | the relation's name, as declared on `table` |
| `target` | the table the nested statement writes: the related table, and for a `.through()` relation the far side, not the junction |
| `op` | `'create'`, `'connect'`, `'disconnect'` or `'set'` |

- `false` leaves that input out of the create, update and upsert inputs alike. A relation
  with nothing left loses its field, and a parent-side key no input can fill in any more
  is required again on the create input
- The predicate only narrows. An input the relation's shape does not allow (a many-to-many
  `create`, a `disconnect` on a NOT NULL key) is never asked about, and the target's
  `features`, `contextValues`, `scope` and `softDelete` still apply to what it lets through
- Nothing is noted on the console for what the predicate turns down; the build note lists
  only what the target's own switches took away
- Any predicate turns the feature on, so the MySQL and synchronous-SQLite checks reject it
  as they reject `true`

## Many-to-many relations

A relation declared with `.through()` is written by inserting and deleting rows of its
junction table, so nothing about the two rows being linked changes:

```graphql
mutation {
    updatePostsSingle(
        where: { id: { eq: 1 } }
        set: { tags: { set: [{ name: { inArray: ["news", "release"] } }] } }
    ) {
        id
    }
}
```

- It offers `connect` on the create input, and `connect`, `disconnect` and `set` on the
  update input. All three take the target's `Filters`, exactly as on a foreign-key relation
- `disconnect` and `set` are offered unconditionally here: unlinking deletes a junction row
  rather than writing `NULL` into a column that might be `NOT NULL`
- `connect` links every row its filters match and leaves already-linked rows alone, so
  re-connecting is a no-op rather than a unique-constraint error
- `disconnect` deletes only the links, never the rows they pointed at
- The junction's own `scope` and [soft delete](soft-delete.md) apply to its link rows, as they
  do when the relation is read (see [junction rows](soft-delete.md#junction-rows)): `disconnect` and `set`
  never unlink a row the request's junction scope hides, and `connect` does not count a
  hidden or marked link as already linked. On a soft-deleting junction, unlinking marks the
  link row rather than deleting it, as a delete of that table does, and linking a pair whose
  row is marked restores it rather than inserting a second one
- `set: []` unlinks everything and links nothing back, which is how a many-to-many relation
  is cleared. "Everything" is everything the request could have unlinked: links to rows
  outside the target's `scope`, soft-deleted, or hidden by the relation's own `where` stay
- There is no `create`: inserting a row *and* linking it is a write to two tables, and the
  link is what the relation field is for. Create the row with its own mutation, then
  `connect` it
- A relation is left out when its junction carries a further `NOT NULL` column with no
  default — a filter alone could not supply a value for it — unless every insert stamps that
  column anyway (a `contextValues` column, or a soft-delete marker); and when it is declared as a
  to-one, whose "exactly one" guarantee lives in the junction's constraints rather than in
  the relation

Dialect support: **PostgreSQL**, and **SQLite** on an asynchronous driver (libsql, D1). A
nested write reads back the key of the row it just wrote, which MySQL has no `RETURNING` for,
and interleaves awaited statements inside a transaction, which a synchronous SQLite driver
cannot do — `buildSchema` rejects both combinations rather than generating something that
half-works.
