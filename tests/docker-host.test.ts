// The containers tests/util/mysql-container.ts starts land on the local Docker, whatever context
// the `docker` CLI would pick, and every call reaches the same host. Nothing here runs docker.
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startMysqlContainer } from './util/mysql-container';

const LOCAL_HOST =
  /^(unix:\/\/(\/var\/run\/docker\.sock|.*\/\.docker\/run\/docker\.sock)|npipe:\/\/\/\/\.\/pipe\/docker_engine)$/;

vi.mock('node:child_process', () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
// Opens the tunnel the way mysql2 does, without speaking its protocol.
vi.mock('mysql2/promise', () => ({
  createConnection: async (options: any) => {
    options.stream();
    return { query: async () => {} };
  },
}));

const dockerCalls = (): string[][] =>
  [...vi.mocked(spawnSync).mock.calls, ...vi.mocked(spawn).mock.calls].map(([command, args]) => {
    expect(command).toBe('docker');
    return args as string[];
  });

/** Runs, connects to and stops a container, and returns each call's arguments after the host. */
const lifecycle = async (expectHost: (host: string) => void): Promise<string[][]> => {
  const container = startMysqlContainer('docker-host');
  await container.connect();
  // The host is settled at the start, so the stop reaches the container that was run.
  vi.stubEnv('DOCKER_HOST', 'tcp://changed.invalid:1');
  container.stop();
  return dockerCalls().map(([flag, host, ...rest]) => {
    expect(flag).toBe('--host');
    expectHost(host as string);
    return rest;
  });
};

beforeEach(() => {
  vi.mocked(spawnSync).mockReturnValue({ status: 0 } as any);
  vi.mocked(spawn).mockImplementation(
    () => ({ stdout: new PassThrough(), stdin: new PassThrough(), kill: () => true }) as any,
  );
  vi.stubEnv('DOCKER_HOST', undefined);
  vi.stubEnv('DOCKER_CONTEXT', 'remote.invalid');
  vi.stubEnv('MYSQL_TEST_CONTAINER', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('startMysqlContainer', () => {
  it('runs, tunnels and stops on the local Docker, whatever the context', async () => {
    const calls = await lifecycle((host) => expect(host).toMatch(LOCAL_HOST));
    expect(calls.map(([command]) => command)).toEqual(['run', 'stop', 'exec']);
  });

  it('follows DOCKER_HOST for every call', async () => {
    vi.stubEnv('DOCKER_HOST', 'tcp://elsewhere.invalid:2375');
    const calls = await lifecycle((host) => expect(host).toBe('tcp://elsewhere.invalid:2375'));
    expect(calls).toHaveLength(3);
  });

  it('labels the container it starts', async () => {
    const [run] = await lifecycle(() => {});
    expect(run).toContain('drizzle-graphql.test=docker-host');
  });

  it('neither starts nor stops a container MYSQL_TEST_CONTAINER names', async () => {
    vi.stubEnv('MYSQL_TEST_CONTAINER', 'mine');
    const calls = await lifecycle((host) => expect(host).toMatch(LOCAL_HOST));
    expect(calls.map(([command, , name]) => [command, name])).toEqual([['exec', 'mine']]);
  });

  it('fails, naming the host, when docker cannot run', () => {
    vi.mocked(spawnSync).mockReturnValue({ status: null, error: new Error('spawnSync docker ENOENT') } as any);
    expect(() => startMysqlContainer('docker-host')).toThrow(/^docker run failed on .*ENOENT$/);
  });
});
