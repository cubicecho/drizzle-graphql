<!-- AI agents: read llms.txt and _agents/docs/ for the full, version-matched API. -->

# drizzle-graphql

Generate a GraphQL schema from a [Drizzle ORM](https://orm.drizzle.team) schema. Hand `buildSchema` your Drizzle database and it returns a ready-to-serve `GraphQLSchema`: list and single queries, filters, pagination, aggregates and mutations for every table, with relations that load without N+1 queries. It works with PostgreSQL, MySQL and SQLite.

The alternative is writing types, inputs and resolvers for every table by hand and keeping them in step with the database. Here the Drizzle schema is the only source. When the defaults aren't enough, options choose the operations, hide tables and columns, scope rows to the caller and hook into writes, and every generated piece is available to build a schema of your own.

## Install

```sh
npm install @vantreeseba/drizzle-graphql drizzle-orm@rc graphql graphql-scalars
```

The last three are peer dependencies. `drizzle-orm` has to be a 1.0 release candidate or later.

## Quick start

This one also needs a server and a database. The database is an in-memory PostgreSQL, so there is nothing to set up:

```sh
npm install graphql-yoga @electric-sql/pglite
```

Save it as `quick-start.mjs` and run `node quick-start.mjs`. With your own database, only the `db` changes.

```js
import { createServer } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { buildRelations, createRelationsHelper } from 'drizzle-orm';
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { createYoga } from 'graphql-yoga';

const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
});
const posts = pgTable('posts', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  authorId: integer('author_id').notNull(),
});

const r = createRelationsHelper({ users, posts });
const relations = buildRelations(
  { users, posts },
  {
    users: { posts: r.many.posts({ from: r.users.id, to: r.posts.authorId }) },
    posts: { author: r.one.users({ from: r.posts.authorId, to: r.users.id, optional: false }) },
  },
);

const client = new PGlite();
await client.exec(`
  CREATE TABLE users (id serial PRIMARY KEY, name text NOT NULL);
  CREATE TABLE posts (id serial PRIMARY KEY, title text NOT NULL, author_id int NOT NULL REFERENCES users);
`);

const db = drizzle({ client, relations });
const { schema } = buildSchema(db);

createServer(createYoga({ schema })).listen(4000, () => {
  console.info('Server is running on http://localhost:4000/graphql');
});
```

Open <http://localhost:4000/graphql> and try:

```graphql
mutation Add {
  createUsersSingle(values: { name: "Dan" }) { id }
  createPostsSingle(values: { title: "Hello", authorId: 1 }) { id author { name } }
}

query Find {
  users(where: { posts: { some: { title: { like: "Hel%" } } } }) { name posts { title } }
}
```

The generated schema has no authorization and no page-size limit. Read [security](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/security.md) and [limits](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/limits.md) before making it public.

## Documentation

- Start: [install](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/01-install.md), [generated operations](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/generated-operations.md), [naming](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/naming.md), [common mistakes](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/common-mistakes.md)
- Queries: [filtering](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/filtering.md), [JSON filtering](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/json-filtering.md), [ordering and pagination](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/pagination.md), [aggregates](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/aggregates.md), [relations](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/relations.md)
- Writes: [upsert](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/upsert.md), [nested writes](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/nested-writes.md), [atomic updates](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/atomic-updates.md), [soft delete](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/soft-delete.md), [write hooks](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/write-hooks.md), [transactions](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/transactions.md), [errors](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/errors.md)
- Access: [excluding tables and columns](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/excluding.md), [row scoping](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/row-scoping.md), [limits](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/limits.md), [security](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/security.md)
- Types: [scalars](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/scalars.md), [enums](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/enums.md), [descriptions](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/descriptions.md)
- Extending: [composing a schema](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/composing-schemas.md), [custom resolvers and middleware](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/custom-resolvers.md)
- Reference: [every option](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/configuration.md), [every export](https://cdn.jsdelivr.net/npm/@vantreeseba/drizzle-graphql/llms.txt) as `llms.txt`
- [Migrating](https://github.com/cubicecho/drizzle-graphql/blob/main/_agents/docs/migrating.md), [changelog](https://github.com/cubicecho/drizzle-graphql/blob/main/CHANGELOG.md) and the [project site](https://cubicecho.github.io/drizzle-graphql/)

## License

[Apache-2.0](https://github.com/cubicecho/drizzle-graphql/blob/main/LICENSE)
