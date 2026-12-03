// CronJob entry point: puts seats from expired, unpaid holds back on sale.
// Runs every minute in Kubernetes (concurrencyPolicy: Forbid).
import { pool, tx } from './db.js';

export async function releaseExpiredHolds() {
  return tx(async (c) => {
    const holds = await c.query(
      `UPDATE holds SET status = 'expired' WHERE status = 'active' AND expires_at < now() RETURNING id`,
    );
    const seats = await c.query(
      `UPDATE seats SET status = 'available', hold_id = NULL, hold_until = NULL
       WHERE status = 'held' AND hold_until < now()`,
    );
    return { holds: holds.rowCount, seats: seats.rowCount };
  });
}

if (process.argv[1]?.endsWith('release-holds.js')) {
  releaseExpiredHolds()
    .then((r) => { console.log(`release-holds: expired ${r.holds} holds, released ${r.seats} seats`); return pool.end(); })
    .catch((err) => { console.error('release-holds failed:', err.message); process.exit(1); });
}
