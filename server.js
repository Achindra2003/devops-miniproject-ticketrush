// TicketRush API + web UI. Node's built-in http module, PostgreSQL via `pg`, Prometheus metrics at /metrics.
// Achindra Sharma (2547105) — MCA Trimester 5 DevOps mini project.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { HttpError, parseHoldRequest, listEvents, seatMap, holdSeats, confirmBooking, bookingsFor, availability } from './booking.js';
import { Registry, CONTENT_TYPE } from './metrics.js';

// ---------- configuration (ConfigMap / Secret / build stamp) ----------
const config = {
  port: Number(process.env.PORT || 3000),
  holdMinutes: Number(process.env.HOLD_MINUTES || 10),
  maxSeats: Number(process.env.MAX_SEATS_PER_HOLD || 4),
  banner: process.env.BANNER || '',
};
const build = {
  version: process.env.APP_VERSION || '1.0.0',
  commit: process.env.GIT_SHA || 'unknown',
  build: process.env.BUILD_NUMBER || '',
  builtBy: process.env.BUILT_BY || 'local',
};

// ---------- metrics ----------
export const metrics = new Registry();
const httpRequests = metrics.counter('ticketrush_http_requests_total', 'HTTP requests by route and status code.', ['route', 'method', 'code']);
const httpDuration = metrics.histogram('ticketrush_http_request_duration_seconds', 'HTTP request latency.', ['route'],
  [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]);
const bookingsTotal = metrics.counter('ticketrush_bookings_total', 'Booking confirmations by result (confirmed, expired, error).', ['result']);
const holdsTotal = metrics.counter('ticketrush_seat_holds_total', 'Seat hold attempts by result (held, conflict, rejected, error).', ['result']);
const seatsAvailable = metrics.gauge('ticketrush_seats_available', 'Seats still on sale, per event.', ['event']);
metrics.gauge('ticketrush_build_info', 'Build that is running (always 1).', ['version', 'commit', 'build'])
  .set({ version: build.version, commit: build.commit.slice(0, 12), build: build.build }, 1);
const started = Date.now() / 1000;
metrics.gauge('process_start_time_seconds', 'Start time of the process (unix seconds).').set(Math.round(started));
metrics.gauge('process_resident_memory_bytes', 'Resident memory.', [], (g) => g.set(process.memoryUsage().rss));

// Known routes only, so a scanner hitting random URLs cannot create unbounded label values.
const routeOf = (method, path) => {
  if (path === '/api/events') return '/api/events';
  if (/^\/api\/events\/\d+\/seats$/.test(path)) return '/api/events/:id/seats';
  if (['/api/holds', '/api/bookings', '/healthz', '/readyz', '/metrics', '/version', '/api/config'].includes(path)) return path;
  if (method === 'GET' && !path.startsWith('/api/')) return 'static';
  return 'other';
};

// ---------- helpers ----------
const PUBLIC = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const send = (res, status, body, type = 'application/json') => {
  // Connection: close spreads load across Pods (kube-proxy balances per TCP connection).
  res.writeHead(status, { 'content-type': type, connection: 'close', 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 10_000) throw new HttpError(413, 'too_large', 'request body too large');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw new HttpError(400, 'bad_json', 'body must be JSON'); }
}

async function serveStatic(res, path) {
  const file = normalize(join(PUBLIC, path === '/' ? 'index.html' : path));
  if (!file.startsWith(PUBLIC)) return send(res, 404, { error: 'not_found' });   // no ../ escapes
  try {
    send(res, 200, await readFile(file), TYPES[extname(file)] || 'application/octet-stream');
  } catch {
    send(res, 404, { error: 'not_found' });
  }
}

// ---------- routes ----------
async function route(req, res, url) {
  const { pathname: path } = url;
  const m = req.method;

  if (m === 'GET' && path === '/healthz') return send(res, 200, { status: 'ok' });
  if (m === 'GET' && path === '/readyz') {
    // Database reachable? Used by the smoke test and by people debugging; not the readiness probe (see the chart).
    try { await pool.query('SELECT 1'); return send(res, 200, { status: 'ready' }); } catch { return send(res, 503, { status: 'db_unreachable' }); }
  }
  if (m === 'GET' && path === '/version') return send(res, 200, build);
  if (m === 'GET' && path === '/api/config') return send(res, 200, { banner: config.banner, holdMinutes: config.holdMinutes, maxSeats: config.maxSeats, ...build });
  if (m === 'GET' && path === '/metrics') {
    try { for (const r of await availability()) seatsAvailable.set({ event: r.name }, r.available); } catch { /* DB down: keep last values */ }
    return send(res, 200, metrics.render(), CONTENT_TYPE);
  }

  if (m === 'GET' && path === '/api/events') return send(res, 200, await listEvents());
  const seats = path.match(/^\/api\/events\/(\d+)\/seats$/);
  if (m === 'GET' && seats) return send(res, 200, await seatMap(Number(seats[1])));

  if (m === 'POST' && path === '/api/holds') {
    let request;
    try { request = parseHoldRequest(await readJson(req), config.maxSeats); } catch (err) { holdsTotal.inc({ result: 'rejected' }); throw err; }
    try {
      const hold = await holdSeats(request, config.holdMinutes);
      holdsTotal.inc({ result: 'held' });
      return send(res, 201, hold);
    } catch (err) {
      holdsTotal.inc({ result: err.status === 409 ? 'conflict' : err.status ? 'rejected' : 'error' });
      throw err;
    }
  }
  if (m === 'POST' && path === '/api/bookings') {
    try {
      const booking = await confirmBooking((await readJson(req)).holdId);
      bookingsTotal.inc({ result: 'confirmed' });
      return send(res, 201, booking);
    } catch (err) {
      bookingsTotal.inc({ result: err.status === 410 ? 'expired' : err.status ? 'rejected' : 'error' });
      throw err;
    }
  }
  if (m === 'GET' && path === '/api/bookings') return send(res, 200, await bookingsFor(url.searchParams.get('email')));

  if (m === 'GET' && !path.startsWith('/api/')) return serveStatic(res, path);
  throw new HttpError(404, 'not_found', 'no such endpoint');
}

export const server = http.createServer(async (req, res) => {
  const t0 = process.hrtime.bigint();
  const url = new URL(req.url, 'http://localhost');
  try {
    await route(req, res, url);
  } catch (err) {
    if (err instanceof HttpError) send(res, err.status, { error: err.code, message: err.message });
    else { console.error(`${req.method} ${url.pathname}:`, err.message); send(res, 500, { error: 'internal', message: 'something went wrong, please retry' }); }
  } finally {
    const r = routeOf(req.method, url.pathname);
    httpRequests.inc({ route: r, method: req.method, code: String(res.statusCode) });
    httpDuration.observe({ route: r }, Number(process.hrtime.bigint() - t0) / 1e9);
  }
});

if (process.argv[1]?.endsWith('server.js')) {
  server.listen(config.port, () => console.log(`TicketRush ${build.version} (${build.commit.slice(0, 12)}) on :${config.port}`));
  // Kubernetes sends SIGTERM on rollout: finish in-flight requests, then close DB connections.
  process.on('SIGTERM', () => {
    console.log('SIGTERM: draining');
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
