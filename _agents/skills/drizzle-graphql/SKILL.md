---
name: drizzle-graphql
description: How to use @vantreeseba/drizzle-graphql to generate a GraphQL schema from a Drizzle ORM schema - setup, naming, choosing operations, hiding tables/columns, row scoping, limits, errors, transactions, custom resolvers, and documenting the SDL with descriptions kept next to the Drizzle schema. Use when a project builds, configures or extends a schema with buildSchema().
---

# drizzle-graphql

`@vantreeseba/drizzle-graphql` turns a Drizzle ORM database instance into a GraphQL schema: object types, filter and order inputs, list and single queries, mutations, aggregates and relation fields, on PostgreSQL, MySQL and SQLite.

The pages in [`_agents/docs/`](../../docs/01-install.md) are the reference, and ship in the package at `node_modules/@vantreeseba/drizzle-graphql/_agents/docs/`. Read the one for the task, and [common mistakes](../../docs/common-mistakes.md) before finishing.

## Add it to a project

1. Install it with its peers and give `drizzle()` a `relations` config listing every table: [install](../../docs/01-install.md). There is no separate `schema` argument.
2. Call `buildSchema(db, config)` and serve `schema`, or [compose your own](../../docs/composing-schemas.md) from `entities`.
3. Pick names before clients depend on them. Most projects want `typeNameMapper: 'singularize'`: [naming](../../docs/naming.md).
4. Decide what exists. No auth is generated, and every table is readable and writable by anyone who reaches the endpoint:

   | Need | Use |
   | --- | --- |
   | A table or column must not exist in the API at all | [`exclude`](../../docs/excluding.md) |
   | Clients may read a column but not write it | [`exclude.inputs`](../../docs/excluding.md#columns-clients-may-read-but-not-write) |
   | Turn operations off, or opt in to more | [`features`](../../docs/generated-operations.md) |
   | Callers only see their tenant's rows | [`scope`](../../docs/row-scoping.md) |
   | The server, not the client, sets a column | [`contextValues`](../../docs/row-scoping.md#columns-the-server-owns) |
   | Per-request field permissions | [`graphql-shield` above the schema](../../docs/security.md#authorization) |

5. Before it is public, set [`limits`](../../docs/limits.md), add a [complexity rule](../../docs/security.md#query-cost) and bound [depth, aliases and tokens](../../docs/security.md#hardening-a-public-endpoint). The library does none of these by default.
6. Choose error handling: `onError` to log or map [errors](../../docs/errors.md), and [`transactions: 'auto'`](../../docs/transactions.md) if a request's mutations must be atomic.

Every config key that names a table or column takes the Drizzle schema key (`users`, `createdAt`), not the database name or the GraphQL name.

## Extend the generated schema

- **Override a relation's resolver:** [opt it out of eager loading first](../../docs/relations.md#overriding-a-relations-resolver-without-overfetching), or the parent query still fetches it.
- **Write a resolver that returns a generated type:** [`resolveSelection` or `selectionToWith`](../../docs/custom-resolvers.md), with the build's naming options.
- **Middleware, audit and cache code:** [`drizzleExtension` and `identifyRows`](../../docs/custom-resolvers.md#identifying-generated-fields). Don't parse field names.
- **Add a field to a generated type:** [`fieldColumns`](../../docs/custom-resolvers.md#fields-you-add-to-a-generated-type) names the columns it reads.
- **Run code in a mutation's transaction:** [`onWrite`](../../docs/write-hooks.md).
- **Document the SDL:** [descriptions and deprecations](../../docs/descriptions.md), kept next to the Drizzle schema.

Every option is in the [configuration reference](../../docs/configuration.md).
