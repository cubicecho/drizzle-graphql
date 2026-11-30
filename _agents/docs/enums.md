# Enum types

How enum columns map to GraphQL enums, and renaming the types and their values with `enumNameMapper` and `enumValueNameMapper`.

- [Enum value names](#enum-value-names)

A column declared with a database enum becomes a GraphQL enum named after **the enum**, not
after the column that happens to use it:

```ts
import { pgEnum, pgTable, serial } from 'drizzle-orm/pg-core';

export const status = pgEnum('status', ['active', 'archived']);

export const users = pgTable('users', { id: serial('id').primaryKey(), status: status('status').notNull() });
export const posts = pgTable('posts', { id: serial('id').primaryKey(), status: status('status').notNull() });
```

```graphql
enum StatusEnum {
    active
    archived
}

type Users {
    id: Int!
    status: StatusEnum!
}
type Posts {
    id: Int!
    status: StatusEnum!
}
```

- One type, one filter input (`StatusEnumFilter`), so a client variable typed `StatusEnum!`
  is passable to either table
- The declared name is PascalCased and suffixed: `user_status` → `UserStatusEnum`. A name
  that would start with a digit gets a leading underscore: `2fa_mode` → `_2faModeEnum`
- A column that lists its values inline (`text('tier', { enum: ['free', 'paid'] })`) has no
  declared name to share, so it keeps a per-column type — `UsersTierEnum`
- Two different enums that would land on the same GraphQL name (`status` in two Postgres
  schemas) fail the build rather than silently sharing a type
- Ordering by an enum column, its `min` / `max`, and cursor pages over it follow the
  database's own rule. PostgreSQL and MySQL sort an enum by declaration order (`active` before
  `archived` because it is declared first). SQLite has no enum type — the column is `text`
  with the values checked by Drizzle — so there it sorts alphabetically. MySQL's own
  `MIN()` / `MAX()` compare an ENUM by its label text, so there `min` / `max` aggregate the
  declaration index (`col + 0`) and map it back to the label, and ordering through a to-one
  relation sorts the related row's index too

`enumNameMapper` overrides the name. Returning `undefined` keeps the default, so a mapper
only has to handle the cases it cares about:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

const { schema } = buildSchema(db, {
  // `schema` is the Postgres schema the enum was declared in, if any; `values` is its
  // value list. `enumName` and `schema` are undefined for an inline value list.
  enumNameMapper: ({ enumName, schema }) => (schema === 'reporting' ? `Reporting${enumName}Enum` : undefined),
});
```

Two columns the mapper sends to the same name share one type, as long as their values match —
which is also how inline enums can be unified. Sending the same name to two different value
lists is the build-time error above.

## Enum value names

A value's GraphQL name is the stored value itself, or `Option<index>` when the stored value
is not a usable GraphQL name — one with a character outside `[_a-zA-Z0-9]` (`hot-fix`), one
that starts with a digit (`2xl`), or `true` / `false` / `null`. `enumValueNameMapper` renames
the values — most often to follow GraphQL's SCREAMING_CASE convention while the database keeps
its lowercase values:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

// runs.status is text('status', { enum: ['running', 'ok', 'error', 'stopped'] })
export const { schema } = buildSchema(db, {
  // The built-in preset: `inProgress` / `in-progress` → `IN_PROGRESS`
  enumValueNameMapper: 'constant',
});
```

```graphql
enum RunsStatusEnum {
    RUNNING   # stored as 'running'
    OK
    ERROR
    STOPPED
}
```

- Only the GraphQL name changes. Each value's internal `value` is still the stored string,
  so filters (`eq`, `inArray`, …), create/update inputs, outputs and your own resolvers keep
  sending and receiving exactly what the database stores. The generated TypeScript types
  keep the stored values too
- The function form receives the stored `value`, its `index`, the enum's GraphQL `typeName`
  (after `enumNameMapper`) and everything `enumNameMapper` receives. Returning `undefined`
  keeps the default name for that value:

```ts
import { buildSchema } from '@vantreeseba/drizzle-graphql';
import { db } from './database';

export const { schema } = buildSchema(db, {
  enumValueNameMapper: ({ value, typeName }) => (typeName === 'RunsStatusEnum' ? value.toUpperCase() : undefined),
});
```

- The build fails, rather than producing an invalid or lossy schema, when a returned name is
  not a valid GraphQL enum value name, when two values of one enum map to the same name, or
  when columns that share one enum type (the columns of one `pgEnum`) would name its values
  differently — give those columns separate types with `enumNameMapper` if they really
  should differ
