import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { inTransaction } from './pool.ts';

/** backend/migrations, seen from backend/src/db or backend/dist/db. */
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));
const FILE_NAME = /^(\d{3})_[a-z0-9_]+\.sql$/;
/** Any fixed number: two processes that start together must not migrate at the same time. */
const LOCK_KEY = 811_100;

async function migrationFiles(dir: string): Promise<string[]> {
  const files = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort();
  files.forEach((name, i) => {
    if (Number(FILE_NAME.exec(name)?.[1]) !== i + 1) {
      throw new Error(`Migration ${name}: expected number ${String(i + 1).padStart(3, '0')}, as NNN_name.sql without gaps`);
    }
  });
  return files;
}

/** Runs the numbered SQL files that this database has not had yet, in order, all in one transaction. Returns their names. */
export async function migrate(pool: pg.Pool, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  const files = await migrationFiles(dir);
  return inTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ last: number }>('SELECT COALESCE(MAX(version), 0) AS last FROM schema_migrations');
    const last = rows[0]!.last;
    const pending = files.slice(last);
    for (const [i, name] of pending.entries()) {
      await client.query(await readFile(join(dir, name), 'utf8'));
      await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [last + i + 1, name]);
    }
    return pending;
  });
}
