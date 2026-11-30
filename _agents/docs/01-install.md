# Install and serve a schema

Install the package and its peers, give Drizzle your relations, and pass the database to `buildSchema` to get a `GraphQLSchema` any server can host.

```sh
npm i @vantreeseba/drizzle-graphql drizzle-orm@rc graphql graphql-scalars
```

- `drizzle-orm`, `graphql` and `graphql-scalars` are peer dependencies; the accepted ranges are in this package's `package.json`. `drizzle-orm` must be a 1.0 release candidate or later. A `drizzle-orm` 0.x has no relations config to read.
- PostgreSQL, MySQL and SQLite are supported. The dialect is detected from the database instance.
- The package ships ESM and CommonJS. Import only from the package root.

## Schema and relations

```ts
// schema.ts
import { buildRelations, createRelationsHelper } from 'drizzle-orm';
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
});

export const posts = pgTable('posts', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  authorId: integer('author_id')
    .notNull()
    .references(() => users.id),
});

const r = createRelationsHelper({ users, posts });

// Every table you want in the GraphQL schema goes in the first argument, related or not.
export const relations = buildRelations(
  { users, posts },
  {
    users: { posts: r.many.posts({ from: r.users.id, to: r.posts.authorId }) },
    posts: { author: r.one.users({ from: r.posts.authorId, to: r.users.id, optional: false }) },
  },
);
```

The tables come from `relations`, so a table missing from it is not in the generated schema. Drizzle's old `schema` option is not read. The keys of that first argument (`users`, `posts`) are the **Drizzle schema keys** that every `buildSchema` option names tables by.

## Database and server

```ts
// database.ts
import { drizzle } from 'drizzle-orm/node-postgres';
import { relations } from './schema';

export const db = drizzle(process.env.DATABASE_URL ?? 'postgres://localhost/app', { relations });
```

```ts
// server.ts
import { createServer } from 'node:http';
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { createYoga } from 'graphql-yoga';
import { db } from './database';

const { schema } = buildSchema(db);

createServer(createYoga({ schema })).listen(4000, () => {
  console.info('Server is running on http://localhost:4000/graphql');
});
```

`buildSchema(db, config?)` returns `{ schema, entities }`. Serve `schema` as it is, or [compose your own schema](composing-schemas.md) from `entities`. The config keys are in the [configuration reference](configuration.md).

Any server that takes a `GraphQLSchema` works.

## Before it is public

The generated schema reads and writes every table for anyone who reaches it, and a list query with no `limit` returns every row.

- [Choose the operations](generated-operations.md) and [exclude tables and columns](excluding.md).
- [Bound the page size](limits.md).
- [Scope rows to the caller](row-scoping.md) and [add authorization](security.md).
- Read the [common mistakes](common-mistakes.md).
