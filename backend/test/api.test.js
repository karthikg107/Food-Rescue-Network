'use strict';

/**
 * End-to-end API tests against a real throwaway Postgres (embedded-postgres).
 * They cover the PRD section 14 acceptance checks that belong to the API.
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EmbeddedPostgres = require('embedded-postgres').default;

const { buildConfig } = require('../src/config');
const { createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { migrate } = require('../scripts/migrate');

const TOKENS = {
  admin: 'demo-admin-token',
  north: 'demo-provider-north',
  south: 'demo-provider-south',
  alex: 'demo-recipient-alex',
  sam: 'demo-recipient-sam',
};

let pg; let pool; let server; let baseUrl; let dataDir;
const notifications = [];
const logs = [];

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frn-test-pg-'));
  const port = 15000 + Math.floor(Math.random() * 2000);
  pg = new EmbeddedPostgres({ databaseDir: dataDir, port, user: 'postgres', password: 'postgres', persistent: false, onLog: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('food_rescue_test');

  const config = buildConfig({ PGPORT: String(port), PGPASSWORD: 'postgres', PGDATABASE: 'food_rescue_test' });
  pool = createPool({ ...config.db, max: 30 });
  await migrate(pool, { log: () => {} });

  const logger = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((l) => [l, (msg, f) => logs.push({ l, msg, ...f })]));
  const notifier = { reservationCreated: async (evt) => { notifications.push(evt); } };
  const app = createApp({ pool, config, logger, notifier });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  await pool.end();
  await pg.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await migrate(pool, { seed: true, log: () => {} }); // reset to the seeded demo scenario
  notifications.length = 0;
});

async function api(method, url, { token, body, headers = {} } = {}) {
  const res = await fetch(baseUrl + url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString();

async function createListing(token = TOKENS.north, overrides = {}) {
  const res = await api('POST', '/listings', {
    token,
    body: { title: 'Test soup', description: 'Lentil soup', quantity_offered: 5, location_id: 1, pickup_end: inHours(2), ...overrides },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

// ---------- health & basics ----------

test('GET /health reports ok with the database up', async () => {
  const res = await api('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.db, 'ok');
  assert.ok(res.headers.get('x-request-id'));
});

test('unknown routes and bad JSON return the standard error shape', async () => {
  const nf = await api('GET', '/nope');
  assert.equal(nf.status, 404);
  assert.equal(nf.body.error.code, 'NOT_FOUND');
  const bad = await api('POST', '/listings', { token: TOKENS.north, body: '{not json' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_JSON');
});

test('an invalid token is rejected; GET /me returns the role', async () => {
  assert.equal((await api('GET', '/me', { token: 'nope' })).status, 401);
  assert.equal((await api('GET', '/me')).status, 401);
  const me = await api('GET', '/me', { token: TOKENS.alex });
  assert.deepEqual(me.body.data, { id: 4, display_name: 'Alex', role: 'RECIPIENT' });
});

// ---------- browse ----------

test('browse shows only active, unexpired listings with portions left', async () => {
  const res = await api('GET', '/listings');
  assert.equal(res.status, 200);
  const titles = res.body.data.map((l) => l.title);
  assert.ok(titles.includes('Vegetable pasta trays'));
  assert.ok(!titles.includes('Rice and curry bowls'), 'fully reserved is hidden');
  assert.ok(!titles.includes('Sandwich platters'), 'expired is hidden');
  for (const l of res.body.data) {
    assert.equal(l.status, 'ACTIVE');
    assert.ok(l.quantity_available > 0);
  }
});

test('browse filters by location and validates query params', async () => {
  const res = await api('GET', '/listings?location_id=2');
  assert.deepEqual(res.body.data.map((l) => l.location.id), res.body.data.map(() => 2));
  const bad = await api('GET', '/listings?location_id=abc');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.details[0].field, 'location_id');
});

test('a listing past its deadline shows as EXPIRED even before the Lambda runs', async () => {
  await pool.query("UPDATE listings SET pickup_start = now() - interval '2 hours', pickup_end = now() - interval '1 minute' WHERE id = 2");
  const detail = await api('GET', '/listings/2');
  assert.equal(detail.body.data.status, 'EXPIRED');
  const browse = await api('GET', '/listings');
  assert.ok(!browse.body.data.some((l) => l.id === 2));
});

// ---------- create / edit ----------

test('provider publishes a listing and it appears in browse (PRD 14)', async () => {
  const created = await createListing();
  assert.equal(created.status, 'ACTIVE');
  assert.equal(created.quantity_available, 5);
  assert.equal(created.provider.name, 'North Hall Cafeteria');
  const browse = await api('GET', '/listings');
  assert.ok(browse.body.data.some((l) => l.id === created.id));
});

test('listing creation enforces roles and validates input', async () => {
  const asRecipient = await api('POST', '/listings', { token: TOKENS.alex, body: {} });
  assert.equal(asRecipient.status, 403);
  const anon = await api('POST', '/listings', { body: {} });
  assert.equal(anon.status, 401);

  const invalid = await api('POST', '/listings', {
    token: TOKENS.north,
    body: { title: '', quantity_offered: 0, location_id: 1, pickup_end: 'tomorrow', extra: 1 },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');

  const past = await api('POST', '/listings', {
    token: TOKENS.north,
    body: { title: 'x', quantity_offered: 1, location_id: 1, pickup_end: inHours(-1) },
  });
  assert.equal(past.status, 400);
  assert.equal(past.body.error.details[0].field, 'pickup_end');

  const badLocation = await api('POST', '/listings', {
    token: TOKENS.north,
    body: { title: 'x', quantity_offered: 1, location_id: 999, pickup_end: inHours(1) },
  });
  assert.equal(badLocation.status, 400);

  const traversal = await api('POST', '/listings', {
    token: TOKENS.north,
    body: { title: 'x', quantity_offered: 1, location_id: 1, pickup_end: inHours(1), image_key: 'a/../b.jpg' },
  });
  assert.equal(traversal.status, 400);
});

test('admin must name the provider when creating a listing', async () => {
  const missing = await api('POST', '/listings', { token: TOKENS.admin, body: { title: 'x', quantity_offered: 1, location_id: 1, pickup_end: inHours(1) } });
  assert.equal(missing.status, 400);
  const ok = await createListing(TOKENS.admin, { provider_id: 3 });
  assert.equal(ok.provider.id, 3);
  const notProvider = await api('POST', '/listings', { token: TOKENS.north, body: { title: 'x', quantity_offered: 1, location_id: 1, pickup_end: inHours(1), provider_id: 3 } });
  assert.equal(notProvider.status, 403);
});

test('only the owner (or admin) can edit a listing', async () => {
  const other = await api('PATCH', '/listings/1', { token: TOKENS.south, body: { title: 'Hijack' } });
  assert.equal(other.status, 403);
  const own = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { title: 'Pasta trays (updated)' } });
  assert.equal(own.status, 200);
  assert.equal(own.body.data.title, 'Pasta trays (updated)');
  const admin = await api('PATCH', '/listings/1', { token: TOKENS.admin, body: { description: 'by admin' } });
  assert.equal(admin.status, 200);
});

test('quantity cannot be edited below the amount already reserved', async () => {
  // Listing 1: 20 offered, 18 available, so 2 reserved.
  const tooLow = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { quantity_offered: 1 } });
  assert.equal(tooLow.status, 409);
  assert.equal(tooLow.body.error.code, 'QUANTITY_BELOW_RESERVED');
  const exact = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { quantity_offered: 2 } });
  assert.equal(exact.status, 200);
  assert.equal(exact.body.data.quantity_available, 0);
  assert.equal(exact.body.data.status, 'FULLY_RESERVED');
  const raise = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { quantity_offered: 10 } });
  assert.equal(raise.body.data.quantity_available, 8);
  assert.equal(raise.body.data.status, 'ACTIVE');
});

test('cancelling a listing cancels its open reservations; closed listings are locked', async () => {
  const res = await api('PATCH', '/listings/3', { token: TOKENS.south, body: { status: 'CANCELLED' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'CANCELLED');
  const { rows } = await pool.query("SELECT DISTINCT status FROM reservations WHERE listing_id = 3");
  assert.deepEqual(rows.map((r) => r.status), ['CANCELLED']);
  const again = await api('PATCH', '/listings/3', { token: TOKENS.south, body: { title: 'x' } });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'LISTING_CLOSED');
  const mixed = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { status: 'COMPLETED', title: 'x' } });
  assert.equal(mixed.status, 400);
});

test('an expired listing can be marked COMPLETED but not edited', async () => {
  const edit = await api('PATCH', '/listings/5', { token: TOKENS.north, body: { title: 'x' } });
  assert.equal(edit.status, 409);
  assert.equal(edit.body.error.code, 'LISTING_EXPIRED');
  const done = await api('PATCH', '/listings/5', { token: TOKENS.north, body: { status: 'COMPLETED' } });
  assert.equal(done.status, 200);
  assert.equal(done.body.data.status, 'COMPLETED');
});

// ---------- reservations ----------

test('recipient reserves portions; availability updates immediately (PRD 14)', async () => {
  const listing = await createListing();
  const res = await api('POST', `/listings/${listing.id}/reservations`, { token: TOKENS.alex, body: { quantity: 2 } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.reservation.status, 'RESERVED');
  assert.equal(res.body.data.listing.quantity_available, 3);
  const detail = await api('GET', `/listings/${listing.id}`);
  assert.equal(detail.body.data.quantity_available, 3);
  assert.equal(detail.body.data.quantity_reserved, 2);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].quantity, 2);
});

test('over-reservation is rejected (PRD 14)', async () => {
  const listing = await createListing();
  const res = await api('POST', `/listings/${listing.id}/reservations`, { token: TOKENS.alex, body: { quantity: 6 } });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'INSUFFICIENT_QUANTITY');
  assert.match(res.body.error.message, /Only 5/);
  const detail = await api('GET', `/listings/${listing.id}`);
  assert.equal(detail.body.data.quantity_available, 5);
});

test('reserving the last portions marks the listing FULLY_RESERVED', async () => {
  const listing = await createListing();
  const res = await api('POST', `/listings/${listing.id}/reservations`, { token: TOKENS.alex, body: { quantity: 5 } });
  assert.equal(res.body.data.listing.status, 'FULLY_RESERVED');
  const more = await api('POST', `/listings/${listing.id}/reservations`, { token: TOKENS.sam, body: { quantity: 1 } });
  assert.equal(more.status, 409);
  assert.equal(more.body.error.code, 'INSUFFICIENT_QUANTITY');
});

test('concurrent reservations never oversell', async () => {
  const listing = await createListing(TOKENS.north, { quantity_offered: 7 });
  const attempts = Array.from({ length: 25 }, (_, i) =>
    api('POST', `/listings/${listing.id}/reservations`, { token: i % 2 ? TOKENS.alex : TOKENS.sam, body: { quantity: 1 } }));
  const results = await Promise.all(attempts);
  const ok = results.filter((r) => r.status === 201).length;
  const rejected = results.filter((r) => r.status === 409).length;
  assert.equal(ok, 7);
  assert.equal(rejected, 18);
  const { rows: [row] } = await pool.query(
    'SELECT l.quantity_available, l.status, (SELECT sum(quantity) FROM reservations WHERE listing_id = l.id) AS total FROM listings l WHERE id = $1',
    [listing.id]);
  assert.equal(row.quantity_available, 0);
  assert.equal(row.status, 'FULLY_RESERVED');
  assert.equal(row.total, 7);
});

test('cannot reserve expired or cancelled listings, or as a provider', async () => {
  const expired = await api('POST', '/listings/5/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  assert.equal(expired.status, 409);
  assert.equal(expired.body.error.code, 'LISTING_NOT_AVAILABLE');

  await pool.query("UPDATE listings SET pickup_start = now() - interval '2 hours', pickup_end = now() - interval '1 second' WHERE id = 2");
  const lagging = await api('POST', '/listings/2/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  assert.equal(lagging.status, 409, 'deadline passed but Lambda has not run yet');

  const provider = await api('POST', '/listings/1/reservations', { token: TOKENS.north, body: { quantity: 1 } });
  assert.equal(provider.status, 403);
  const missing = await api('POST', '/listings/999/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  assert.equal(missing.status, 404);
  const zero = await api('POST', '/listings/1/reservations', { token: TOKENS.alex, body: { quantity: 0 } });
  assert.equal(zero.status, 400);
});

test('cancelling a reservation restores availability (PRD 14)', async () => {
  // Listing 3 is FULLY_RESERVED (15 portions); Sam holds reservation 3 for 10.
  const res = await api('DELETE', '/reservations/3', { token: TOKENS.sam });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.reservation.status, 'CANCELLED');
  assert.equal(res.body.data.quantity_restored, 10);
  const detail = await api('GET', '/listings/3');
  assert.equal(detail.body.data.quantity_available, 10);
  assert.equal(detail.body.data.status, 'ACTIVE');

  const twice = await api('DELETE', '/reservations/3', { token: TOKENS.sam });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'RESERVATION_NOT_CANCELLABLE');
});

test('recipients can only cancel their own reservations, and only before the deadline', async () => {
  const notMine = await api('DELETE', '/reservations/1', { token: TOKENS.sam });
  assert.equal(notMine.status, 403);
  await pool.query("UPDATE listings SET pickup_start = now() - interval '2 hours', pickup_end = now() - interval '1 second' WHERE id = 1");
  const late = await api('DELETE', '/reservations/1', { token: TOKENS.alex });
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'PICKUP_DEADLINE_PASSED');
});

test('GET /me/reservations lists the recipient\'s reservations with can_cancel', async () => {
  const res = await api('GET', '/me/reservations', { token: TOKENS.alex });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 3);
  const r1 = res.body.data.find((r) => r.id === 1);
  assert.equal(r1.can_cancel, true);
  assert.equal(r1.listing.id, 1);
  assert.equal(r1.listing.title, 'Vegetable pasta trays');
  assert.equal(r1.status, 'RESERVED');
  const collected = res.body.data.find((r) => r.id === 4);
  assert.equal(collected.can_cancel, false);
});

// ---------- provider dashboard & handoff ----------

test('provider sees own listings with reservations and records handoffs', async () => {
  const res = await api('GET', '/provider/listings', { token: TOKENS.south });
  assert.equal(res.status, 200);
  assert.ok(res.body.data.every((l) => l.provider.id === 3));
  const curry = res.body.data.find((l) => l.id === 3);
  assert.equal(curry.reservations.length, 2);
  assert.equal(curry.reservations[0].recipient_name, 'Alex');

  const collected = await api('PATCH', '/reservations/2', { token: TOKENS.south, body: { status: 'COLLECTED' } });
  assert.equal(collected.status, 200);
  assert.equal(collected.body.data.status, 'COLLECTED');
  const again = await api('PATCH', '/reservations/2', { token: TOKENS.south, body: { status: 'NO_SHOW' } });
  assert.equal(again.status, 409);
  const wrongProvider = await api('PATCH', '/reservations/3', { token: TOKENS.north, body: { status: 'COLLECTED' } });
  assert.equal(wrongProvider.status, 403);
  const peek = await api('GET', '/provider/listings?provider_id=3', { token: TOKENS.north });
  assert.equal(peek.status, 403);
});

test('admin can view any provider\'s listings', async () => {
  const all = await api('GET', '/provider/listings', { token: TOKENS.admin });
  assert.equal(all.body.data.length, 5);
  const one = await api('GET', '/provider/listings?provider_id=2&status=EXPIRED', { token: TOKENS.admin });
  assert.deepEqual(one.body.data.map((l) => l.id), [5]);
});

// ---------- impact ----------

test('impact totals match the seeded demo records and are admin-only (PRD 14)', async () => {
  assert.equal((await api('GET', '/admin/impact', { token: TOKENS.alex })).status, 403);
  const res = await api('GET', '/admin/impact', { token: TOKENS.admin });
  assert.equal(res.status, 200);
  const d = res.body.data;
  assert.equal(d.listings, 5);
  assert.equal(d.portions_listed, 20 + 12 + 15 + 8 + 10);
  assert.equal(d.portions_reserved, 2 + 5 + 10 + 4 + 2);
  assert.equal(d.portions_collected, 4);
  assert.equal(d.portions_no_show, 2);
  assert.equal(d.portions_expired_unclaimed, 4);
  assert.deepEqual(d.listings_by_status, { ACTIVE: 3, FULLY_RESERVED: 1, EXPIRED: 1, CANCELLED: 0, COMPLETED: 0 });
  assert.match(d.label, /Demo/);
});

// ---------- logging hygiene ----------

test('request logs never contain tokens or request bodies', async () => {
  logs.length = 0;
  await api('POST', '/listings/1/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  await api('GET', '/me', { token: 'secret-wrong-token' });
  const text = JSON.stringify(logs);
  assert.ok(logs.some((l) => l.msg === 'request' && l.path === '/listings/1/reservations' && l.userId === 4));
  assert.ok(logs.some((l) => l.msg === 'request' && l.path === '/me' && l.status === 401));
  assert.ok(!text.includes('demo-recipient-alex'));
  assert.ok(!text.includes('secret-wrong-token'));
  assert.ok(!text.includes('quantity'));
});
