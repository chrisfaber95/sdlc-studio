// TO BE REMOVED with src/legacy.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { PoolConfig } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Store } from '../src/db/store.ts';
import { createPool } from '../src/db/pool.ts';
import { SqliteImporter } from '../src/legacy/importer.ts';
import { SqliteSource } from '../src/legacy/sqlite-source.ts';
import { newDatabase, openStore } from './support/database.ts';

/** The tables as the last release with SQLite made them (its first release had no repo_url). */
const OLD_SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, stack TEXT NOT NULL,
  stage TEXT NOT NULL, is_example INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE artifacts (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL, version INTEGER NOT NULL, content TEXT NOT NULL, prompt TEXT, tier TEXT NOT NULL,
  created_at TEXT NOT NULL);
INSERT INTO projects VALUES
  (3, 'Private draft', 'go', 'ideate', 0, '2026-10-01T08:00:00.123Z', '2026-10-02T08:00:00.000Z'),
  (7, 'Demo "é"', 'vue', 'ship', 1, '2026-10-03T08:00:00.000Z', '2026-10-04T08:00:00.456Z');
INSERT INTO artifacts VALUES
  (11, 7, 'idea', 1, '{"title":"Demo"}', NULL, 'local', '2026-10-03T08:00:00.001Z'),
  (12, 7, 'architecture', 1, 'v1', NULL, 'claude', '2026-10-03T09:00:00.000Z'),
  (15, 7, 'architecture', 2, 'v2', 'use events', 'claude', '2026-10-03T10:00:00.000Z');`;

let dir: string;
let path: string;
let database: PoolConfig;
let store: Store;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sdlc-import-'));
  path = join(dir, 'old.db');
  database = await newDatabase();
  store = await openStore(database);
});
afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true });
});

function writeOldFile(extra = ''): void {
  const old = new DatabaseSync(path);
  old.exec(OLD_SCHEMA + extra);
  old.close();
}

async function runImport(openSource = () => new SqliteSource(path)) {
  const pool = createPool(database);
  return new SqliteImporter(pool, openSource).run().finally(() => pool.end());
}

describe('SqliteImporter', () => {
  it('copies every project and version with ids and times, and new rows get new ids', async () => {
    writeOldFile("ALTER TABLE projects ADD COLUMN repo_url TEXT; UPDATE projects SET repo_url = 'https://github.com/me/demo' WHERE id = 7");
    expect(await runImport()).toEqual({ imported: true, projects: 2, artifacts: 3 });
    expect(await store.listProjects()).toEqual([
      { id: 3, title: 'Private draft', stack: 'go', stage: 'ideate', isExample: false, repoUrl: null, createdAt: '2026-10-01T08:00:00.123Z', updatedAt: '2026-10-02T08:00:00.000Z' },
      { id: 7, title: 'Demo "é"', stack: 'vue', stage: 'ship', isExample: true, repoUrl: 'https://github.com/me/demo', createdAt: '2026-10-03T08:00:00.000Z', updatedAt: '2026-10-04T08:00:00.456Z' },
    ]);
    expect(await store.listArtifacts(7)).toEqual([
      { id: 12, projectId: 7, kind: 'architecture', version: 1, content: 'v1', prompt: null, tier: 'claude', createdAt: '2026-10-03T09:00:00.000Z' },
      { id: 15, projectId: 7, kind: 'architecture', version: 2, content: 'v2', prompt: 'use events', tier: 'claude', createdAt: '2026-10-03T10:00:00.000Z' },
      { id: 11, projectId: 7, kind: 'idea', version: 1, content: '{"title":"Demo"}', prompt: null, tier: 'local', createdAt: '2026-10-03T08:00:00.001Z' },
    ]);
    expect((await store.createProject({ title: 'New', stack: 'go' })).id).toBe(8);
    expect((await store.addArtifact({ projectId: 7, kind: 'architecture', content: 'v3', tier: 'local' })).id).toBe(16);
  });

  it('reads a file from before publishing existed', async () => {
    writeOldFile();
    await runImport();
    expect((await store.getProject(7))?.repoUrl).toBeNull();
  });

  it('also copies what is still in the write-ahead log, as when the old app was killed', async () => {
    writeOldFile();
    const old = new DatabaseSync(path);
    old.exec("UPDATE projects SET title = 'Only in the log' WHERE id = 3");
    await runImport();
    old.close();
    expect((await store.getProject(3))?.title).toBe('Only in the log');
  });

  it('does nothing the second time, even when the old file has changed or is gone', async () => {
    writeOldFile();
    await runImport();
    await store.updateProject(3, { title: 'Renamed since' });
    rmSync(path);
    expect(await runImport()).toEqual({ imported: false, projects: 2, artifacts: 3 });
    expect((await store.getProject(3))?.title).toBe('Renamed since');
  });

  it('imports once when two start together', async () => {
    writeOldFile();
    const results = await Promise.all([runImport(), runImport()]);
    expect(results.map((r) => r.imported).sort()).toEqual([false, true]);
    expect(await store.listProjects()).toHaveLength(2);
  });

  it('imports an empty file as done', async () => {
    writeOldFile('DELETE FROM artifacts; DELETE FROM projects;');
    expect(await runImport()).toEqual({ imported: true, projects: 0, artifacts: 0 });
    expect((await store.createProject({ title: 'First', stack: 'go' })).id).toBe(1);
  });

  it('imports nothing when the counts differ', async () => {
    writeOldFile();
    class OneMissing extends SqliteSource {
      override artifacts() {
        return super.artifacts().slice(1);
      }
    }
    await expect(runImport(() => new OneMissing(path))).rejects.toThrow(/counts differ: 2 projects and 3 .* 2 and 2 copied/);
    expect(await store.listProjects()).toEqual([]);
    expect((await runImport()).imported).toBe(true);
  });

  it('imports nothing when one row is refused', async () => {
    writeOldFile("UPDATE artifacts SET tier = 'unknown' WHERE id = 15");
    await expect(runImport()).rejects.toThrow(/tier/);
    expect(await store.listProjects()).toEqual([]);
  });

  it('refuses a database that already has other projects', async () => {
    writeOldFile();
    await store.createProject({ title: 'Made before the import', stack: 'go' });
    await expect(runImport()).rejects.toThrow(/did not come from an import/);
    expect(await store.listProjects()).toHaveLength(1);
  });
});

describe('the import command', () => {
  const script = fileURLToPath(new URL('../src/legacy/import-sqlite.ts', import.meta.url));
  const command = (...args: string[]) =>
    new Promise<{ code: number; output: string }>((resolve) => {
      const env = { PGHOST: database.host, PGDATABASE: database.database, PGUSER: database.user as string };
      const child = execFile(process.execPath, [script, ...args], { env }, (_err, stdout, stderr) =>
        resolve({ code: child.exitCode ?? -1, output: stdout + stderr }),
      );
    });
  const hash = () => createHash('sha256').update(readFileSync(path)).digest('hex');

  it('imports, says what it did, and leaves the old file as it was', async () => {
    writeOldFile();
    const before = hash();
    expect(await command(path)).toEqual({ code: 0, output: `Imported 2 projects and 3 artifact versions from ${path}; the counts match.\n` });
    expect(await command(path)).toEqual({ code: 0, output: 'Already imported (2 projects and 3 artifact versions); nothing to do.\n' });
    expect(hash()).toBe(before);
    expect(await store.listProjects()).toHaveLength(2);
  });

  it('fails when the file is missing, and does not create it', async () => {
    const { code, output } = await command(path);
    expect(code).toBe(1);
    expect(output).toContain('Nothing was imported');
    expect(() => readFileSync(path)).toThrow(/ENOENT/);
  });

  it('asks for a file', async () => {
    expect((await command()).code).toBe(2);
  });
});
