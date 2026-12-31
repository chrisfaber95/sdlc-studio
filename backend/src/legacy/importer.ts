// TO BE REMOVED with the rest of src/legacy.
import type pg from 'pg';
import { inTransaction } from '../db/pool.ts';
import type { ImportSource, OldRow } from './sqlite-source.ts';

export interface ImportResult {
  /** False: an earlier run already imported these, and this run changed nothing. */
  imported: boolean;
  projects: number;
  artifacts: number;
}

type Counts = Omit<ImportResult, 'imported'>;

/** Copies every project and artifact version, with their ids and times, in one transaction. Runs once per database. */
export class SqliteImporter {
  readonly #pool: pg.Pool;
  readonly #openSource: () => ImportSource;

  /** The source is only opened when there is something to import: afterwards the old file may be gone. */
  constructor(pool: pg.Pool, openSource: () => ImportSource) {
    this.#pool = pool;
    this.#openSource = openSource;
  }

  run(): Promise<ImportResult> {
    return inTransaction(this.#pool, async (client) => {
      await client.query('LOCK TABLE sqlite_import, projects, artifacts IN EXCLUSIVE MODE');
      const done = (await client.query<Counts>('SELECT projects, artifacts FROM sqlite_import')).rows[0];
      if (done) return { imported: false, ...done };
      const before = await this.#count(client);
      if (before.projects > 0) {
        throw new Error(`the database already has ${before.projects} projects that did not come from an import`);
      }
      const source = this.#openSource();
      try {
        return { imported: true, ...(await this.#copy(client, source)) };
      } finally {
        source.close();
      }
    });
  }

  async #copy(client: pg.PoolClient, source: ImportSource): Promise<Counts> {
    for (const row of source.projects()) await this.#addProject(client, row);
    for (const row of source.artifacts()) await this.#addArtifact(client, row);
    const [old, now] = [source.counts(), await this.#count(client)];
    if (old.projects !== now.projects || old.artifacts !== now.artifacts) {
      throw new Error(
        `the counts differ: ${old.projects} projects and ${old.artifacts} artifact versions in the old file, ` +
          `${now.projects} and ${now.artifacts} copied`,
      );
    }
    for (const table of ['projects', 'artifacts']) {
      await client.query(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), MAX(id)) FROM ${table}`);
    }
    await client.query('INSERT INTO sqlite_import (projects, artifacts) VALUES ($1, $2)', [now.projects, now.artifacts]);
    return now;
  }

  async #addProject(client: pg.PoolClient, r: OldRow): Promise<void> {
    await client.query(
      `INSERT INTO projects (id, title, stack, stage, is_example, repo_url, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      // Files from before publishing existed have no repo_url column.
      [r.id, r.title, r.stack, r.stage, r.is_example === 1, r.repo_url ?? null, r.created_at, r.updated_at],
    );
  }

  async #addArtifact(client: pg.PoolClient, r: OldRow): Promise<void> {
    await client.query(
      `INSERT INTO artifacts (id, project_id, kind, version, content, prompt, tier, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [r.id, r.project_id, r.kind, r.version, r.content, r.prompt, r.tier, r.created_at],
    );
  }

  async #count(client: pg.PoolClient): Promise<Counts> {
    const { rows } = await client.query<Counts>(
      'SELECT (SELECT COUNT(*)::int FROM projects) AS projects, (SELECT COUNT(*)::int FROM artifacts) AS artifacts',
    );
    return rows[0]!;
  }
}
