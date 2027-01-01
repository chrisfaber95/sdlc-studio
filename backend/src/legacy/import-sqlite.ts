// TO BE REMOVED with the rest of src/legacy: copies the old SQLite file to PostgreSQL, once. A second run does nothing.
// Run as: node backend/dist/legacy/import-sqlite.js <old .db file>, with the PG* variables of the app.
import { migrate } from '../db/migrate.ts';
import { createPool } from '../db/pool.ts';
import { SqliteImporter } from './importer.ts';
import { SqliteSource } from './sqlite-source.ts';

const path = process.argv[2];
if (!path || process.argv.length > 3) {
  console.error('Usage: import-sqlite.js <old .db file>');
  process.exit(2);
}

const pool = createPool();
try {
  await migrate(pool);
  const { imported, projects, artifacts } = await new SqliteImporter(pool, () => new SqliteSource(path)).run();
  const what = `${projects} projects and ${artifacts} artifact versions`;
  console.log(imported ? `Imported ${what} from ${path}; the counts match.` : `Already imported (${what}); nothing to do.`);
} catch (err) {
  console.error(`Nothing was imported: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
