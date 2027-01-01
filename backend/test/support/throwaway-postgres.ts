import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';

const run = promisify(execFile);
/** Like the app's role on the box: no superuser, it only owns its database. */
const APP_ROLE = 'sdlc_studio';

/** The folder with initdb and pg_ctl of the newest installed PostgreSQL (Ubuntu's package). */
function binaries(): string {
  const root = '/usr/lib/postgresql';
  const versions = existsSync(root) ? readdirSync(root).sort((a, b) => Number(b) - Number(a)) : [];
  const found = versions.map((v) => join(root, v, 'bin')).find((bin) => existsSync(join(bin, 'initdb')));
  if (!found) throw new Error(`These tests need PostgreSQL in ${root}: sudo apt install postgresql`);
  return found;
}

/** A PostgreSQL server of our own, only on a socket in a new folder, and gone afterwards. */
export class ThrowawayPostgres {
  readonly #bin = binaries();
  // Directly in /tmp: a socket path may be at most 107 characters.
  readonly socketDir = mkdtempSync('/tmp/pg-sdlc-');
  readonly #data = join(this.socketDir, 'data');

  static async start(): Promise<ThrowawayPostgres> {
    const server = new ThrowawayPostgres();
    try {
      await server.#start();
    } catch (err) {
      server.#remove();
      throw err;
    }
    return server;
  }

  async #start(): Promise<void> {
    await run(join(this.#bin, 'initdb'), ['-D', this.#data, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--no-sync']);
    const options = `-c listen_addresses='' -c unix_socket_directories=${this.socketDir} -c fsync=off`;
    await run(join(this.#bin, 'pg_ctl'), ['-D', this.#data, '-w', '-l', join(this.socketDir, 'log'), '-o', options, 'start']);
    await asAdmin(this.socketDir, `CREATE ROLE ${APP_ROLE} LOGIN`);
  }

  async stop(): Promise<void> {
    await run(join(this.#bin, 'pg_ctl'), ['-D', this.#data, '-w', '-m', 'immediate', 'stop']);
    this.#remove();
  }

  #remove(): void {
    rmSync(this.socketDir, { recursive: true, force: true });
  }
}

async function asAdmin(socketDir: string, sql: string): Promise<void> {
  const client = new pg.Client({ host: socketDir, port: 5432, user: 'postgres', database: 'postgres' });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** A new, empty database on the throwaway server, and how to connect to it as the app's role. */
export async function createDatabase(socketDir: string): Promise<pg.PoolConfig> {
  const database = `test_${randomUUID().replaceAll('-', '')}`;
  await asAdmin(socketDir, `CREATE DATABASE ${database} OWNER ${APP_ROLE}`);
  return { host: socketDir, port: 5432, user: APP_ROLE, database };
}
