// MySQL half of tests/pglite/on-write-on-commit.test.ts: `payload.onCommit` callbacks run
// after the commit — a second connection reads the row from inside the callback — and are
// dropped when the transaction rolls back. MySQL runs `onWrite` hooks but rejects nested
// writes, so this covers the hook-forced transaction and `transactions: 'auto'`.
//
// See tests/util/mysql-container.ts for how it gets its database.
import { randomUUID } from 'node:crypto';
import { buildRelations, sql } from 'drizzle-orm';
import { int, mysqlTable, text } from 'drizzle-orm/mysql-core';
import { drizzle } from 'drizzle-orm/mysql2';
import { type GraphQLSchema, graphql } from 'graphql';
import type * as mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type BuildSchemaConfig, buildSchema, type WriteHookPayload } from '@/index';
import { type MysqlContainer, startMysqlContainer } from './util/mysql-container';

const Items = mysqlTable('items', {
  id: int('id').primaryKey(),
  name: text('name'),
});
const relations = buildRelations({ Items }, {});

let container: MysqlContainer | undefined;
let connection: mysql.Connection | undefined;
/** A second session, outside the mutation's transaction: it only sees committed rows. */
let observer: mysql.Connection | undefined;
let db: any;
let events: string[];

const buildWith = (config: Partial<BuildSchemaConfig>): GraphQLSchema =>
  buildSchema(db, { onError: (error: unknown) => error as Error, ...config } as any).schema;

const committedIds = async () => {
  const [rows] = await observer!.query('SELECT id FROM items ORDER BY id');
  return (rows as { id: number }[]).map((row) => row.id).join(',');
};

const deferRead = (payload: WriteHookPayload) => {
  events.push(`hook:${payload.operation}`);
  payload.onCommit(async () => {
    events.push(`commit:${payload.operation}:${await committedIds()}`);
  });
};

beforeAll(async () => {
  container = startMysqlContainer('on-commit');
  const database = `on_commit_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = await container.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  await admin.end();
  connection = await container.connect(database);
  observer = await container.connect(database);
  db = (drizzle as any)({ client: connection, relations });
  await connection.query('CREATE TABLE items (id int PRIMARY KEY, name text)');
}, 180_000);

afterAll(async () => {
  await connection?.end().catch(() => {});
  await observer?.end().catch(() => {});
  container?.stop();
});

beforeEach(async () => {
  events = [];
  await db.execute(sql`DELETE FROM items`);
  await db.insert(Items).values([{ id: 1, name: 'one' }]);
});

describe.sequential('MySQL onCommit', () => {
  it('runs after the commit: another session sees the row', async () => {
    const schema = buildWith({ onWrite: { Items: deferRead } });

    const res = await graphql({
      schema,
      source: 'mutation { createItems(values: [{ id: 2, name: "two" }]) { isSuccess } }',
      contextValue: {},
    });

    expect(res.errors).toBeUndefined();
    expect(events).toEqual(['hook:insert', 'commit:insert:1,2']);
  });

  it('drops the callbacks when a later hook rolls the field back', async () => {
    const schema = buildWith({
      onWrite: {
        Items: {
          before: (payload) => {
            payload.onCommit(() => void events.push('commit:before'));
          },
          after: () => {
            throw new Error('rejected');
          },
        },
      },
    });

    const res = await graphql({
      schema,
      source: 'mutation { createItems(values: [{ id: 2, name: "two" }]) { isSuccess } }',
      contextValue: {},
    });

    expect(res.errors?.[0]?.message).toContain('rejected');
    expect(await committedIds()).toBe('1');
    expect(events).toEqual([]);
  });

  it("under transactions: 'auto', runs after the shared commit and drops on a later field's failure", async () => {
    const schema = buildWith({ transactions: 'auto', onWrite: { Items: deferRead } });

    const ok = await graphql({
      schema,
      source: `mutation {
        a: createItems(values: [{ id: 2 }]) { isSuccess }
        b: createItems(values: [{ id: 3 }]) { isSuccess }
      }`,
      contextValue: {},
    });
    expect(ok.errors).toBeUndefined();
    expect(events).toEqual(['hook:insert', 'hook:insert', 'commit:insert:1,2,3', 'commit:insert:1,2,3']);

    events = [];
    const failed = await graphql({
      schema,
      source: `mutation {
        a: createItems(values: [{ id: 4 }]) { isSuccess }
        b: createItems(values: [{ id: 1 }]) { isSuccess }
      }`,
      contextValue: {},
    });
    expect(failed.errors).toBeDefined();
    expect(await committedIds()).toBe('1,2,3');
    expect(events).toEqual(['hook:insert']);
  });
});
