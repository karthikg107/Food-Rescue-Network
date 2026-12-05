'use strict';

/**
 * End-to-end API tests against a real throwaway Postgres (embedded-postgres),
 * using the shared schema (db/migrations V001-V004) and the shared demo seed
 * (db/seeds/demo_seed.sql). They cover the PRD section 14 acceptance checks that
 * belong to the API; test names carry the matching docs/demo-checklist.md IDs.
 *
 * Demo seed, for reading the assertions below:
 *   users      1 admin, 2 North Hall Kitchen (PROVIDER, loc 1), 3 Riverside Cafe Staff
 *              (PROVIDER, loc 2), 4 Alex, 5 Sam, 6 Campus Pantry (RECIPIENTs)
 *   listings   1 Veggie wraps 20/17 ACTIVE (prov 2)      2 Lentil soup 12/8 ACTIVE (prov 3)
 *              3 Fruit cups 6/0 FULLY_RESERVED, no cancellation (prov 2)
 *              4 Pasta trays COMPLETED (prov 3)           5 Bagels 15/11 EXPIRED (prov 2)
 *              6 Salad bowls CANCELLED (prov 2)           7 Blueberry muffins 9/9 ACTIVE but
 *                                                           past its deadline (prov 3)
 *   reservations 1 L1 Alex 3 RESERVED, 2 L1 Sam 2 CANCELLED, 3 L2 Pantry 4 RESERVED,
 *              4 L3 Alex 2, 5 L3 Pantry 4 (RESERVED), 6-8 L4 COLLECTED/COLLECTED/NO_SHOW,
 *              9 L5 Sam 4 COLLECTED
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

// Public demo tokens from db/seeds/demo_seed.sql (only their hashes are stored).
const TOKENS = {
  admin: 'demo-admin',
  north: 'demo-north-kitchen',
  riverside: 'demo-riverside-staff',
  alex: 'demo-alex',
  sam: 'demo-sam',
  pantry: 'demo-pantry',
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

test('migrations use the shared V### files and the dbtool.py history table', async () => {
  const { rows } = await pool.query('SELECT version, filename, checksum FROM schema_migrations ORDER BY version');
  assert.deepEqual(rows.map((r) => r.version), ['001', '002', '003', '004']);
  assert.ok(rows.every((r) => /^[0-9a-f]{64}$/.test(r.checksum)));
  await migrate(pool, { log: () => {} }); // re-running is a no-op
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
  assert.deepEqual(me.body.data, { id: 4, display_name: 'Alex (demo student)', role: 'RECIPIENT' });
});

test('GET /locations lists active locations', async () => {
  await pool.query('UPDATE locations SET is_active = false WHERE id = 3');
  const res = await api('GET', '/locations');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.map((l) => l.name), ['North Hall Dining', 'Riverside Cafe']);
});

// ---------- browse ----------

test('browse shows only active, unexpired listings with portions left', async () => {
  const res = await api('GET', '/listings');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.map((l) => l.id).sort(), [1, 2]);
  const wraps = res.body.data.find((l) => l.id === 1);
  assert.equal(wraps.title, 'Veggie wraps');
  assert.equal(wraps.quantity_available, 17);
  assert.equal(wraps.allow_cancellation, true);
  assert.equal(wraps.location.name, 'North Hall Dining');
  assert.equal(wraps.provider.name, 'North Hall Kitchen');
});

test('browse filters by location and by pickup window, and validates query params', async () => {
  const res = await api('GET', '/listings?location_id=2');
  assert.deepEqual(res.body.data.map((l) => l.id), [2]);
  // Window open in 30 minutes: wraps yes, soup (starts in 1 hour) no.
  const t = new Date(Date.now() + 30 * 60_000).toISOString();
  const open = await api('GET', `/listings?pickup_after=${encodeURIComponent(t)}&pickup_before=${encodeURIComponent(t)}`);
  assert.deepEqual(open.body.data.map((l) => l.id), [1]);
  const bad = await api('GET', '/listings?location_id=abc');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.details[0].field, 'location_id');
});

test('a listing past its deadline shows as EXPIRED even before the Lambda runs', async () => {
  const detail = await api('GET', '/listings/7');
  assert.equal(detail.body.data.status, 'EXPIRED');
  const browse = await api('GET', '/listings');
  assert.ok(!browse.body.data.some((l) => l.id === 7));
});

// ---------- create / edit ----------

test('A1: provider publishes a listing and it appears in browse', async () => {
  const created = await createListing();
  assert.equal(created.status, 'ACTIVE');
  assert.equal(created.quantity_available, 5);
  assert.equal(created.allow_cancellation, true);
  assert.equal(created.provider.name, 'North Hall Kitchen');
  const browse = await api('GET', '/listings');
  assert.ok(browse.body.data.some((l) => l.id === created.id));
  const strict = await createListing(TOKENS.north, { allow_cancellation: false });
  assert.equal(strict.allow_cancellation, false);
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
  const ok = await createListing(TOKENS.admin, { provider_id: 3, location_id: 2 });
  assert.equal(ok.provider.id, 3);
  const notProvider = await api('POST', '/listings', { token: TOKENS.north, body: { title: 'x', quantity_offered: 1, location_id: 1, pickup_end: inHours(1), provider_id: 3 } });
  assert.equal(notProvider.status, 403);
});

test('only the owner (or admin) can edit a listing', async () => {
  const other = await api('PATCH', '/listings/1', { token: TOKENS.riverside, body: { title: 'Hijack' } });
  assert.equal(other.status, 403);
  const own = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { title: 'Veggie wraps (updated)', allow_cancellation: false } });
  assert.equal(own.status, 200);
  assert.equal(own.body.data.title, 'Veggie wraps (updated)');
  assert.equal(own.body.data.allow_cancellation, false);
  const admin = await api('PATCH', '/listings/1', { token: TOKENS.admin, body: { description: 'by admin' } });
  assert.equal(admin.status, 200);
});

test('quantity cannot be edited below the amount already reserved', async () => {
  // Listing 1: 20 offered, 17 available, so 3 reserved.
  const tooLow = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { quantity_offered: 2 } });
  assert.equal(tooLow.status, 409);
  assert.equal(tooLow.body.error.code, 'QUANTITY_BELOW_RESERVED');
  const exact = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { quantity_offered: 3 } });
  assert.equal(exact.status, 200);
  assert.equal(exact.body.data.quantity_available, 0);
  assert.equal(exact.body.data.status, 'FULLY_RESERVED');
  const raise = await api('PATCH', '/listings/1', { token: TOKENS.north, body: { quantity_offered: 10 } });
  assert.equal(raise.body.data.quantity_available, 7);
  assert.equal(raise.body.data.status, 'ACTIVE');
});

test('cancelling a listing cancels its open reservations; closed listings are locked', async () => {
  const res = await api('PATCH', '/listings/3', { token: TOKENS.north, body: { status: 'CANCELLED' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'CANCELLED');
  const { rows } = await pool.query('SELECT DISTINCT status FROM reservations WHERE listing_id = 3');
  assert.deepEqual(rows.map((r) => r.status), ['CANCELLED']);
  const again = await api('PATCH', '/listings/3', { token: TOKENS.north, body: { title: 'x' } });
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

test('A2: recipient reserves portions; availability updates immediately', async () => {
  const res = await api('POST', '/listings/1/reservations', { token: TOKENS.sam, body: { quantity: 2 } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.reservation.status, 'RESERVED');
  assert.equal(res.body.data.reservation.recipient_id, 5);
  assert.equal(res.body.data.listing.quantity_available, 15);
  const detail = await api('GET', '/listings/1');
  assert.equal(detail.body.data.quantity_available, 15);
  assert.equal(detail.body.data.quantity_reserved, 5);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].quantity, 2);
});

test('A3: over-reservation is rejected and availability is unchanged', async () => {
  const res = await api('POST', '/listings/1/reservations', { token: TOKENS.sam, body: { quantity: 99 } });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'INSUFFICIENT_QUANTITY');
  assert.match(res.body.error.message, /Only 17/);
  const detail = await api('GET', '/listings/1');
  assert.equal(detail.body.data.quantity_available, 17);
});

test('reserving the last portions marks the listing FULLY_RESERVED', async () => {
  const listing = await createListing();
  const res = await api('POST', `/listings/${listing.id}/reservations`, { token: TOKENS.alex, body: { quantity: 5 } });
  assert.equal(res.body.data.listing.status, 'FULLY_RESERVED');
  const more = await api('POST', `/listings/${listing.id}/reservations`, { token: TOKENS.sam, body: { quantity: 1 } });
  assert.equal(more.status, 409);
  assert.equal(more.body.error.code, 'INSUFFICIENT_QUANTITY');
});

test('A3b: concurrent reservations never oversell (listing 2, 8 left, 10 requests)', async () => {
  const recipients = [TOKENS.alex, TOKENS.sam, TOKENS.pantry];
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    api('POST', '/listings/2/reservations', { token: recipients[i % 3], body: { quantity: 1 } })));
  assert.equal(results.filter((r) => r.status === 201).length, 8);
  assert.equal(results.filter((r) => r.status === 409).length, 2);
  const { rows: [row] } = await pool.query('SELECT quantity_available, status FROM listings WHERE id = 2');
  assert.equal(row.quantity_available, 0);
  assert.equal(row.status, 'FULLY_RESERVED');
});

test('concurrent reservations never oversell (25 requests for 7 portions)', async () => {
  const listing = await createListing(TOKENS.north, { quantity_offered: 7 });
  const attempts = Array.from({ length: 25 }, (_, i) =>
    api('POST', `/listings/${listing.id}/reservations`, { token: i % 2 ? TOKENS.alex : TOKENS.sam, body: { quantity: 1 } }));
  const results = await Promise.all(attempts);
  assert.equal(results.filter((r) => r.status === 201).length, 7);
  assert.equal(results.filter((r) => r.status === 409).length, 18);
  const { rows: [row] } = await pool.query(
    'SELECT l.quantity_available, l.status, (SELECT sum(quantity) FROM reservations WHERE listing_id = l.id) AS total FROM listings l WHERE id = $1',
    [listing.id]);
  assert.equal(row.quantity_available, 0);
  assert.equal(row.status, 'FULLY_RESERVED');
  assert.equal(Number(row.total), 7);
});

test('cannot reserve expired or cancelled listings, or as a provider', async () => {
  const expired = await api('POST', '/listings/5/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  assert.equal(expired.status, 409);
  assert.equal(expired.body.error.code, 'LISTING_NOT_AVAILABLE');
  const cancelled = await api('POST', '/listings/6/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  assert.equal(cancelled.status, 409);
  assert.equal(cancelled.body.error.code, 'LISTING_NOT_AVAILABLE');

  // Listing 7: deadline passed but the Lambda has not run yet.
  const lagging = await api('POST', '/listings/7/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  assert.equal(lagging.status, 409);
  assert.equal(lagging.body.error.code, 'LISTING_NOT_AVAILABLE');

  const provider = await api('POST', '/listings/1/reservations', { token: TOKENS.north, body: { quantity: 1 } });
  assert.equal(provider.status, 403);
  const missing = await api('POST', '/listings/999/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  assert.equal(missing.status, 404);
  const zero = await api('POST', '/listings/1/reservations', { token: TOKENS.alex, body: { quantity: 0 } });
  assert.equal(zero.status, 400);
});

test('A4: cancelling a reservation restores availability', async () => {
  const made = await api('POST', '/listings/1/reservations', { token: TOKENS.sam, body: { quantity: 2 } });
  const id = made.body.data.reservation.id;
  const res = await api('DELETE', `/reservations/${id}`, { token: TOKENS.sam });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.reservation.status, 'CANCELLED');
  assert.equal(res.body.data.quantity_restored, 2);
  const detail = await api('GET', '/listings/1');
  assert.equal(detail.body.data.quantity_available, 17);

  const twice = await api('DELETE', `/reservations/${id}`, { token: TOKENS.sam });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'RESERVATION_NOT_CANCELLABLE');
});

test('cancelling on a FULLY_RESERVED listing makes it ACTIVE again', async () => {
  const listing = await createListing(TOKENS.north, { quantity_offered: 2 });
  const made = await api('POST', `/listings/${listing.id}/reservations`, { token: TOKENS.pantry, body: { quantity: 2 } });
  assert.equal(made.body.data.listing.status, 'FULLY_RESERVED');
  await api('DELETE', `/reservations/${made.body.data.reservation.id}`, { token: TOKENS.pantry });
  const detail = await api('GET', `/listings/${listing.id}`);
  assert.equal(detail.body.data.status, 'ACTIVE');
  assert.equal(detail.body.data.quantity_available, 2);
});

test('A4b: cancelling is refused when the listing does not allow it', async () => {
  // Reservation 4 is Alex's, on listing 3 (allow_cancellation = false).
  const res = await api('DELETE', '/reservations/4', { token: TOKENS.alex });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'CANCELLATION_NOT_ALLOWED');
  const { rows: [r] } = await pool.query('SELECT status FROM reservations WHERE id = 4');
  assert.equal(r.status, 'RESERVED');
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
  assert.deepEqual(res.body.data.map((r) => r.id).sort(), [1, 4, 7]);
  const r1 = res.body.data.find((r) => r.id === 1);
  assert.equal(r1.can_cancel, true);
  assert.equal(r1.listing_id, 1);
  assert.equal(r1.recipient_id, 4);
  assert.equal(r1.listing.title, 'Veggie wraps');
  assert.equal(r1.status, 'RESERVED');
  assert.equal(res.body.data.find((r) => r.id === 4).can_cancel, false, 'listing 3 disallows cancelling');
  assert.equal(res.body.data.find((r) => r.id === 7).can_cancel, false, 'already collected');
});

// ---------- provider dashboard & handoff ----------

test('provider sees own listings with reservations and records handoffs', async () => {
  const res = await api('GET', '/provider/listings', { token: TOKENS.riverside });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.map((l) => l.id).sort(), [2, 4, 7]);
  assert.ok(res.body.data.every((l) => l.provider.id === 3));
  const soup = res.body.data.find((l) => l.id === 2);
  assert.equal(soup.reservations.length, 1);
  assert.equal(soup.reservations[0].recipient_name, 'Campus Pantry (demo)');

  const collected = await api('PATCH', '/reservations/3', { token: TOKENS.riverside, body: { status: 'COLLECTED' } });
  assert.equal(collected.status, 200);
  assert.equal(collected.body.data.status, 'COLLECTED');
  const again = await api('PATCH', '/reservations/3', { token: TOKENS.riverside, body: { status: 'NO_SHOW' } });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'RESERVATION_NOT_OPEN');
  const wrongProvider = await api('PATCH', '/reservations/1', { token: TOKENS.riverside, body: { status: 'COLLECTED' } });
  assert.equal(wrongProvider.status, 403);
  const peek = await api('GET', '/provider/listings?provider_id=2', { token: TOKENS.riverside });
  assert.equal(peek.status, 403);
});

test('admin can view any provider\'s listings', async () => {
  const all = await api('GET', '/provider/listings', { token: TOKENS.admin });
  assert.equal(all.body.data.length, 7);
  const one = await api('GET', '/provider/listings?provider_id=2&status=EXPIRED', { token: TOKENS.admin });
  assert.deepEqual(one.body.data.map((l) => l.id), [5]);
});

// ---------- impact ----------

test('A7b: impact totals are admin-only', async () => {
  assert.equal((await api('GET', '/admin/impact', { token: TOKENS.alex })).status, 403);
  assert.equal((await api('GET', '/admin/impact')).status, 401);
});

test('A7: impact totals match the demo checklist, before and after the expiry run', async () => {
  const before = (await api('GET', '/admin/impact', { token: TOKENS.admin })).body.data;
  assert.match(before.label, /Demo/);
  assert.equal(before.portions_listed, 72);
  assert.equal(before.portions_reserved, 27);
  assert.equal(before.portions_collected, 12);
  assert.equal(before.portions_no_show, 2);
  assert.equal(before.portions_expired, 11);
  assert.equal(before.portions_available_now, 25);
  assert.equal(before.listings, 7);
  assert.deepEqual(before.listings_by_status, { ACTIVE: 3, FULLY_RESERVED: 1, EXPIRED: 1, CANCELLED: 1, COMPLETED: 1 });

  // What the expiry Lambda does (lambda/expiry/handler.py): listing 7 expires.
  await pool.query(`UPDATE listings SET status = 'EXPIRED'
                     WHERE status IN ('ACTIVE', 'FULLY_RESERVED') AND pickup_end <= now()`);
  const after = (await api('GET', '/admin/impact', { token: TOKENS.admin })).body.data;
  assert.equal(after.portions_expired, 20);
  assert.equal(after.portions_listed, 72);
  assert.equal(after.portions_available_now, 25);
  assert.deepEqual(after.listings_by_status, { ACTIVE: 2, FULLY_RESERVED: 1, EXPIRED: 2, CANCELLED: 1, COMPLETED: 1 });
});

// ---------- logging hygiene ----------

test('request logs never contain tokens or request bodies', async () => {
  logs.length = 0;
  await api('POST', '/listings/1/reservations', { token: TOKENS.alex, body: { quantity: 1 } });
  await api('GET', '/me', { token: 'secret-wrong-token' });
  const text = JSON.stringify(logs);
  assert.ok(logs.some((l) => l.msg === 'request' && l.path === '/listings/1/reservations' && l.userId === 4));
  assert.ok(logs.some((l) => l.msg === 'request' && l.path === '/me' && l.status === 401));
  assert.ok(!text.includes(TOKENS.alex));
  assert.ok(!text.includes('secret-wrong-token'));
  assert.ok(!text.includes('quantity'));
});
