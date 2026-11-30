# Compose a schema from entities

`entities` holds every generated query, mutation, input, type and relation resolver, so you can expose some of them and add fields of your own that reuse the generated types.

```ts
import { buildSchema, resolveSelection } from '@vantreeseba/drizzle-graphql';
import { GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLSchema } from 'graphql';
import { db } from './database';

const { entities } = buildSchema(db);

export const schema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      // Take only the generated queries you want, under any name.
      users: entities.queries.users,
      post: entities.queries.postsSingle,

      // Add your own, reusing the generated types and inputs.
      customUsers: {
        type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(entities.types.Users))),
        args: { where: { type: entities.inputs.UsersFilters } },
        resolve: (_source, { where }, context, info) =>
          resolveSelection(info, { db, table: 'users', context, where }),
      },
    },
  }),
  // The same goes for mutations.
  mutation: new GraphQLObjectType({ name: 'Mutation', fields: entities.mutations }),
  types: [...Object.values(entities.types), ...Object.values(entities.inputs)],
});
```

- A resolver that returns plain Drizzle rows works too. The relation fields of those rows still resolve, through a batch loader that runs one query per relation.
- [`resolveSelection`](custom-resolvers.md) compiles the generated `where` and `orderBy` arguments, loads the selected relations with the rows, and applies the build's scalar overrides and row policies. The exported `extractFilters(table, tableName, where)`, called without a filter context, compiles column filters only, by the built-in value rules.
- A field you write yourself is not covered by [`scope`](row-scoping.md), [`softDelete`](soft-delete.md) or [`limits`](limits.md) unless it goes through `resolveSelection`. Its nested relation fields are.
- A hand-written field typed `DateTime`, `UUID` or `Date` uses `GraphQLDateTime`, `GraphQLUUID` or `GraphQLDate` from this package. See [common mistakes](common-mistakes.md#using-the-graphql-scalars-datetime-in-a-composed-schema).
- A mutation type holding a field this build did not generate turns [`transactions: 'auto'`](transactions.md) off for documents that select that field.

## Keys on entities

The keys follow the [naming rules](naming.md). With the defaults, table `users` gives:

| Map | Keys |
| --- | --- |
| `entities.types` | `Users`, `UsersAggregate` |
| `entities.inputs` | `UsersFilters`, `UsersOrderBy`, `CreateUsersInput`, `UpdateUsersInput`, `UpdateUsersManyInput` |
| `entities.queries` | `users`, `usersSingle`, `usersAggregate`, `usersGroupBy` |
| `entities.mutations` | `createUsers`, `updateUsers`, `deleteUsers` and their `Single` forms, `updateUsersMany` |
| `entities.fieldResolvers` | `users`: the Drizzle schema key, then the relation name |

A `typeNameMapper` changes every key but those of `fieldResolvers`. With `typeNameMapper: 'singularize'` written inline, the TypeScript keys follow it. A mapper function can rename anything, so the maps fall back to an index signature; a config assigned through a variable typed `BuildSchemaConfig` keeps the default keys in its type while the build uses the mapped ones.
