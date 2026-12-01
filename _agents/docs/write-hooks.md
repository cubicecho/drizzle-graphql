# Write hooks

`onWrite` runs your code inside a mutation's transaction, before or after the statement, and can defer work until the commit.

- [Hooks per operation](#hooks-per-operation)
- [Which columns `rows` holds](#which-columns-rows-holds)
- [Nested writes and hooks](#nested-writes-and-hooks)
- [Side effects outside the database](#side-effects-outside-the-database)

`onWrite` runs a hook **inside the mutation's transaction**, so its writes commit or roll back
with the mutation itself. That is the position an audit row, an outbox row or a denormalized
counter needs, and the one a `graphql-middleware` wrapper cannot occupy — a wrapper sits
outside the resolver, so its after-position is after the commit.

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';
import { auditLog } from './schema';

export const { schema } = buildSchema(db, {
  onWrite: {
    posts: {
      after: async ({ table, operation, rows, tx }) => {
        await tx.insert(auditLog).values(rows.map((row) => ({ table, operation, rowId: row.id })));
      },
      // Every row carries `id`, even when the client's mutation did not select it.
      columns: ['id'],
    },
  },
});
```

A bare function is the **`after`** hook — the position that has rows. `{ before, after }` names
them explicitly:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { eq } from 'drizzle-orm';
import { db } from './database';
import { orgs } from './schema';

export const { schema } = buildSchema(db, {
  onWrite: {
    posts: {
      insert: {
        // Reads inside the same snapshot the write will use.
        before: async ({ args, tx }) => {
          const [first] = [args.values].flat();
          const [parent] = await tx.select().from(orgs).where(eq(orgs.id, first.orgId));
          if (!parent) throw new Error('org went away');
        },
        after: async ({ rows }) => {
          console.info('inserted', rows.length);
        },
      },
    },
  },
});
```

Registering a bare function (or a positions object) at the top level applies it to every table;
anything else is read as a table map keyed by the **Drizzle schema key**, and a name that
matches nothing throws at build time.

## Hooks per operation

A registration can also hold **operation keys** — `insert`, `update`, `updateMany`, `upsert`,
`delete`, `restore` — each taking the same shape as a table does (a bare `after` function, or
`{ before, after, columns }`), for that operation only:

```ts
import { buildSchema, type WriteHook } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const audit: WriteHook = async ({ table, operation, rows }) => console.info(table, operation, rows.length);
const refuseIfPublished: WriteHook = async ({ args }) => {
  if (args.where?.published) throw new Error('published posts stay');
};
const stampUpdatedBy: WriteHook = async ({ rows }) => console.info(rows.map((row) => row.id));

export const { schema } = buildSchema(db, {
  onWrite: {
    posts: {
      after: audit, // every operation
      delete: { before: refuseIfPublished }, // deletes only
      update: { after: stampUpdatedBy, columns: ['id'] }, // updates only
    },
  },
});

// Top level, operation keys alone: every table, deletes only.
export const everyTable = buildSchema(db, { onWrite: { delete: audit } });
```

- **Both levels run.** Positions beside the operation keys (`after: audit` above) still apply
  to every operation. Where both cover an operation, the every-operation hook runs first and
  the operation's own second, at each position — so a delete above runs `refuseIfPublished`
  before the statement and `audit` after it, and an update runs `audit` then
  `stampUpdatedBy`. Hooks are side effects, not
  settings, so a narrower key adds to the shared one rather than replacing it: an audit hook
  cannot be switched off for one operation by accident.
- **`payload.operation`** is always the operation that ran, so it equals the key a hook was
  registered under. The [count mutations](generated-operations.md#row-counts-instead-of-rows) run the `update` /
  `delete` keys; a [nested write](#nested-writes-and-hooks) runs the key for the operation
  its statement performs on the table it writes (`insert` for a nested `create`, `update`
  for a key moved on the target, `insert` / `delete` / `restore` on a junction).
- **`columns` belongs to the `after` beside it.** An operation's `columns` needs that
  operation's `after`; a table-level `columns` needs the table-level `after`. Both are added
  to the operation's `RETURNING`, so each `after` that runs is handed the union.
- **The top level** reads an object of operation keys alone as the every-table form
  (`{ delete: auditDelete }`), and positions with operation keys likewise (`{ after: audit,
  delete: { before: guard } }`). If any key names a table, it stays a table map, so a table
  whose schema key happens to be `update` still means that table. An every-table form cannot
  also name a table: register per table instead.
- **An operation with no hook has none.** It runs as an unhooked write, and is not forced into
  a transaction for a hook that only covers other operations.
- **The build fails** for a key that is neither a position nor an operation, an operation key
  nested inside another, an operation value that is not a function or positions object,
  `columns` without an `after` beside it, an unknown column, and a `restore` key on a table
  that does not [soft-delete](soft-delete.md) (it has no restore to hook). The every-table form
  skips `restore` on tables that cannot restore.
- **`null` means no hook**, wherever a hook, `columns` or an operation key goes, so
  `before: isProduction ? check : null` works.

## Which columns `rows` holds

The statement's `RETURNING` list is built from the client's selection, so by default a row
holds only the columns the mutation's document asked for (plus any key a selected relation or a
nested write needed). A hook that reads a column the client may not select — `row.id` above, or
the `personId` an `addresses` hook needs to bump its person's revision — names it in `columns`:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  onWrite: {
    addresses: {
      after: async ({ rows }) => console.info(rows.map((row) => [row.id, row.personId])),
      columns: ['id', 'personId'],
    },
    contactInfos: {
      after: async ({ rows }) => console.info(rows), // every row has every column
      columns: 'all',
    },
  },
});
```

- The names are **column keys** — the property names on the Drizzle table object, which is
  what `rows` is keyed by. An unknown name throws at build time, and so does `columns` on a
  registration with no `after` hook (only `after` is handed rows).
- On a top-level registration, a named column must exist on **every** table; `'all'` always
  works.
- The columns are added to `RETURNING` for every write the hook is attached to: insert, upsert,
  update, `updateMany`, delete and restore. A delete's rows are the rows it removed.
- The [count mutations](generated-operations.md#row-counts-instead-of-rows) fire the hooks as `update` / `delete`.
  The client selects nothing there, so an `after` hook's rows hold exactly its `columns`, or
  just the primary key when it names none — the one `RETURNING` those mutations pay for.
- **The client's response is unchanged.** Columns the hook asked for but the client did not
  select are taken back off before the rows are mapped, so they reach neither the response nor
  a custom resolver calling the generated one. The hook gets its own copy of the rows.
- **MySQL** has no `RETURNING`, so its mutations return no rows and `columns` has nothing to
  add to: `rows` stays empty there. The names are still checked at build time.

The payload:

| Field | |
| --- | --- |
| `table` | Drizzle schema key of the table being written |
| `operation` | `'insert' \| 'update' \| 'updateMany' \| 'upsert' \| 'delete' \| 'restore'` |
| `position` | `'before'` or `'after'` |
| `single` | whether the field writes one row or a list |
| `args` | the field's GraphQL arguments, as the resolver received them |
| `rows` | the post-write rows **as the database returned them**, before the output mapper — the selected columns plus the hook's [`columns`](#which-columns-rows-holds) |
| `context`, `info` | the GraphQL context value and resolve info |
| `tx` | the executor the mutation ran on |
| `nested` | `{ parentTable, relation, op }` when a [nested write](#nested-writes-and-hooks) wrote the rows; `undefined` at the mutation field's own table |

- **`tx` is the executor the mutation itself used** — one you supplied under
  `drizzleExecutorKey`, the request's auto-transaction, or, for a field that would otherwise
  have run unwrapped, a transaction opened for it *because* the hook is there. The hook does
  not have to know which.
- **Throwing rolls the mutation back.** A hook that can only log is what a logging plugin
  already does.
- **`before` runs once the arguments have passed.** A request its arguments alone make
  invalid — no values, a missing or match-everything `where`, an unknown column, a bad field
  update operation, nested input or `onConflict` — is refused without calling it, on every
  write. Checks that read the database (a `Single` write's one-row match, a nested
  `connect`'s match) run after it, since the hook may write first.
- **SQLite needs an asynchronous driver** (libsql, D1). A synchronous one (better-sqlite3,
  `node:sqlite`) commits before an awaited hook runs, so a throw could not roll anything
  back; `buildSchema` throws for `onWrite` on one, as it does for `nestedWrites` and
  `transactions: 'auto'`.
- **`rows` is empty** at the `before` position, and on MySQL, whose mutations return no rows.
  The `before` position and `args` still work there.
- With `nestedWrites`, the hooks of **every table a nested write reaches** fire too —
  below.

## Nested writes and hooks

A nested `create` / `connect` / `disconnect` / `set` runs the `before` and `after` hooks of the
table its statement writes, on the same `tx`, with `payload.nested` saying where it came from:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { eq } from 'drizzle-orm';
import { db } from './database';
import { projects } from './schema';

export const { schema } = buildSchema(db, {
  features: { nestedWrites: true },
  onWrite: {
    todos: {
      after: async ({ rows, nested, tx, context }) => {
        // createProjectsSingle(values: { …, todos: { create: [ … ] } }) arrives here as
        // operation: 'insert', nested: { parentTable: 'projects', relation: 'todos', op: 'create' }
        if (!nested) return;
        for (const row of rows) {
          const [project] = await tx.select().from(projects).where(eq(projects.id, row.projectId));
          if (project?.ownerId !== context.userId) throw new Error('not your project');
        }
      },
      columns: ['projectId'],
    },
  },
});
```

| Nested input | `table` | `operation` |
| --- | --- | --- |
| `create` | the target | `insert` |
| `connect` / `disconnect` / `set`, key on the target | the target | `update` (the foreign key moved; nothing is deleted) |
| `connect` / `disconnect`, key on the parent | — | no target hook: only the parent's row changes, and its own hook sees that |
| many-to-many `connect` | the junction | `restore` (marked links, on a soft-deleting junction), then `insert` |
| many-to-many `disconnect` | the junction | `delete` (a soft-deleting junction's rows are marked) |
| many-to-many `set` | the junction | `delete` (the old links), then `restore` and `insert` (the new ones) |

- **`nested`** is `{ parentTable, relation, op }` — the Drizzle schema key of the table whose
  input carried the relation field, the relation's name, and which of its inputs this is.
  It is `undefined` at the mutation field's own table, so a hook that only cares about root
  writes starts with `if (payload.nested) return`
- **One call per input and operation**, not per row: a nested `create` of three rows is one
  `insert` call with three rows, and an update whose `where` matched several parents hands
  the hook every child it wrote across all of them. A to-one `connect` that also detaches
  the row attached before is one `update` call holding both rows; a detached row's key is
  `null`
- **`rows`** hold the table's primary key and the join column(s) the statement changed — a
  nested write has no client selection of its own — plus whatever the hook names in
  `columns`
- **`args`, `context` and `info`** are the root mutation field's; **`single`** says whether the
  relation is a to-one
- **`before`** runs ahead of that input's first statement, **`after`** once its last has
  returned, and both inside the transaction every nested write opens — so a hook on a child
  table can roll the whole tree back, the parent row included, even when the root field has
  no hook of its own

## Side effects outside the database

An `after` hook runs **before the commit**, as soon as its statement returns. If anything later
fails — a sibling nested write, another hook, a later mutation field under
[`transactions: 'auto'`](transactions.md), or the caller's own transaction — the database writes
roll back, but an email sent, a message queued or a webhook called from the hook stays sent.
Nested writes make this easy to hit: a parent-side nested `create` runs its `after` hook before
the parent row is written, inside a savepoint that can still roll back.

Write the side effect as a row through `tx` instead — an **outbox** — and deliver it from a
worker that reads only committed rows:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';
import { outbox } from './schema';

export const { schema } = buildSchema(db, {
  onWrite: {
    orders: {
      insert: {
        // Commits or rolls back with the order itself.
        after: async ({ rows, tx }) => {
          await tx.insert(outbox).values(rows.map((row) => ({ kind: 'order-created', orderId: row.id })));
        },
        columns: ['id'],
      },
    },
  },
});
// Elsewhere: poll `outbox` (or LISTEN/NOTIFY, or a CDC stream), send, then mark each row sent.
```

The outbox is the strongest option: the side effect is recorded atomically with the write, and
a worker that crashes halfway retries it. When the effect does not need that guarantee, defer it
with **`payload.onCommit(fn)`** instead, which every hook payload carries at both positions and
on nested statements. `fn` runs **after the transaction commits** and is **dropped, never run,
when it rolls back** — the hook throwing, a later hook or nested write failing, a parent-side
`create` whose savepoint rolls back, a later mutation field failing under `transactions: 'auto'`,
or that transaction timing out:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const sendOrderConfirmations = async (ids: number[]) => console.info('confirming', ids);

export const { schema } = buildSchema(db, {
  onWrite: {
    orders: {
      insert: {
        after: ({ rows, onCommit }) => {
          onCommit(() => sendOrderConfirmations(rows.map((row) => row.id)));
        },
        columns: ['id'],
      },
    },
  },
});
```

Which commit a callback waits for depends on where the field ran:

| The field ran on | Callbacks run |
| --- | --- |
| a transaction the library opened for it (every hooked field gets one) | once that transaction commits |
| the [auto-transaction](transactions.md#letting-the-library-open-one) of a multi-field document | once, after it commits, before the last mutation field resolves |
| `db`, with no transaction of its own (a root without hooks whose nested write fires a hooked table's hooks, inside the nested write's own transaction) | once the field's write has returned |
| an [executor you supplied](transactions.md#supplying-your-own-executor) | when you call `runCommitCallbacks(context)` |

- **In registration order**, one after another: each starts once the one before has settled
- **The field resolves after they settle**, so the response is sent once the side effects
  have run (and a serverless runtime is not frozen before they do). To not wait, start the
  work without returning its promise: `onCommit(() => { void notify() })`
- **A callback that throws does not fail the mutation** — the commit has already happened.
  The error is logged with `console.error` and the remaining callbacks still run. Catch
  inside the callback to report it your own way
- Call `onCommit` while the hook runs; calling it later, once the write has committed or
  rolled back, throws

Under your own executor the library cannot see the commit, so the callbacks queue on the
**context object** (the one handle both sides hold) until you run or discard them:

```ts
import {
  buildSchema,
  discardCommitCallbacks,
  drizzleExecutorKey,
  runCommitCallbacks,
} from '@vantreeseba/drizzle-graphql';
import { graphql } from 'graphql';
import { db } from './database';

const { schema } = buildSchema(db);

export async function run(source: string) {
  const contextValue = { [drizzleExecutorKey]: undefined as unknown };
  try {
    await db.transaction(async (tx) => {
      contextValue[drizzleExecutorKey] = tx;
      const result = await graphql({ schema, source, contextValue });
      if (result.errors?.length) throw new Error('rolling back', { cause: result.errors });
    });
  } catch (error) {
    discardCommitCallbacks(contextValue);
    throw error;
  }
  await runCommitCallbacks(contextValue);
}
```

- The queue collects every execution that ran with that context object until you flush it,
  so several `graphql()` calls inside one transaction flush once. `runCommitCallbacks` clears
  it before the first callback starts
- A mutation field that fails drops the callbacks it queued even here, since you will
  normally roll back on its error
- `runCommitCallbacks` runs every callback, then rejects with an `AggregateError` of
  whatever threw, so you decide how to report it
- The queue is held weakly by the context object: one you never flush is dropped with the
  context, not kept forever
