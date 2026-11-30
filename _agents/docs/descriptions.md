# Descriptions and deprecations

Put descriptions and deprecations on the generated types with four `buildSchema` hooks, and keep the text next to the Drizzle schema.

- [The hooks](#the-hooks)
- [Keep the text next to the schema](#keep-the-text-next-to-the-schema)
- [Relations and deprecations](#relations-and-deprecations)
- [Check the result](#check-the-result)

## The hooks

Drizzle has no `.comment()` for tables or columns, and the library does not read database comments (`COMMENT ON`). Nothing is described until a hook says so.

| Hook | Called with | Sets |
| --- | --- | --- |
| `describeColumn` | `(column, { tableName, columnName })` | the column's description everywhere it appears: object type, create and update inputs, filter field, `min` / `max` aggregates, group keys |
| `describeTable` | `(tableName, table)` | the object type's description |
| `describeRelation` | `(tableName, relationName)` | the relation field's description, not its `<relation>Aggregate` field's |
| `deprecateColumn` | `(column, { tableName, columnName })` | `@deprecated` on output fields and optional input fields |

Each returns a string, or `undefined` for none. `tableName` and `columnName` are Drizzle schema keys; `column` and `table` are the built Drizzle objects.

## Keep the text next to the schema

Because the hooks receive the Drizzle objects, docs can live in a `WeakMap` keyed by the table and its columns, filled where the table is defined. Register the **built table**, not the column builders: `text('email')` is a builder, and `pgTable` / `mysqlTable` / `sqliteTable` create a new column object from it, so a map keyed by the builder never matches.

```ts
// schema/docs.ts
import type { Table } from 'drizzle-orm';

const docs = new WeakMap<object, string>();

export const described = <T extends Table>(
  table: T,
  description: string,
  columns: Partial<Record<keyof T['_']['columns'], string>> = {},
): T => {
  docs.set(table, description);
  for (const [key, text] of Object.entries(columns)) {
    docs.set((table as unknown as Record<string, object>)[key]!, text as string);
  }
  return table;
};

export const describeFromSchema = {
  describeColumn: (column: object) => docs.get(column),
  describeTable: (_tableName: string, table: object) => docs.get(table),
};
```

```ts
// schema/users.ts
import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { described } from './docs';

export const users = described(
  pgTable('users', {
    id: integer('id').primaryKey(),
    email: text('email').notNull(),
    displayName: text('display_name'),
  }),
  'A person who can sign in.',
  {
    email: 'Primary login address. Unique, case-insensitive.',
    displayName: 'Name shown to other users. Falls back to the email local part.',
  },
);
```

```ts
// server.ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';
import { describeFromSchema } from './schema/docs';

export const { schema } = buildSchema(db, describeFromSchema);
```

The SDL then reads:

```graphql
"""
A person who can sign in.
"""
type Users {
  id: Int!

  """
  Primary login address. Unique, case-insensitive.
  """
  email: String!

  """
  Name shown to other users. Falls back to the email local part.
  """
  displayName: String
}
```

- The `columns` keys are type-checked, so a renamed column fails to compile.
- `described` returns the same table object, so relations, queries and migrations use it as before.

## Relations and deprecations

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const relationDocs: Record<string, Record<string, string>> = {
  users: { posts: 'Posts this user authored, newest first.' },
};

export const { schema } = buildSchema(db, {
  describeRelation: (table, relation) => relationDocs[table]?.[relation],
  deprecateColumn: (_column, { columnName }) => (columnName === 'legacyId' ? 'Use `id`.' : undefined),
});
```

- A required input field is never deprecated, because GraphQL forbids it.
- Filter and `orderBy` fields are never deprecated: filtering on a deprecated column is how a caller finds the rows still using it.

## Check the result

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { printSchema } from 'graphql';
import { db } from './database';

console.info(printSchema(buildSchema(db).schema));
```
