// PostgreSQL access. Connection settings come from the standard PG* environment variables
// (PGHOST, PGUSER, PGDATABASE from the ConfigMap, PGPASSWORD from the Secret).
import pg from 'pg';

export const pool = new pg.Pool({ max: 10, connectionTimeoutMillis: 3000, idleTimeoutMillis: 30000 });
pool.on('error', (err) => console.error('pg pool error:', err.message));   // a dropped idle connection must not crash the API

/** Run fn(client) inside one transaction; roll back on any error. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// A seat whose hold has expired counts as available even before the CronJob releases it,
// so a slow or failed CronJob can never block a sale.
export const available = (t = '') => `(${t}status = 'available' OR (${t}status = 'held' AND ${t}hold_until < now()))`;
