// Input validation for seat holds (no database needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHoldRequest, HttpError } from '../booking.js';

const ok = { eventId: 1, email: 'Asha@Example.com ', seats: ['A1', 'A2'] };

test('a valid request is cleaned: email lower-cased and trimmed', () => {
  assert.deepEqual(parseHoldRequest(ok, 4), { eventId: 1, email: 'asha@example.com', seats: ['A1', 'A2'] });
});

test('duplicate seats in one request count once', () => {
  assert.deepEqual(parseHoldRequest({ ...ok, seats: ['A1', 'A1'] }, 4).seats, ['A1']);
});

for (const [why, body] of [
  ['no event', { ...ok, eventId: 0 }],
  ['bad email', { ...ok, email: 'not-an-email' }],
  ['no seats', { ...ok, seats: [] }],
  ['too many seats', { ...ok, seats: ['A1', 'A2', 'A3', 'A4', 'A5'] }],
  ['malformed seat id', { ...ok, seats: ["A1'; DROP TABLE seats;--"] }],
  ['empty body', undefined],
]) {
  test(`rejected with 400: ${why}`, () => {
    assert.throws(() => parseHoldRequest(body, 4), (err) => err instanceof HttpError && err.status === 400);
  });
}
