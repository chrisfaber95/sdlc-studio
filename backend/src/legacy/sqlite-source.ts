// TO BE REMOVED with the rest of src/legacy: the only code that still knows SQLite.
import { DatabaseSync } from 'node:sqlite';

export type OldRow = Record<string, unknown>;

export interface ImportSource {
  counts(): { projects: number; artifacts: number };
  projects(): OldRow[];
  artifacts(): OldRow[];
  close(): void;
}

/** The old database file, opened read-only and read as it was at one moment. */
export class SqliteSource implements ImportSource {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path, { readOnly: true });
    this.#db.exec('BEGIN');
  }

  counts(): { projects: number; artifacts: number } {
    const count = (table: string) => this.#db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n as number;
    return { projects: count('projects'), artifacts: count('artifacts') };
  }

  projects(): OldRow[] {
    return this.#db.prepare('SELECT * FROM projects ORDER BY id').all();
  }

  artifacts(): OldRow[] {
    return this.#db.prepare('SELECT * FROM artifacts ORDER BY id').all();
  }

  close(): void {
    this.#db.close();
  }
}
