// Booking logic: hold seats, confirm a hold. Every write is one transaction,
// and the seat UPDATE only succeeds on seats that are still available, so two
// buyers racing for the same seat can never both get it.
import { randomUUID } from 'node:crypto';
import { pool, tx, available } from './db.js';

export class HttpError extends Error {
  constructor(status, code, message) { super(message); Object.assign(this, { status, code }); }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SEAT = /^[A-Z][0-9]{1,2}$/;

/** Validates a hold request; returns the cleaned value or throws HttpError 400. */
export function parseHoldRequest(body, maxSeats) {
  const eventId = Number(body?.eventId);
  const email = String(body?.email ?? '').trim().toLowerCase();
  const seats = Array.isArray(body?.seats) ? [...new Set(body.seats.map(String))] : [];
  if (!Number.isInteger(eventId) || eventId < 1) throw new HttpError(400, 'bad_event', 'eventId must be a positive integer');
  if (!EMAIL.test(email) || email.length > 200) throw new HttpError(400, 'bad_email', 'a valid email is required');
  if (seats.length < 1 || seats.length > maxSeats) throw new HttpError(400, 'bad_seats', `choose 1 to ${maxSeats} seats`);
  if (!seats.every((s) => SEAT.test(s))) throw new HttpError(400, 'bad_seats', 'seat ids look like A1 or J12');
  return { eventId, email, seats };
}

export async function listEvents() {
  const { rows } = await pool.query(`
    SELECT e.id, e.name, e.venue, e.starts_at, e.price_cents,
           count(*) FILTER (WHERE ${available('s.')})::int AS available,
           count(*)::int AS total
    FROM events e JOIN seats s ON s.event_id = e.id
    GROUP BY e.id ORDER BY e.starts_at`);
  return rows;
}

export async function seatMap(eventId) {
  const { rows } = await pool.query(
    `SELECT seat_no, CASE WHEN ${available()} THEN 'available' ELSE status END AS status
     FROM seats WHERE event_id = $1
     ORDER BY substring(seat_no, 1, 1), substring(seat_no, 2)::int`, [eventId]);
  if (!rows.length) throw new HttpError(404, 'no_event', 'event not found');
  return rows;
}

export async function holdSeats({ eventId, email, seats }, holdMinutes) {
  return tx(async (c) => {
    const holdId = randomUUID();
    const ev = await c.query('SELECT id FROM events WHERE id = $1', [eventId]);
    if (!ev.rowCount) throw new HttpError(404, 'no_event', 'event not found');
    const { rows: [hold] } = await c.query(
      `INSERT INTO holds (id, event_id, email, expires_at) VALUES ($1, $2, $3, now() + $4 * interval '1 minute')
       RETURNING id, expires_at`, [holdId, eventId, email, holdMinutes]);
    const taken = await c.query(
      `UPDATE seats SET status = 'held', hold_id = $1, hold_until = $2
       WHERE event_id = $3 AND seat_no = ANY($4::text[]) AND ${available()}`,
      [holdId, hold.expires_at, eventId, seats]);
    // Fewer rows than requested: someone else got (some of) these seats first. All or nothing.
    if (taken.rowCount !== seats.length) throw new HttpError(409, 'seats_taken', 'some of these seats were just taken');
    return { holdId, eventId, seats, expiresAt: hold.expires_at };
  });
}

export async function confirmBooking(holdId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(holdId))) throw new HttpError(400, 'bad_hold', 'holdId is required');
  return tx(async (c) => {
    const { rows: [hold] } = await c.query(
      `SELECT h.*, e.price_cents FROM holds h JOIN events e ON e.id = h.event_id WHERE h.id = $1 FOR UPDATE OF h`, [holdId]);
    if (!hold) throw new HttpError(404, 'no_hold', 'hold not found');
    if (hold.status !== 'active' || hold.expires_at < new Date()) throw new HttpError(410, 'hold_expired', 'this hold has expired, please pick seats again');
    const { rows: seats } = await c.query(
      `SELECT seat_no FROM seats WHERE hold_id = $1 AND status = 'held' ORDER BY seat_no FOR UPDATE`, [holdId]);
    if (!seats.length) throw new HttpError(410, 'hold_expired', 'this hold has expired, please pick seats again');
    const seatNos = seats.map((s) => s.seat_no);
    const { rows: [booking] } = await c.query(
      `INSERT INTO bookings (hold_id, event_id, email, seats, total_cents) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, event_id, email, seats, total_cents, created_at`,
      [holdId, hold.event_id, hold.email, seatNos, hold.price_cents * seatNos.length]);
    await c.query(`UPDATE seats SET status = 'booked', booking_id = $1, hold_until = NULL WHERE hold_id = $2 AND status = 'held'`, [booking.id, holdId]);
    await c.query(`UPDATE holds SET status = 'confirmed' WHERE id = $1`, [holdId]);
    return booking;
  });
}

export async function bookingsFor(email) {
  const { rows } = await pool.query(
    `SELECT b.id, b.seats, b.total_cents, b.created_at, e.name AS event, e.venue, e.starts_at
     FROM bookings b JOIN events e ON e.id = b.event_id WHERE b.email = $1 ORDER BY b.created_at DESC`,
    [String(email ?? '').trim().toLowerCase()]);
  return rows;
}

/** Seats still available per event, for the ticketrush_seats_available gauge. */
export async function availability() {
  const { rows } = await pool.query(
    `SELECT e.name, count(*) FILTER (WHERE ${available('s.')})::int AS available
     FROM events e JOIN seats s ON s.event_id = e.id GROUP BY e.name`);
  return rows;
}
