// MySQL sibling of tests/sqlite-tie-order.test.ts: tied rows in an ordered list come back in
// primary-key order, with or without `cursor` and with or without a page (issue #236). The
// `(grp, id desc)` index is what InnoDB walks for an ORDER BY on `grp` alone, so untiebroken
// ties come back in the reverse of key order. See tests/util/tie-order.ts.
//
// See tests/util/mysql-container.ts for how it gets its database.
import { randomUUID } from 'node:crypto';
import { buildRelations, createRelationsHelper } from 'drizzle-orm';
import { int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';
import { drizzle } from 'drizzle-orm/mysql2';
import { graphql } from 'graphql';
import type * as mysql from 'mysql2/promise';
import { afterAll, beforeAll, expect } from 'vitest';
import { buildSchema } from '@/index';
import { type MysqlContainer, startMysqlContainer } from './util/mysql-container';
import { defineTieOrderTests, TIE_ITEMS, TIE_LOGS, TIE_PARENTS } from './util/tie-order';

const TieParents = mysqlTable('tie_parents', { id: int('id').primaryKey() });
const TieItems = mysqlTable('tie_items', {
  id: int('id').primaryKey(),
  parentId: int('parent_id').notNull(),
  grp: int('grp').notNull(),
});
const TieLogs = mysqlTable('tie_logs', { grp: int('grp').notNull(), note: varchar('note', { length: 8 }).notNull() });
const tables = { TieParents, TieItems, TieLogs };
const r = createRelationsHelper(tables);
const relations = buildRelations(tables, {
  TieParents: { items: r.many.TieItems({ from: r.TieParents.id, to: r.TieItems.parentId }) },
});

let container: MysqlContainer | undefined;
let connection: mysql.Connection | undefined;
let db: any;

beforeAll(async () => {
  container = startMysqlContainer('tie-order');
  const database = `tie_order_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = await container.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  await admin.end();
  connection = await container.connect(database);
  db = (drizzle as any)({ client: connection, relations });
  await connection.query('CREATE TABLE tie_parents (id int PRIMARY KEY)');
  await connection.query(
    'CREATE TABLE tie_items (id int PRIMARY KEY, parent_id int NOT NULL, grp int NOT NULL, INDEX tie_items_grp (grp, id DESC))',
  );
  await connection.query('CREATE TABLE tie_logs (grp int NOT NULL, note varchar(8) NOT NULL)');
  await db.insert(TieParents).values(TIE_PARENTS);
  await db.insert(TieItems).values(TIE_ITEMS);
  await db.insert(TieLogs).values(TIE_LOGS);
}, 180_000);

afterAll(async () => {
  await connection?.end().catch(() => {});
  container?.stop();
});

defineTieOrderTests(async (source, config) => {
  const res = await graphql({ schema: buildSchema(db, config as any).schema, source, contextValue: {} });
  expect(res.errors?.map((e) => e.message)).toBeUndefined();
  return res.data as any;
});
