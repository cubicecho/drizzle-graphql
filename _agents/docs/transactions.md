# Transactions

Make several mutations in one request atomic, either with `transactions: 'auto'` or by putting your own transaction on the GraphQL context.

Each resolver runs its statements on the database the schema was built from, so by default a
request that fires several mutations commits each one separately and a failure halfway leaves
the earlier ones in place. There are two ways to make a request atomic.

## Letting the library open one

`transactions: 'auto'` opens `db.transaction()` once per request whose document selects more
than one root mutation field, and runs every mutation field — plus the reads nested under
them — inside it:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, { transactions: 'auto' });

// Or, to change the safety timeout:
export const strict = buildSchema(db, { transactions: { mode: 'auto', timeoutMs: 10_000 } });
```

The transaction commits when the last mutation field completes and rolls back if any of them
fails; mutation fields after a failure fail fast instead of running against a rolled-back
transaction. A document with one mutation field or none opens nothing, so ordinary requests
are untouched.

- The driver must support `db.transaction()` — `neon-http` does not. For SQLite only an
  asynchronous driver can hold a transaction open across resolvers, and `buildSchema`
  throws for a synchronous one rather than failing at request time
- The transaction belongs to one execution, so a reused context object, a cached document
  or no context at all never carries it into the next request, and two executions handed one
  context object at the same time each get their own. It is kept off the context:
  `drizzleExecutorKey` only ever holds an executor you put there yourself
- `timeoutMs` (default `30000`) rolls back an abandoned transaction, e.g. when the host
  server stopped calling resolvers because of a non-null completion error, instead of
  leaking the connection. It must be a positive integer up to `2147483647` (the longest
  delay `setTimeout` honours), or `Infinity` to turn the timer off; `buildSchema` throws for
  anything else. With the timer off an abandoned transaction keeps its connection, so prefer
  a finite value. Fields after a timeout fail with `DRIZZLE_TRANSACTION_ABORTED`, naming the
  timeout as the cause
- A root field whose arguments fail to coerce is answered with an error without its resolver
  running, so it is not waited for: the transaction commits once the other fields complete
- A document that mixes in mutation fields this build did not generate is left alone: their
  completion cannot be tracked, so no transaction is opened
- It never nests — an executor supplied on the context wins, as below
- A single mutation field can still run in a transaction of its own when it carries a
  nested write or its table has an `onWrite` hook — those open one regardless of this
  setting

## Supplying your own executor

To control the boundary yourself, open a transaction and put it on the GraphQL context under
the exported `drizzleExecutorKey`:

```ts
import { buildSchema, drizzleExecutorKey } from '@vantreeseba/drizzle-graphql';
import { graphql } from 'graphql';
import { db } from './database';

const { schema } = buildSchema(db);

export const run = (source: string, variableValues: Record<string, unknown>) =>
  db.transaction(async (tx) => {
    const result = await graphql({ schema, source, variableValues, contextValue: { [drizzleExecutorKey]: tx } });

    if (result.errors?.length) throw new Error('rolling back', { cause: result.errors });
    return result;
  });
```

Every generated resolver reads the key at resolve time, so queries, mutations, aggregates
and relation field resolvers all run on the executor you supply and see its uncommitted
rows. With no key on the context, everything falls back to the build-time database, which
is what an ordinary request does.

The value does not have to be a transaction — any object with the same interface works, for
example a pooled connection bound to a tenant, or a logging proxy around `db`. Because the
key is created with `Symbol.for`, the ESM and CJS builds of this package agree on it when
both end up loaded in one process.

The commit is yours, so a write hook's [`onCommit`](write-hooks.md#side-effects-outside-the-database)
callbacks wait on the context object until you call `runCommitCallbacks(contextValue)` after
committing, or `discardCommitCallbacks(contextValue)` after rolling back.
