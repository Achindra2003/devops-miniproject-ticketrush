// Creates the schema and seeds the demo events. Idempotent: safe to run on every deploy
// (it runs as a Helm pre-install/pre-upgrade hook Job).
import { pool } from './db.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  venue       text NOT NULL,
  starts_at   timestamptz NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents >= 0)
);
CREATE TABLE IF NOT EXISTS holds (
  id         uuid PRIMARY KEY,
  event_id   integer NOT NULL REFERENCES events(id),
  email      text NOT NULL,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'confirmed', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS bookings (
  id          serial PRIMARY KEY,
  hold_id     uuid NOT NULL UNIQUE REFERENCES holds(id),
  event_id    integer NOT NULL REFERENCES events(id),
  email       text NOT NULL,
  seats       text[] NOT NULL,
  total_cents integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- One row per physical seat: the primary key makes it impossible to sell a seat twice.
CREATE TABLE IF NOT EXISTS seats (
  event_id   integer NOT NULL REFERENCES events(id),
  seat_no    text NOT NULL,
  status     text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'held', 'booked')),
  hold_id    uuid REFERENCES holds(id),
  hold_until timestamptz,
  booking_id integer REFERENCES bookings(id),
  PRIMARY KEY (event_id, seat_no)
);
CREATE INDEX IF NOT EXISTS seats_hold_idx ON seats (hold_id);
CREATE INDEX IF NOT EXISTS bookings_email_idx ON bookings (email);
`;

const EVENTS = [
  { name: 'Monsoon Beats Festival', venue: 'Pune', days: 30, price: 149900, rows: 'ABCDEFGHIJ', perRow: 12 },
  { name: 'Neon Skyline Live', venue: 'Bengaluru', days: 45, price: 249900, rows: 'ABCDEFGH', perRow: 10 },
  { name: 'Arena Night: Indie Allstars', venue: 'Hyderabad', days: 60, price: 99900, rows: 'ABCDEFGHIJKLMNOPQRST', perRow: 25 },
];

// The database may still be starting when the hook Job runs: retry the connection for up to a minute.
async function waitForDb(tries = 30) {
  for (let i = 1; ; i++) {
    try { await pool.query('SELECT 1'); return; } catch (err) {
      if (i >= tries) throw err;
      console.log(`migrate: waiting for the database (${err.message})`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

export async function migrate() {
  await waitForDb();
  // Advisory lock: two migrations running at once (e.g. a retried Job) take turns instead of racing.
  // The lock belongs to a session, so lock, migrate and unlock on one dedicated connection.
  const db = await pool.connect();
  try {
    await db.query('SELECT pg_advisory_lock(424242)');
    await createAndSeed(db);
  } finally {
    await db.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
    db.release();
  }
}

async function createAndSeed(db) {
  await db.query(SCHEMA);
  for (const e of EVENTS) {
    const { rows } = await db.query(
      `INSERT INTO events (name, venue, starts_at, price_cents) VALUES ($1, $2, now() + $3 * interval '1 day', $4)
       ON CONFLICT (name) DO UPDATE SET venue = EXCLUDED.venue RETURNING id`,
      [e.name, e.venue, e.days, e.price],
    );
    const seats = [...e.rows].flatMap((r) => Array.from({ length: e.perRow }, (_, i) => `${r}${i + 1}`));
    await db.query(
      `INSERT INTO seats (event_id, seat_no) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [rows[0].id, seats],
    );
  }
}

if (process.argv[1]?.endsWith('migrate.js')) {
  migrate()
    .then(() => { console.log('migrate: schema ready, demo events seeded'); return pool.end(); })
    .catch((err) => { console.error('migrate failed:', err.message); process.exit(1); });
}
