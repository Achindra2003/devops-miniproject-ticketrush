// Flash-sale simulator: many buyers at once, each browsing, holding seats and paying (some give up).
//   node scripts/flash-sale.js [--users 60] [--seconds 180] [--url http://localhost:8281] [--event "Arena Night"]
// Prints what the buyers experienced and checks that no seat was ever sold twice.
import http from 'node:http';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const BASE = arg('url', 'http://localhost:8281');
const USERS = Number(arg('users', 60));
const SECONDS = Number(arg('seconds', 180));
const EVENT = arg('event', 'Arena Night');

// agent: false = a new connection per request, so the Service spreads buyers over every Pod
// (with keep-alive, kube-proxy pins each buyer to one Pod and the HPA demo looks broken).
function request(method, path, body) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = http.request(`${BASE}${path}`, { method, agent: false, headers: { 'content-type': 'application/json' }, timeout: 10_000 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, json, ms: Date.now() - t0 }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0, json: null, ms: Date.now() - t0 }));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

const stats = { requests: 0, failed: 0, held: 0, conflicts: 0, confirmed: 0, abandoned: 0, soldOut: 0, latencies: [] };
const soldSeats = new Map();   // seat -> booking id; a second booking for the same seat is a double sale
let doubleSales = 0;
const track = (r) => {
  stats.requests++;
  stats.latencies.push(r.ms);
  if (r.status === 0 || r.status >= 500) stats.failed++;
  return r;
};

const events = (await request('GET', '/api/events')).json;
if (!events) { console.error(`cannot reach ${BASE}`); process.exit(1); }
const event = events.find((e) => e.name.includes(EVENT)) || events[0];
console.log(`Flash sale: ${USERS} buyers for ${SECONDS} s on "${event.name}" (${event.available} seats left) at ${BASE}`);

const end = Date.now() + SECONDS * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function buyer(n) {
  while (Date.now() < end) {
    track(await request('GET', '/api/events'));
    const seats = track(await request('GET', `/api/events/${event.id}/seats`)).json;
    const free = Array.isArray(seats) ? seats.filter((s) => s.status === 'available') : [];
    if (!free.length) { stats.soldOut++; await sleep(500); continue; }
    // Popular seats first: buyers crowd the front rows, which is what makes conflicts happen.
    const pick = free.slice(0, 15)[Math.floor(Math.random() * Math.min(15, free.length))];
    const want = [pick.seat_no];
    const hold = track(await request('POST', '/api/holds', { eventId: event.id, seats: want, email: `buyer${n}@flash.test` }));
    if (hold.status === 409) { stats.conflicts++; continue; }
    if (hold.status !== 201) continue;
    stats.held++;
    await sleep(200 + Math.random() * 800);           // "entering card details"
    if (Math.random() < 0.15) { stats.abandoned++; continue; }   // gives up: the CronJob will release the seat
    const booking = track(await request('POST', '/api/bookings', { holdId: hold.json.holdId }));
    if (booking.status === 201) {
      stats.confirmed++;
      for (const s of booking.json.seats) {
        if (soldSeats.has(s)) doubleSales++;
        soldSeats.set(s, booking.json.id);
      }
    }
  }
}

const progress = setInterval(() => console.log(`  ${Math.round((end - Date.now()) / 1000)} s left · ${stats.requests} requests · ${stats.confirmed} tickets sold · ${stats.failed} failed`), 15_000);
await Promise.all(Array.from({ length: USERS }, (_, i) => buyer(i)));
clearInterval(progress);

const sorted = stats.latencies.sort((a, b) => a - b);
const p = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
console.log(`
Result
  requests            ${stats.requests} (${(stats.requests / SECONDS).toFixed(1)}/s)
  failed (5xx/no answer) ${stats.failed} (${((100 * stats.failed) / stats.requests).toFixed(2)} %)
  latency             p50 ${p(0.5)} ms · p95 ${p(0.95)} ms · p99 ${p(0.99)} ms
  seats held          ${stats.held}
  tickets sold        ${stats.confirmed}
  lost a seat race    ${stats.conflicts} (409: another buyer was faster; expected)
  abandoned holds     ${stats.abandoned} (released by the CronJob after the hold expires)
  double sales        ${doubleSales}`);
process.exit(doubleSales ? 1 : 0);
