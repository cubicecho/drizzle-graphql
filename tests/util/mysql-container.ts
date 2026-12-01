import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import * as mysql from 'mysql2/promise';

/** On every container started here, with the suite as its value, to find what a killed run left. */
const CONTAINER_LABEL = 'drizzle-graphql.test';

/**
 * The Docker host the dockerode suites reach: DOCKER_HOST, or else the local socket. The `docker`
 * CLI alone would follow DOCKER_CONTEXT or the active context instead, which may be a remote
 * server, so every call passes this as `--host`.
 */
function dockerHost(): string {
  if (process.env['DOCKER_HOST']) {
    return process.env['DOCKER_HOST'];
  }
  if (process.platform === 'win32') {
    return 'npipe:////./pipe/docker_engine';
  }
  const userSocket = join(homedir(), '.docker', 'run', 'docker.sock');
  return `unix://${existsSync(userSocket) ? userSocket : '/var/run/docker.sock'}`;
}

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
 * `mysql:8` container (root password `mysql`) on the same Docker host instead of starting one.
 */
export function startMysqlContainer(suite: string): MysqlContainer {
  const host = dockerHost();
  const reused = process.env['MYSQL_TEST_CONTAINER'];
  const name = reused || `drizzle-graphql-mysql-${suite}-${randomUUID().slice(0, 8)}`;
  if (!reused) {
    const started = spawnSync('docker', [
      '--host',
      host,
      'run',
      '-d',
      '--rm',
      '--name',
      name,
      '--label',
      `${CONTAINER_LABEL}=${suite}`,
      '-e',
      'MYSQL_ROOT_PASSWORD=mysql',
      'mysql:8',
    ]);
    if (started.status !== 0) {
      throw new Error(`docker run failed on ${host}: ${started.error?.message ?? started.stderr}`);
    }
  }

  const tunnel = () => {
    const child = spawn('docker', [
      '--host',
      host,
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
        spawnSync('docker', ['--host', host, 'stop', name]);
      }
    },
  };
}
