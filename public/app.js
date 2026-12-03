// TicketRush browser UI: events → seat map → hold → pay. Plain JS, no framework.
const $ = (id) => document.getElementById(id);
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN')}`;
const when = (iso) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `request failed (${res.status})`);
  return data;
}

const state = { config: { maxSeats: 4 }, event: null, selected: new Set(), hold: null, timer: null };

function show(view) {
  for (const v of ['events-view', 'event-view', 'mine-view']) $(v).hidden = v !== view;
}
function message(text, kind = '') { $('message').textContent = text; $('message').className = kind; }

// ---------- events ----------
async function loadEvents() {
  show('events-view');
  try {
    const events = await api('/api/events');
    $('events').innerHTML = events.map((e) => `
      <article class="card">
        <h2>${esc(e.name)}</h2>
        <p class="muted">${esc(e.venue)} · ${when(e.starts_at)}</p>
        <p>${rupees(e.price_cents)} · <span class="left">${e.available} of ${e.total} seats left</span></p>
        <button type="button" data-id="${e.id}" ${e.available ? '' : 'disabled'}>${e.available ? 'Choose seats' : 'Sold out'}</button>
      </article>`).join('');
    $('events').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { location.hash = `#event-${b.dataset.id}`; }));
  } catch (err) {
    $('events').textContent = `Could not load events: ${err.message}`;
  }
}

// ---------- seat map ----------
async function openEvent(event) {
  state.event = event;
  state.selected.clear();
  clearHold();
  show('event-view');
  $('event-title').textContent = event.name;
  $('event-meta').textContent = `${event.venue} · ${when(event.starts_at)} · ${rupees(event.price_cents)} per seat`;
  message('');
  await drawSeats();
}

async function drawSeats() {
  const seats = await api(`/api/events/${state.event.id}/seats`);
  const perRow = Math.max(...seats.map((s) => Number(s.seat_no.slice(1))));
  $('seats').style.gridTemplateColumns = `repeat(${perRow}, 30px)`;
  $('seats').innerHTML = seats.map((s) => {
    const cls = state.selected.has(s.seat_no) ? 'selected' : s.status;
    return `<button type="button" class="seat ${cls}" data-seat="${s.seat_no}" ${s.status === 'available' ? '' : 'disabled'} aria-label="Seat ${s.seat_no} ${s.status}">${s.seat_no}</button>`;
  }).join('');
  $('seats').querySelectorAll('.seat.available, .seat.selected').forEach((b) => b.addEventListener('click', () => toggle(b.dataset.seat)));
  updatePicked();
}

function toggle(seat) {
  if (state.hold) return;
  if (state.selected.has(seat)) state.selected.delete(seat);
  else if (state.selected.size < state.config.maxSeats) state.selected.add(seat);
  else return message(`You can pick up to ${state.config.maxSeats} seats.`, 'err');
  message('');
  drawSeats();
}

function updatePicked() {
  const n = state.selected.size;
  $('picked').textContent = n ? `Seats ${[...state.selected].join(', ')}` : 'No seats selected';
  $('total').textContent = n ? `· ${rupees(n * state.event.price_cents)}` : '';
  $('hold-btn').disabled = !n || Boolean(state.hold);
}

// ---------- hold & pay ----------
$('hold-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    state.hold = await api('/api/holds', { eventId: state.event.id, seats: [...state.selected], email: $('email').value });
    $('held-seats').textContent = state.hold.seats.join(', ');
    $('checkout').hidden = false;
    $('hold-form').hidden = true;
    tick();
    state.timer = setInterval(tick, 1000);
    message('');
  } catch (err) {
    message(err.message, 'err');
    state.selected.clear();
    await drawSeats();
  }
});

function tick() {
  const left = Math.max(0, Math.round((new Date(state.hold.expiresAt) - Date.now()) / 1000));
  $('countdown').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  if (!left) { clearHold(); message('Your hold expired. Please pick seats again.', 'err'); drawSeats(); }
}

function clearHold() {
  clearInterval(state.timer);
  state.hold = null;
  $('checkout').hidden = true;
  $('hold-form').hidden = false;
}

$('pay-btn').addEventListener('click', async () => {
  try {
    const booking = await api('/api/bookings', { holdId: state.hold.holdId });
    clearHold();
    state.selected.clear();
    message(`Booked! Booking #${booking.id}: seats ${booking.seats.join(', ')}, ${rupees(booking.total_cents)}.`, 'ok');
    await drawSeats();
  } catch (err) {
    clearHold();
    message(err.message, 'err');
    await drawSeats();
  }
});

// ---------- my bookings ----------
$('mine-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const list = await api(`/api/bookings?email=${encodeURIComponent($('mine-email').value)}`);
  $('mine').innerHTML = list.length ? list.map((b) => `
    <article class="card">
      <h2>${esc(b.event)}</h2>
      <p class="muted">${esc(b.venue)} · ${when(b.starts_at)}</p>
      <p>Booking #${b.id} · seats <strong>${b.seats.map(esc).join(', ')}</strong> · ${rupees(b.total_cents)}</p>
    </article>`).join('') : '<p class="muted">No bookings for this email yet.</p>';
});

// ---------- navigation ----------
$('back').addEventListener('click', () => { location.hash = '#events'; });
async function navigate() {
  if (location.hash === '#mine') return show('mine-view');
  const deep = location.hash.match(/^#event-(\d+)$/);   // shareable link straight to an event's seat map
  if (deep) {
    const event = (await api('/api/events')).find((e) => e.id === Number(deep[1]));
    if (event) return openEvent(event);
  }
  loadEvents();
}
window.addEventListener('hashchange', navigate);

api('/api/config').then((c) => {
  state.config = c;
  if (c.banner) { $('banner').textContent = c.banner; $('banner').hidden = false; }
  $('footer').textContent = `TicketRush v${c.version} · build ${c.commit.slice(0, 7)}${c.build ? ` #${c.build}` : ''} · ${c.builtBy}`;
}).catch(() => {});
navigate();
