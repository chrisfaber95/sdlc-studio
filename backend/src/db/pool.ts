import pg from 'pg';

/** Reads the standard variables (PGHOST, PGDATABASE, PGUSER); a PGHOST that starts with / is a unix socket folder. */
export function createPool(config: pg.PoolConfig = {}): pg.Pool {
  const pool = new pg.Pool({ max: 5, connectionTimeoutMillis: 5000, ...config });
  // An idle connection breaks when PostgreSQL restarts. The pool replaces it; without a listener the process would stop.
  pool.on('error', (err) => console.error(`PostgreSQL connection lost: ${err.message}`));
  return pool;
}

/** Runs `work` in one transaction on one connection; any error rolls everything back. */
export async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => (broken = true));
    throw err;
  } finally {
    client.release(broken);
  }
}
