import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Duplex } from 'node:stream';
import * as mysql from 'mysql2/promise';

export interface MysqlContainer {
  connect(database?: string): Promise<mysql.Connection>;
  /** Stops the container, unless it is one `MYSQL_TEST_CONTAINER` named. */
  stop(): void;
}

/**
 * Starts a `mysql:8` container for one test file, named after `suite`.
 *
 * Connections are tunnelled through `docker exec` into the container rather than a published
 * port, which is not reachable from every sandbox. Set MYSQL_TEST_CONTAINER to reuse a running
 * `mysql:8` container (root password `mysql`) instead of starting one.
 */
export function startMysqlContainer(suite: string): MysqlContainer {
  const reused = process.env['MYSQL_TEST_CONTAINER'];
  const name = reused || `drizzle-graphql-mysql-${suite}-${randomUUID().slice(0, 8)}`;
  if (!reused) {
    const started = spawnSync('docker', [
      'run',
      '-d',
      '--rm',
      '--name',
      name,
      '-e',
      'MYSQL_ROOT_PASSWORD=mysql',
      'mysql:8',
    ]);
    if (started.status !== 0) {
      throw new Error(`docker run failed: ${started.stderr}`);
    }
  }

  const tunnel = () => {
    const child = spawn('docker', [
      'exec',
      '-i',
      name,
      'bash',
      '-c',
      'exec 3<>/dev/tcp/127.0.0.1/3306; cat <&3 & exec cat >&3',
    ]);
    const stream: any = Duplex.from({ readable: child.stdout, writable: child.stdin } as any);
    stream.setNoDelay = () => stream;
    stream.setKeepAlive = () => stream;
    stream.setTimeout = () => stream;
    stream.on('close', () => child.kill());
    return stream;
  };

  return {
    async connect(database) {
      let last: unknown;
      for (let attempt = 0; attempt < 90; attempt++) {
        try {
          const conn = await mysql.createConnection({
            stream: tunnel,
            user: 'root',
            password: 'mysql',
            ...(database ? { database } : {}),
          } as any);
          await conn.query('select 1');
          return conn;
        } catch (error) {
          last = error;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      throw last;
    },
    stop() {
      if (!reused) {
        spawnSync('docker', ['stop', name]);
      }
    },
  };
}
