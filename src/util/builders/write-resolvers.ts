// The five write resolvers PostgreSQL and SQLite generate identically.
//
// Both dialects insert/upsert/update/delete through the same drizzle-orm surface, so these
// bodies were duplicated verbatim between pg.ts and sqlite.ts. The only differences were the
// dialect spellings of `db` and `table` and how primary-key prop names are derived — the
// first two collapse into the union/base types below, the third is the factory's parameter.
// MySQL is NOT built from here: it has no RETURNING clause, so where these bodies read their
// rows back out of the statement, MySQL's report `{ isSuccess }` — a genuinely different
// shape, not a spelling difference. What all three dialects do share is the scaffolding
// around the statement (hooks, transaction, error context), which lives in
// `common/write-scaffold.ts` and wraps every body below.

import type { Column, Table } from 'drizzle-orm';
import type { PgAsyncDatabase } from 'drizzle-orm/pg-core';
import type { SQLiteAsyncDatabase } from 'drizzle-orm/sqlite-core';
import { type GraphQLFieldConfigArgumentMap, type GraphQLInputObjectType, GraphQLList, GraphQLNonNull } from 'graphql';
import type { BuildRegistries } from '../build-registries.ts';
import {
  remapFromGraphQLArrayInput,
  remapFromGraphQLSingleInput,
  remapToGraphQLArrayOutput,
  remapToGraphQLSingleOutput,
} from '../data-mappers/index.ts';
import type { ResolveTree } from '../parse-resolve-info.ts';
import { parseResolveInfo } from '../parse-resolve-info.ts';
import { runInOrder } from './common/sync-driver.ts';
import {
  applyConflictPlan,
  applyContextValues,
  applyContextValuesAll,
  applyObjectTypeName,
  type ConflictBatch,
  drizzleError,
  excludedColumnRef,
  extractFilters,
  extractSelectedColumnsFromTreeSQLFormat,
  hardDeleteArg,
  inputExcludedColumns,
  insertStamps,
  type LimitPolicyFor,
  type MutationTxCtx,
  mutationSelection,
  narrowToSingleMatch,
  type OnConflictArg,
  type RelationFilterBase,
  type ResolverPolicies,
  relationFilterCtx,
  resolveConflictPlan,
  type SelectionCtx,
  stripContextValues,
  type TypeNameMapper,
  type TypeNameResolver,
  type UniqueTarget,
  visibleWhere,
  type WriteOperation,
  withEagerRelations,
  withPrimaryKeyColumns,
  withRowVisibility,
  writeResolver,
} from './common.ts';
import { remapUpdateInput } from './field-updates.ts';
import { type KeyedBatchWrite, updateWithNestedOps, writeWithNestedOps } from './nested-writes/entry.ts';
import { mergedOps, type NestedOps } from './nested-writes/ops.ts';
import type { NestedWriteRuntime } from './nested-writes/runtime.ts';
import type { CreatedResolver, Filters, TableNamedRelations } from './types.ts';

/** Every database handle these resolvers can run on. `runMutation` takes `any`, so this is purely a call-site guard. */
export type WriteDatabase = PgAsyncDatabase<any, any> | SQLiteAsyncDatabase<any, any, any>;

/**
 * The dialect's build-time primary-key lookup (`getTableConfig`-based, so it cannot be shared).
 * Typed on `any` because `PgTable` and `SQLiteTable` are unrelated subtypes of `Table`, and a
 * parameter of the base type would not accept either dialect's narrower function.
 */
/**
 * What a write generator gets from the build rather than from the table. Every field is the
 * same for every table in one `buildSchema` call, so the call sites assemble it once and pass
 * it along unchanged — leaving each call to name only what actually varies per table.
 */
export interface WriteBuildOptions {
  db: WriteDatabase;
  /** Every table in the build — the relation columns a selection can reach live here. */
  tables: Record<string, Table>;
  eagerRelations: Record<string, Record<string, TableNamedRelations>>;
  typeNameMapper?: TypeNameMapper;
  filterCtx?: RelationFilterBase;
  /** The build's registries: its scalar overrides and field-update kinds decide how values are mapped. */
  registries: BuildRegistries;
  txCtx?: MutationTxCtx;
  nested?: NestedWriteRuntime;
  limits?: LimitPolicyFor;
  policies?: ResolverPolicies;
  /** The build's type-naming rule — the resolve tree is keyed by the names it produced. */
  resolveName?: TypeNameResolver;
}

/** The half of a write generator's options that changes from table to table. */
interface WriteTableOptions {
  tableName: string;
  table: Table;
  /** The mutation field's name, already run through the build's naming rules. */
  fieldName: string;
  typeName: string;
  /** One row in, one row out — as opposed to the list-shaped variant of the same mutation. */
  single: boolean;
}

export interface InsertOptions extends WriteTableOptions {
  /** The table's create input, shared by both insert shapes and by the upsert. */
  baseType: GraphQLInputObjectType;
  /** Conflicting rows are skipped rather than failing the statement. */
  conflictDoNothing?: boolean;
}

export interface UpsertOptions extends WriteTableOptions {
  baseType: GraphQLInputObjectType;
  onConflictType: GraphQLInputObjectType;
  uniqueSets: UniqueTarget[];
}

export interface UpdateOptions extends WriteTableOptions {
  setArgs: GraphQLInputObjectType;
  filterArgs: GraphQLInputObjectType;
  /** The table refuses an unfiltered write, so `where` is required even on the list shape. */
  requireWhere: boolean;
}

export interface DeleteOptions extends WriteTableOptions {
  filterArgs: GraphQLInputObjectType;
  requireWhere: boolean;
  /** Builds `restore<Table>` — the same resolver reading and writing the other way. */
  restore?: boolean;
  selectionCtx?: SelectionCtx;
}

export type PrimaryKeyPropNames = (table: any) => string[];

/**
 * The keyed multi-row write a nested insert or upsert offers {@link writeWithNestedOps}: the
 * statement with the primary key added to its RETURNING, so its rows can be matched to entries.
 *
 * @param table - The parent table.
 * @param pkNames - Its primary-key property names.
 * @param returning - The RETURNING column map the per-entry writes use.
 * @param write - Writes the rows, returning `columns`.
 * @returns The batch, or `undefined` when the table has no primary key to match by.
 */
const keyedBatch = (
  table: Table,
  pkNames: string[],
  returning: Record<string, Column>,
  write: (executor: any, values: Record<string, any>[], columns: Record<string, Column>) => Promise<any[]>,
): KeyedBatchWrite | undefined => {
  if (!pkNames.length) {
    return undefined;
  }
  const columns = withPrimaryKeyColumns({ ...returning }, table, pkNames);
  return {
    primaryKey: pkNames,
    write: (executor, values) => write(executor, values, columns),
    matchOnly: pkNames.filter((name) => !(name in returning)),
  };
};

/**
 * Binds the five resolvers to one dialect. Call once per dialect module and destructure the
 * result, so the generator call sites read exactly as they did when the functions were local.
 */
export const buildWriteResolvers = (
  primaryKeyPropNames: PrimaryKeyPropNames,
  /** The column sets a `Single` write narrows to — `keys.getRowKeyCandidates` on the dialect's config. */
  rowKeyCandidates: (table: any) => string[][],
) => {
  /**
   * `insert<Table>` / `insert<Table>Single` — one generator for both shapes, the way
   * {@link generateUpsert} handles its pair. `single` decides the argument type, whether the
   * result is remapped as a row or a list, and whether an empty return is an error; the write
   * itself is the same multi-row statement either way, with the single variant supplying a
   * one-element list.
   */
  const generateInsert = (build: WriteBuildOptions, opts: InsertOptions): CreatedResolver => {
    const {
      db,
      tables,
      eagerRelations,
      typeNameMapper,
      filterCtx,
      registries,
      txCtx,
      nested,
      limits,
      policies,
      resolveName,
    } = build;
    const overrides = registries.scalarOverrides;
    const { tableName, table, baseType, fieldName, typeName, single, conflictDoNothing = false } = opts;
    const queryArgs: GraphQLFieldConfigArgumentMap = {
      values: {
        type: single ? new GraphQLNonNull(baseType) : new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(baseType))),
      },
    };

    // Primary-key prop names are constant per table — derive them once at build time
    // rather than re-running getTableConfig on every mutation request.
    const pkNames = primaryKeyPropNames(table);

    return writeResolver<{ values: Record<string, any> | Record<string, any>[] }>({
      db,
      tableName,
      operation: 'insert',
      single,
      fieldName,
      txCtx,
      policies,
      args: queryArgs,
      run: async ({ executor, args, context, info, commits, before, after, returning: withHookReturning, output }) => {
        const supplied = single ? [args.values as Record<string, any>] : (args.values as Record<string, any>[]);
        if (!supplied.length) {
          throw drizzleError('No values were provided!', { code: 'DRIZZLE_NO_VALUES' });
        }

        // Split each row's relation fields off its columns. Only when something is actually
        // nested does the write leave the single multi-row statement below.
        const entries = nested?.enabled(tableName)
          ? supplied.map((values) => nested.split(tableName, values))
          : undefined;
        const nestedEntries = entries?.some((entry) => nested!.hasOps(entry.ops)) ? entries : undefined;
        for (const entry of nestedEntries ?? []) {
          nested!.validate(tableName, entry.ops, { context, args, info });
        }
        const contextColumns = insertStamps(policies, tableName);
        const visibility = policies?.visibility?.(context);
        const input = nestedEntries
          ? []
          : applyContextValuesAll(
              remapFromGraphQLArrayInput(entries ? entries.map((entry) => entry.columns) : supplied, table, overrides),
              contextColumns,
              context,
            );

        const { columns, hasRelations, withParams } = mutationSelection(info, {
          eagerRelations,
          filterCtx,
          tables,
          tableName,
          typeName,
          typeNameMapper,
          resolveName,
          table,
          pkNames,
          limits,
          visibility,
          defaultOrderBy: policies?.defaultOrderBy,
        });

        const returning = withHookReturning(
          nestedEntries ? nested!.withJoinColumns(tableName, mergedOps(nestedEntries), { ...columns }, table) : columns,
        );

        // Everything above checks the arguments; the hook runs once they have passed.
        await before();

        const runInsert = async (target: any, values: Record<string, any>[], columns = returning) => {
          let query = target.insert(table).values(values).returning(columns);
          if (conflictDoNothing) {
            query = query.onConflictDoNothing() as any;
          }
          return (await query) as Record<string, any>[];
        };

        const written = nestedEntries
          ? await writeWithNestedOps({
              executor,
              runtime: nested!,
              tableName,
              entries: nestedEntries,
              remapValues: (values) =>
                applyContextValues(remapFromGraphQLSingleInput(values, table, overrides), contextColumns, context),
              write: (tx, values) => runInsert(tx, [values]),
              batch: keyedBatch(table, pkNames, returning, runInsert),
              request: { context, args, info, commits },
            })
          : await runInsert(executor, input);

        await after(written);
        const result = output(written);

        if (single && !result[0]) {
          // Only reachable under `conflictDoNothing`, which is why the field is nullable
          // there and non-null everywhere else.
          if (!conflictDoNothing) {
            throw drizzleError('The insert returned no row.', { code: 'DRIZZLE_NO_ROW_RETURNED' });
          }
          return undefined;
        }

        const enriched = await withEagerRelations(executor, tableName, result, pkNames, withParams, hasRelations);

        return single
          ? remapToGraphQLSingleOutput(enriched[0], tableName, table, overrides, eagerRelations)
          : remapToGraphQLArrayOutput(enriched, tableName, table, overrides, eagerRelations);
      },
    });
  };

  /**
   * `upsert<Table>` / `upsert<Table>Single` — an insert that resolves a unique-key conflict
   * the way the request's `onConflict` argument asks, rather than failing.
   *
   * Shares the insert input: an upsert supplies a whole row, same as a create.
   */
  const generateUpsert = (build: WriteBuildOptions, opts: UpsertOptions): CreatedResolver => {
    const {
      db,
      tables,
      eagerRelations,
      typeNameMapper,
      filterCtx,
      registries,
      txCtx,
      nested,
      limits,
      policies,
      resolveName,
    } = build;
    const overrides = registries.scalarOverrides;
    const { tableName, table, baseType, onConflictType, uniqueSets, fieldName, typeName, single } = opts;
    const queryArgs: GraphQLFieldConfigArgumentMap = {
      values: {
        type: single ? new GraphQLNonNull(baseType) : new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(baseType))),
      },
      onConflict: {
        type: onConflictType,
        description: 'How a conflicting row is resolved. Defaults to overwriting it on the primary key.',
      },
    };

    const pkNames = primaryKeyPropNames(table);

    return writeResolver<{ values: Record<string, any> | Record<string, any>[]; onConflict?: OnConflictArg }>({
      db,
      tableName,
      operation: 'upsert',
      single,
      fieldName,
      txCtx,
      policies,
      args: queryArgs,
      run: async ({ executor, args, context, info, commits, before, after, returning: withHookReturning, output }) => {
        const supplied = single ? [args.values as Record<string, any>] : (args.values as Record<string, any>[]);
        if (!supplied.length) {
          throw drizzleError('No values were provided!', { code: 'DRIZZLE_NO_VALUES' });
        }

        const entries = nested?.enabled(tableName)
          ? supplied.map((values) => nested.split(tableName, values))
          : undefined;
        const nestedEntries = entries?.some((entry) => nested!.hasOps(entry.ops)) ? entries : undefined;
        for (const entry of nestedEntries ?? []) {
          nested!.validate(tableName, entry.ops, { context, args, info });
        }
        const contextColumns = insertStamps(policies, tableName);
        const visibility = policies?.visibility?.(context);
        const input = nestedEntries
          ? []
          : applyContextValuesAll(
              remapFromGraphQLArrayInput(entries ? entries.map((entry) => entry.columns) : supplied, table, overrides),
              contextColumns,
              context,
            );

        const { columns, hasRelations, withParams } = mutationSelection(info, {
          eagerRelations,
          filterCtx,
          tables,
          tableName,
          typeName,
          typeNameMapper,
          resolveName,
          table,
          pkNames,
          limits,
          visibility,
          defaultOrderBy: policies?.defaultOrderBy,
        });

        const returning = withHookReturning(
          nestedEntries ? nested!.withJoinColumns(tableName, mergedOps(nestedEntries), { ...columns }, table) : columns,
        );

        // The conflict plan reads the columns the write actually supplies, so a nested write
        // — whose rows go in one at a time, each already carrying whatever its parent-side
        // operations produced — resolves its plan per row rather than once for the batch. A
        // keyed batch has no parent-side operations, so its rows are final before the write.
        const conflictBatches = (values: Record<string, any>[]) =>
          resolveConflictPlan({
            table,
            values,
            onConflict: args.onConflict,
            pkNames,
            uniqueSets,
            excludedRef: excludedColumnRef,
            withTarget: true,
            serverOwned: [
              ...Object.keys(contextColumns ?? {}),
              ...inputExcludedColumns(registries.inputExclusions, tableName, 'update'),
            ],
            buildWhere: (where) =>
              extractFilters(table, tableName, where, relationFilterCtx(filterCtx, tableName, visibility)),
          });
        // A plain upsert's plan depends on its arguments alone, so a bad `onConflict` is refused
        // before the hook runs.
        const plainBatches = nestedEntries ? undefined : conflictBatches(input);
        // A nested entry's row only gains its parent-side keys during the write, so its plan is
        // checked here against a row that counts every key those operations may set, and built
        // for real per row later. Every other check reads the argument alone, so this refuses
        // exactly the requests the real plan would, without firing the hook first.
        for (const entry of nestedEntries ?? []) {
          const fillable = [...Object.keys(contextColumns ?? {}), ...nested!.parentSideColumns(tableName, entry.ops)];
          const values = remapFromGraphQLSingleInput(entry.columns, table, overrides);
          conflictBatches([{ ...Object.fromEntries(fillable.map((name) => [name, null])), ...values }]);
        }
        await before();

        const runUpsert = async (target: any, batches: ConflictBatch[], ops?: NestedOps, columns = returning) => {
          const batchQuery = (executor: any, { values: rows, plan }: (typeof batches)[number]) => {
            const query = executor.insert(table).values(rows).returning(columns);
            // On conflict the statement updates a row that already exists, so the scope applies
            // to it exactly as it would to `update<Table>`: a conflicting row the caller cannot
            // see is left alone rather than taken over.
            const setWhere = withRowVisibility(visibility, tableName, table, plan.setWhere);
            // A parent-side key the nested operations set is written as an update writes it.
            const guarded = ops && nested ? { ...plan, set: nested.guardConflictSet(tableName, ops, plan.set) } : plan;
            return applyConflictPlan(query, table, guarded, setWhere);
          };

          // Rows that write different columns on conflict go in as separate statements, which
          // have to commit or fail together, as the one statement they replace would have.
          if (batches.length === 1) {
            return (await batchQuery(target, batches[0]!)) as Record<string, any>[];
          }
          // The callback is not async, so a sync driver runs every statement before it commits
          // (see `runInOrder`). A SQLite statement is run with `.all()`, which executes at once on
          // a sync driver.
          return target.transaction((tx: any) => {
            const execute = (batch: (typeof batches)[number]): Record<string, any>[] => {
              const query = batchQuery(tx, batch);
              return typeof query.all === 'function' ? query.all() : query;
            };
            const perBatch = runInOrder(batches, execute);
            return perBatch instanceof Promise ? perBatch.then((results) => results.flat()) : perBatch.flat();
          });
        };

        const written = nestedEntries
          ? await writeWithNestedOps({
              executor,
              runtime: nested!,
              tableName,
              entries: nestedEntries,
              remapValues: (values) =>
                applyContextValues(remapFromGraphQLSingleInput(values, table, overrides), contextColumns, context),
              write: (tx, values, ops) => runUpsert(tx, conflictBatches([values]), ops),
              // Each run of rows that supply the same columns is one statement, as a plain upsert's
              // are; the batch carries no parent-side operation, so nothing guards its `SET`.
              batch: keyedBatch(table, pkNames, returning, (tx, values, columns) =>
                runUpsert(tx, conflictBatches(values), undefined, columns),
              ),
              request: { context, args, info, commits },
            })
          : await runUpsert(executor, plainBatches!);

        await after(written);
        const result = output(written);

        if (single && !result[0]) {
          return undefined;
        }

        const enriched = await withEagerRelations(executor, tableName, result, pkNames, withParams, hasRelations);

        return single
          ? remapToGraphQLSingleOutput(enriched[0], tableName, table, overrides, eagerRelations)
          : remapToGraphQLArrayOutput(enriched, tableName, table, overrides, eagerRelations);
      },
    });
  };

  const generateUpdate = (build: WriteBuildOptions, opts: UpdateOptions): CreatedResolver => {
    const {
      db,
      tables,
      eagerRelations,
      typeNameMapper,
      filterCtx,
      registries,
      txCtx,
      nested,
      limits,
      policies,
      resolveName,
    } = build;
    const overrides = registries.scalarOverrides;
    const { tableName, table, setArgs, filterArgs, fieldName, typeName, single, requireWhere } = opts;
    const queryArgs = {
      set: {
        type: new GraphQLNonNull(setArgs),
      },
      where: {
        type: single || requireWhere ? new GraphQLNonNull(filterArgs) : filterArgs,
      },
    } as const satisfies GraphQLFieldConfigArgumentMap;

    // Derived once at build time — PK prop names don't change per request.
    const pkNames = primaryKeyPropNames(table);
    // What the Single variant narrows its write to, once the check has found the row.
    const rowKeys = single ? rowKeyCandidates(table) : [];

    return writeResolver<{ where?: Filters<Table>; set: Record<string, any> }>({
      db,
      tableName,
      operation: 'update',
      single,
      fieldName,
      txCtx,
      policies,
      args: queryArgs,
      run: async ({ executor, args, context, info, commits, before, after, returning: withHookReturning, output }) => {
        const { where, set } = args;
        const visibility = policies?.visibility?.(context);

        const { columns, hasRelations, withParams } = mutationSelection(info, {
          eagerRelations,
          filterCtx,
          tables,
          tableName,
          typeName,
          typeNameMapper,
          resolveName,
          table,
          pkNames,
          limits,
          visibility,
          defaultOrderBy: policies?.defaultOrderBy,
        });

        const entry = nested?.enabled(tableName) ? nested.split(tableName, set) : undefined;
        const nestedOps = entry && nested!.hasOps(entry.ops) ? entry.ops : undefined;
        // A context-derived column is the server's to set, so an update never reassigns
        // one — that is what stops a row being handed to another owner.
        const input = stripContextValues(
          remapUpdateInput(registries, entry ? entry.columns : set, table, tableName),
          policies?.contextValues?.(tableName),
        );
        // A `set` that carries only nested operations is a legitimate update — of the
        // relation rather than of the row — so it is only empty when neither is present.
        if (!Object.keys(input).length && !nestedOps) {
          throw drizzleError('Unable to update with no values specified!', { code: 'DRIZZLE_NO_VALUES' });
        }
        if (nestedOps) {
          nested!.validate(tableName, nestedOps, { context, args, info });
        }

        const relationCtx = relationFilterCtx(filterCtx, tableName, visibility);
        // The scope is ANDed on last, so a caller-supplied `where` can only narrow it.
        const matched = visibleWhere({
          visibility,
          tableName,
          table,
          where,
          relationCtx,
          required: single || requireWhere,
        });
        // The arguments have passed; the single-match check reads the database, which the
        // hook may write first.
        await before();
        const filters = single ? await narrowToSingleMatch(executor, table, matched!, rowKeys) : matched;

        const returning = withHookReturning(
          nestedOps ? nested!.withJoinColumns(tableName, nestedOps, { ...columns }, table) : columns,
        );

        const runUpdate = async (target: any, values: Record<string, any>) => {
          // Nothing to write to the row itself: the operations attach to whatever the
          // `where` matched, so the rows are read rather than rewritten.
          const writes = Object.keys(values).length > 0;
          let query = writes ? target.update(table).set(values) : target.select(returning).from(table);
          if (filters) {
            query = query.where(filters) as any;
          }
          return (await (writes ? (query.returning(returning) as any) : query)) as Record<string, any>[];
        };

        const written = nestedOps
          ? await updateWithNestedOps({
              executor,
              runtime: nested!,
              tableName,
              columns: input,
              ops: nestedOps,
              remapValues: (values) => values,
              write: runUpdate,
              request: { context, args, info, commits },
            })
          : await runUpdate(executor, input);

        await after(written);
        const result = output(written);

        if (single && result.length > 1) {
          // Unreachable when the write was narrowed to the row the check found (see
          // `narrowToSingleMatch`). Without a key that names it, a row arriving in between is written.
          throw drizzleError("'where' matched more than one row!", { code: 'DRIZZLE_MULTI_ROW_MATCH' });
        }

        if (single && !result[0]) {
          return undefined;
        }

        const enriched = await withEagerRelations(executor, tableName, result, pkNames, withParams, hasRelations);

        return single
          ? remapToGraphQLSingleOutput(enriched[0], tableName, table, overrides, eagerRelations)
          : remapToGraphQLArrayOutput(enriched, tableName, table, overrides, eagerRelations);
      },
    });
  };

  /**
   * `delete<Table>` and, for a table that declares a soft-delete column, `restore<Table>`.
   *
   * A soft-deleting table normally issues no `DELETE`: both mutations are an `UPDATE` of the
   * marker column, and the rows they return are the rows as they now stand. `restore` is the
   * same resolver reading the other way — it matches only marked rows (`deleted: ONLY`) and
   * writes the restored value.
   *
   * A table that opted into `hardDelete` also takes `hard: true`, which issues the real
   * `DELETE` — emptying the trash, reclaiming a unique key. It reads at `INCLUDE`, since the
   * rows it mostly exists to remove are the ones already marked; a `scope` still confines it.
   */
  const generateDelete = (build: WriteBuildOptions, opts: DeleteOptions): CreatedResolver => {
    const { db, filterCtx, registries, txCtx, policies, resolveName } = build;
    const overrides = registries.scalarOverrides;
    const { tableName, table, filterArgs, fieldName, typeName, single, requireWhere, selectionCtx } = opts;
    const restore = opts.restore ?? false;
    const softDelete = policies?.softDelete?.(tableName);
    const operation: WriteOperation = restore ? 'restore' : 'delete';
    // Only a soft-deleting table that opted in gets the argument, so the schema itself says
    // which tables can be purged — and `restore` never takes one, having nothing to remove.
    const canHardDelete = !restore && softDelete?.hardDelete === true;
    // What the Single variant narrows its write to, once the check has found the row.
    const rowKeys = single ? rowKeyCandidates(table) : [];
    const queryArgs = {
      where: {
        type: single || requireWhere ? new GraphQLNonNull(filterArgs) : filterArgs,
      },
      ...(canHardDelete ? { hard: hardDeleteArg } : {}),
    } as GraphQLFieldConfigArgumentMap;

    return writeResolver<{ where?: Filters<Table>; hard?: boolean }>({
      db,
      tableName,
      operation,
      single,
      fieldName,
      txCtx,
      policies,
      args: queryArgs,
      run: async ({ executor, args, context, info, before, after, returning: withHookReturning, output }) => {
        const { where } = args;
        // `canHardDelete` decides whether the argument exists; this decides what it does,
        // so a stitched-in `hard: true` on a table that never opted in stays a soft delete.
        const hard = canHardDelete && args.hard === true;
        const visibility = policies?.visibility?.(context);

        const parsedInfo = parseResolveInfo(info, {
          deep: true,
        }) as ResolveTree;

        const columns = extractSelectedColumnsFromTreeSQLFormat(
          parsedInfo.fieldsByTypeName[applyObjectTypeName(typeName, tableName, resolveName)]!,
          table,
          selectionCtx && { ...selectionCtx, fieldColumns: registries.fieldColumns },
        );

        const relationCtx = relationFilterCtx(filterCtx, tableName, visibility);
        // Same rule as update: the scope is ANDed on last, so a delete can only ever reach
        // rows inside it — an out-of-scope row is not matched rather than being refused.
        // A soft-deleting table adds the marker predicate the same way: `delete` only sees
        // rows that are not already marked, `restore` only sees the ones that are.
        const matched = visibleWhere({
          visibility,
          tableName,
          table,
          where,
          relationCtx,
          required: single || requireWhere,
          // A hard delete reads at INCLUDE: the rows it mostly exists to remove are the
          // ones already marked, which the default EXCLUDE could not reach at all.
          deleted: restore ? 'ONLY' : hard ? 'INCLUDE' : undefined,
        });
        await before();
        const filters = single ? await narrowToSingleMatch(executor, table, matched!, rowKeys) : matched;

        let query =
          softDelete && !hard
            ? executor.update(table).set({
                [softDelete.columnName]: restore ? softDelete.writeRestored : softDelete.writeDeleted(),
              })
            : executor.delete(table);
        if (filters) {
          query = query.where(filters) as any;
        }

        query = query.returning(withHookReturning(columns)) as any;

        const written = await query;

        await after(written);
        const result = output(written);

        if (single && result.length > 1) {
          // Unreachable when the write was narrowed to the row the check found (see
          // `narrowToSingleMatch`). Without a key that names it, a row arriving in between is written.
          throw drizzleError("'where' matched more than one row!", { code: 'DRIZZLE_MULTI_ROW_MATCH' });
        }

        if (single) {
          return result[0] ? remapToGraphQLSingleOutput(result[0], tableName, table, overrides) : undefined;
        }

        return remapToGraphQLArrayOutput(result, tableName, table, overrides);
      },
    });
  };
  return { generateInsert, generateUpsert, generateUpdate, generateDelete };
};
