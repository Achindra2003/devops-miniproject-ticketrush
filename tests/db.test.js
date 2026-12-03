// Booking rules against a real PostgreSQL. Skipped when PGHOST is not set.
// Local: docker run -d -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=ticketrush -p 5433:5432 postgres:17-alpine
//        PGHOST=localhost PGPORT=5433 PGUSER=postgres PGPASSWORD=dev PGDATABASE=ticketrush npm test
import test from 'node:test';
import assert from 'node:assert/strict';

const skip = !process.env.PGHOST && 'PGHOST not set: no database for integration tests';

test('booking against PostgreSQL', { skip }, async (t) => {
  const { pool } = await import('../db.js');
  const { migrate } = await import('../migrate.js');
  const { holdSeats, confirmBooking, seatMap, bookingsFor } = await import('../booking.js');
  const { releaseExpiredHolds } = await import('../release-holds.js');

  await migrate();
  await migrate();   // idempotent: a second run (every deploy runs it) changes nothing
  const { rows: [event] } = await pool.query(`SELECT id FROM events WHERE name = 'Monsoon Beats Festival'`);
  // Fresh seats for every run: release everything in the last row.
  await pool.query(`UPDATE seats SET status = 'available', hold_id = NULL, hold_until = NULL, booking_id = NULL
                    WHERE event_id = $1 AND seat_no LIKE 'J%'`, [event.id]);

  await t.test('50 buyers race for the same seat: exactly one gets it', async () => {
    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) =>
      holdSeats({ eventId: event.id, email: `buyer${i}@test.dev`, seats: ['J1'] }, 10)));
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r) => r.status === 'rejected');
    assert.equal(won.length, 1);
    assert.ok(lost.every((r) => r.reason.status === 409), 'losers get 409 seats_taken');
  });

  await t.test('a hold is all or nothing: one taken seat fails the whole request', async () => {
    await assert.rejects(holdSeats({ eventId: event.id, email: 'x@test.dev', seats: ['J1', 'J2'] }, 10), { status: 409 });
    const j2 = (await seatMap(event.id)).find((s) => s.seat_no === 'J2');
    assert.equal(j2.status, 'available', 'J2 was not left half-held');
  });

  await t.test('hold → pay → booked, and the same hold cannot be paid twice', async () => {
    const hold = await holdSeats({ eventId: event.id, email: 'payer@test.dev', seats: ['J3', 'J4'] }, 10);
    const booking = await confirmBooking(hold.holdId);
    assert.deepEqual(booking.seats, ['J3', 'J4']);
    await assert.rejects(confirmBooking(hold.holdId), { status: 410 });
    const map = await seatMap(event.id);
    assert.equal(map.find((s) => s.seat_no === 'J3').status, 'booked');
    assert.ok((await bookingsFor('PAYER@test.dev')).some((b) => b.id === booking.id), 'email lookup is case-insensitive');
  });

  await t.test('an expired hold cannot be paid, its seats are back on sale, and the CronJob releases them', async () => {
    const hold = await holdSeats({ eventId: event.id, email: 'slow@test.dev', seats: ['J5'] }, 10);
    await pool.query(`UPDATE holds SET expires_at = now() - interval '1 second' WHERE id = $1`, [hold.holdId]);
    await pool.query(`UPDATE seats SET hold_until = now() - interval '1 second' WHERE hold_id = $1`, [hold.holdId]);
    await assert.rejects(confirmBooking(hold.holdId), { status: 410 });
    assert.equal((await seatMap(event.id)).find((s) => s.seat_no === 'J5').status, 'available', 'shown as available before the CronJob runs');
    const released = await releaseExpiredHolds();
    assert.ok(released.seats >= 1 && released.holds >= 1);
    const { rows: [seat] } = await pool.query(`SELECT status, hold_id FROM seats WHERE event_id = $1 AND seat_no = 'J5'`, [event.id]);
    assert.deepEqual(seat, { status: 'available', hold_id: null });
  });

  await pool.end();
});
