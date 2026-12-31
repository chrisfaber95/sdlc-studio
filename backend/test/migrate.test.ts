import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';
import { newDatabase } from './support/database.ts';

let dir: string;
let pool: Pool;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sdlc-migrations-'));
  pool = createPool(await newDatabase());
});
afterEach(async () => {
  await pool.end();
  rmSync(dir, { recursive: true });
});

const file = (name: string, sql: string) => writeFileSync(join(dir, name), sql);
const notes = async () => (await pool.query<{ text: string }>('SELECT text FROM notes ORDER BY id')).rows.map((r) => r.text);

describe('migrate', () => {
  beforeEach(() => {
    file('001_notes.sql', 'CREATE TABLE notes (id serial, text text)');
    file('002_first.sql', "INSERT INTO notes (text) VALUES ('first')");
  });

  it('runs the files in order, each one once, also when a new one is added later', async () => {
    expect(await migrate(pool, dir)).toEqual(['001_notes.sql', '002_first.sql']);
    expect(await migrate(pool, dir)).toEqual([]);
    file('003_second.sql', "INSERT INTO notes (text) VALUES ('second')");
    expect(await migrate(pool, dir)).toEqual(['003_second.sql']);
    expect(await notes()).toEqual(['first', 'second']);
  });

  it('runs once when two processes start together', async () => {
    const ran = await Promise.all([migrate(pool, dir), migrate(pool, dir)]);
    expect(ran.flat()).toHaveLength(2);
    expect(await notes()).toEqual(['first']);
  });

  it('changes nothing when a file fails', async () => {
    await migrate(pool, dir);
    file('003_second.sql', "INSERT INTO notes (text) VALUES ('second')");
    file('004_broken.sql', 'CREATE TABEL nope');
    await expect(migrate(pool, dir)).rejects.toThrow(/syntax/);
    expect(await notes()).toEqual(['first']);
  });

  it.each(['002_twice.sql', '004_gap.sql', 'fix.sql'])('refuses the wrongly numbered file %s', async (name) => {
    file(name, 'SELECT 1');
    await expect(migrate(pool, dir)).rejects.toThrow(/expected number/);
  });

  it('runs an older release on a database that is already further', async () => {
    file('003_second.sql', "INSERT INTO notes (text) VALUES ('second')");
    await migrate(pool, dir);
    rmSync(join(dir, '003_second.sql'));
    expect(await migrate(pool, dir)).toEqual([]);
  });
});
