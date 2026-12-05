'use strict';

/**
 * End-to-end API tests against a real throwaway Postgres (embedded-postgres)
 * running Krishna's migrations (db/migrations) and demo seed
 * (db/seeds/demo_seed.sql). The acceptance cases follow docs/demo-checklist.md
 * section 1, and the JSON shapes follow docs/integration-notes.md section 3 and
 * docs/api-contract.md.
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
const { migrate, seed } = require('../scripts/dev-db');

// Demo accounts from db/seeds/demo_seed.sql
const ADMIN = 1; const NORTH = 2; const RIVERSIDE = 3; const ALEX = 4; const SAM = 5; const PANTRY = 6;
const IMAGE_BASE = 'https://frn-photos.s3.us-east-1.amazonaws.com/';

let pg; let pool; let server; let baseUrl; let dataDir;
let tearingDown = false;
const poolErrors = [];

/** Ask the OS for a free TCP port for the temporary Postgres. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = require('node:net').createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
const notifications = [];
const logs = [];

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frn-test-pg-'));
  const port = await freePort();
  pg = new EmbeddedPostgres({ databaseDir: dataDir, port, user: 'foodrescue', password: 'localdev', persistent: false, onLog: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('foodrescue_test');

  const config = buildConfig({
    DB_PORT: String(port), DB_PASSWORD: 'localdev', DB_NAME: 'foodrescue_test', IMAGE_BASE_URL: IMAGE_BASE,
  });
  pool = createPool({ ...config.db, max: 30 });
  // Stopping Postgres terminates idle pooled connections, and the pool emits
  // 'error' for each. Without a listener that crashes the test process (the API
  // server attaches one in server.js). Ignore them during teardown only; any
  // pool error while tests run is a real failure.
  pool.on('error', (err) => { if (!tearingDown) poolErrors.push(err); });
  await migrate(pool);

  const logger = Object.fromEntries(['debug', 'info', 'warn', 'error'].map((l) => [l, (msg, f) => logs.push({ l, msg, ...f })]));
  const notifier = { reservationCreated: async (evt) => { notifications.push(evt); } };
  const app = createApp({ pool, config, logger, notifier });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  tearingDown = true;
  assert.deepEqual(poolErrors.map((e) => e.message), [], 'unexpected database pool errors during the tests');
  await new Promise((r) => server.close(r));
  await pool.end();
  await pg.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await seed(pool); // back to the seeded demo scenario
  notifications.length = 0;
});

async function api(method, url, { as, body, headers = {} } = {}) {
  const res = await fetch(baseUrl + url, {
    method,
    headers: {
      ...(as !== undefined ? { 'X-Demo-User': String(as) } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString();
/** Simulates the expiry Lambda (same UPDATE as lambda/expiry/handler.py). */
const runExpiry = () => pool.query(
  "UPDATE listings SET status = 'EXPIRED' WHERE status IN ('ACTIVE','FULLY_RESERVED') AND pickup_end <= now()");

function listingInput(overrides = {}) {
  return {
    title: 'Veggie wraps', description: 'Lunch line extras', quantityOffered: 5, locationId: 1,
    pickupStart: inHours(-0.1), pickupEnd: inHours(2), imageUrl: null, allowCancellation: true, ...overrides,
  };
}

async function createListing(as = NORTH, overrides = {}) {
  const res = await api('POST', '/listings', { as, body: listingInput(overrides) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const LISTING_KEYS = ['allowCancellation', 'createdAt', 'description', 'id', 'imageUrl', 'locationId', 'locationName',
  'pickupEnd', 'pickupStart', 'providerId', 'providerName', 'quantityAvailable', 'quantityOffered', 'status', 'title', 'updatedAt'];
const RESERVATION_KEYS = ['createdAt', 'id', 'listingId', 'quantity', 'recipientId', 'status', 'updatedAt'];

// ---------- basics ----------

test('GET /health reports ok with the database up', async () => {
  const res = await api('GET', '/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.db, 'ok');
  assert.ok(res.headers.get('x-request-id'));
});

test('errors use the agreed shape and codes', async () => {
  const nf = await api('GET', '/nope');
  assert.equal(nf.status, 404);
  assert.equal(nf.body.error.code, 'NOT_FOUND');
  const bad = await api('POST', '/listings', { as: NORTH, body: '{not json' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
  const missing = await api('GET', '/listings/999');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.message, 'That listing no longer exists.');
});

test('X-Demo-User identifies the account; unknown or missing ones are UNAUTHENTICATED', async () => {
  assert.equal((await api('GET', '/me')).body.error.code, 'UNAUTHENTICATED');
  assert.equal((await api('GET', '/me', { as: 999 })).status, 401);
  assert.equal((await api('GET', '/me', { as: 'abc' })).status, 401);
  const me = await api('GET', '/me', { as: NORTH });
  assert.deepEqual(me.body, { id: 2, displayName: 'North Hall Kitchen', role: 'PROVIDER', locationId: 1 });
});

test('CORS preflight allows the frontend headers', async () => {
  const res = await fetch(`${baseUrl}/listings`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-demo-user' },
  });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.match(res.headers.get('access-control-allow-headers'), /X-Demo-User/);
});

test('GET /locations returns active locations', async () => {
  const res = await api('GET', '/locations');
  assert.deepEqual(res.body.map((l) => l.name).sort(), ['Engineering Commons Kiosk', 'North Hall Dining', 'Riverside Cafe']);
  assert.deepEqual(Object.keys(res.body[0]).sort(), ['description', 'id', 'name']);
});

// ---------- browse ----------

test('browse = v_active_listings, as a bare array of camelCase listings', async () => {
  const res = await api('GET', '/listings');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body));
  // Seed: 1 and 2 are ACTIVE with portions left; 7 is past its deadline (not yet expired by the Lambda).
  assert.deepEqual(res.body.map((l) => l.id).sort(), [1, 2]);
  const l1 = res.body.find((l) => l.id === 1);
  assert.deepEqual(Object.keys(l1).sort(), LISTING_KEYS);
  assert.equal(l1.providerName, 'North Hall Kitchen');
  assert.equal(l1.locationName, 'North Hall Dining');
  assert.equal(l1.quantityAvailable, 17);
  assert.match(l1.pickupEnd, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

test('browse filters by locationId and availableAt (pickup window open at that time)', async () => {
  assert.deepEqual((await api('GET', '/listings?locationId=2')).body.map((l) => l.id), [2]);
  // Listing 2's window opens in 1 hour, so it is not available right now.
  assert.deepEqual((await api('GET', `/listings?availableAt=${encodeURIComponent(inHours(0.1))}`)).body.map((l) => l.id), [1]);
  assert.deepEqual((await api('GET', `/listings?availableAt=${encodeURIComponent(inHours(4))}`)).body.map((l) => l.id), [2]);
  const bad = await api('GET', '/listings?locationId=abc');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.details[0].field, 'locationId');
});

test('a past-deadline listing reads as EXPIRED before the Lambda runs', async () => {
  const detail = await api('GET', '/listings/7');
  assert.equal(detail.body.status, 'EXPIRED');
});

// ---------- create / edit ----------

test('A1: provider publishes a listing and it appears in browse', async () => {
  const created = await createListing(NORTH);
  assert.equal(created.status, 'ACTIVE');
  assert.equal(created.providerId, NORTH);
  assert.equal(created.quantityAvailable, 5);
  assert.equal(created.allowCancellation, true);
  assert.ok((await api('GET', '/listings')).body.some((l) => l.id === created.id));
});

test('listing creation enforces roles and validates input with readable messages', async () => {
  assert.equal((await api('POST', '/listings', { as: ALEX, body: listingInput() })).status, 403);
  assert.equal((await api('POST', '/listings', { body: listingInput() })).status, 401);

  const cases = [
    [{ title: '' }, 'Title is required.'],
    [{ quantityOffered: 0 }, 'Quantity must be at least 1.'],
    [{ pickupEnd: 'tomorrow' }, /^Pickup deadline must be an ISO date-time/],
    [{ pickupEnd: inHours(-1), pickupStart: inHours(-2) }, 'The pickup deadline must be in the future.'],
    [{ pickupStart: inHours(3) }, 'Pickup must end after it starts.'],
    [{ locationId: 999 }, 'Unknown pickup location.'],
    [{ imageUrl: 'http://example.org/a.jpg' }, 'Photo link must be a full https:// URL.'],
    [{ imageUrl: 'https://example.org/a.jpg' }, "Photo links must point to the project's photo bucket."],
    [{ surprise: 1 }, 'Unknown field: surprise.'],
  ];
  for (const [override, message] of cases) {
    const res = await api('POST', '/listings', { as: NORTH, body: listingInput(override) });
    assert.equal(res.status, 400, JSON.stringify(override));
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    if (message instanceof RegExp) assert.match(res.body.error.message, message);
    else assert.equal(res.body.error.message, message, JSON.stringify(override));
  }
});

test('photo links into the bucket are stored as S3 keys and returned as URLs', async () => {
  const created = await createListing(NORTH, { imageUrl: `${IMAGE_BASE}listings/wraps%201.jpg` });
  const { rows: [row] } = await pool.query('SELECT image_key FROM listings WHERE id = $1', [created.id]);
  assert.equal(row.image_key, 'listings/wraps 1.jpg');
  assert.equal(created.imageUrl, `${IMAGE_BASE}listings/wraps%201.jpg`);
});

test('admins create listings as themselves, or for a provider', async () => {
  assert.equal((await createListing(ADMIN)).providerId, ADMIN);
  assert.equal((await createListing(ADMIN, { providerId: RIVERSIDE })).providerName, 'Riverside Cafe Staff');
  const notAdmin = await api('POST', '/listings', { as: NORTH, body: listingInput({ providerId: RIVERSIDE }) });
  assert.equal(notAdmin.status, 403);
});

test('only the owner (or an admin) can edit; the full ListingInput is accepted', async () => {
  assert.equal((await api('PATCH', '/listings/1', { as: RIVERSIDE, body: { title: 'x' } })).status, 403);
  // The edit form sends every field back, including the API-built imageUrl.
  const current = (await api('GET', '/listings/1')).body;
  const full = {
    title: 'Veggie wraps (updated)', description: current.description, quantityOffered: current.quantityOffered,
    locationId: current.locationId, pickupStart: current.pickupStart, pickupEnd: current.pickupEnd,
    imageUrl: current.imageUrl, allowCancellation: false,
  };
  const own = await api('PATCH', '/listings/1', { as: NORTH, body: full });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.equal(own.body.title, 'Veggie wraps (updated)');
  assert.equal(own.body.allowCancellation, false);
  assert.equal((await api('PATCH', '/listings/1', { as: ADMIN, body: { description: 'by admin' } })).status, 200);
});

test('quantity cannot drop below what is reserved; status follows availability', async () => {
  // Listing 1: 20 offered, 17 available, so 3 reserved.
  const tooLow = await api('PATCH', '/listings/1', { as: NORTH, body: { quantityOffered: 2 } });
  assert.equal(tooLow.status, 409);
  assert.equal(tooLow.body.error.code, 'QUANTITY_BELOW_RESERVED');
  const exact = await api('PATCH', '/listings/1', { as: NORTH, body: { quantityOffered: 3 } });
  assert.equal(exact.body.quantityAvailable, 0);
  assert.equal(exact.body.status, 'FULLY_RESERVED');
  const raise = await api('PATCH', '/listings/1', { as: NORTH, body: { quantityOffered: 10 } });
  assert.equal(raise.body.quantityAvailable, 7);
  assert.equal(raise.body.status, 'ACTIVE');
});

test('cancelling a listing cancels its open reservations; closed listings are final', async () => {
  const res = await api('PATCH', '/listings/3', { as: NORTH, body: { status: 'CANCELLED' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'CANCELLED');
  const { rows } = await pool.query('SELECT DISTINCT status FROM reservations WHERE listing_id = 3');
  assert.deepEqual(rows.map((r) => r.status), ['CANCELLED']);
  for (const id of [3, 4, 5, 7]) {
    const again = await api('PATCH', `/listings/${id}`, { as: ADMIN, body: { title: 'x' } });
    assert.equal(again.status, 409, `listing ${id}`);
    assert.equal(again.body.error.code, 'LISTING_NOT_ACTIVE');
  }
});

test('fields and a status change can be sent together', async () => {
  const res = await api('PATCH', '/listings/1', { as: NORTH, body: { description: 'All handed out', status: 'COMPLETED' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'COMPLETED');
  assert.equal(res.body.description, 'All handed out');
});

// ---------- reservations ----------

test('A2: reserving updates availability immediately (17 -> 15)', async () => {
  const res = await api('POST', '/listings/1/reservations', { as: SAM, body: { quantity: 2 } });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body).sort(), ['listing', 'reservation']);
  assert.deepEqual(Object.keys(res.body.reservation).sort(), [...RESERVATION_KEYS, 'recipientName'].sort());
  assert.equal(res.body.reservation.status, 'RESERVED');
  assert.equal(res.body.listing.quantityAvailable, 15);
  assert.equal((await api('GET', '/listings/1')).body.quantityAvailable, 15);
  assert.equal(notifications.length, 1);
});

test('A3: over-reservation is rejected and availability is unchanged', async () => {
  const res = await api('POST', '/listings/1/reservations', { as: SAM, body: { quantity: 99 } });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'INSUFFICIENT_QUANTITY');
  assert.equal(res.body.error.message, 'Only 17 portions left.');
  assert.deepEqual(res.body.error.details, { available: 17 });
  assert.equal((await api('GET', '/listings/1')).body.quantityAvailable, 17);
});

test('A3b: 10 parallel reservations for 8 portions -> exactly 8 succeed', async () => {
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    api('POST', '/listings/2/reservations', { as: (i % 3) + 4, body: { quantity: 1 } })));
  assert.equal(results.filter((r) => r.status === 201).length, 8);
  assert.equal(results.filter((r) => r.status === 409).length, 2);
  const l2 = (await api('GET', '/listings/2')).body;
  assert.equal(l2.quantityAvailable, 0);
  assert.equal(l2.status, 'FULLY_RESERVED');
});

test('heavier race: 30 parallel requests never oversell', async () => {
  const created = await createListing(NORTH, { quantityOffered: 7 });
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) =>
    api('POST', `/listings/${created.id}/reservations`, { as: (i % 3) + 4, body: { quantity: 1 } })));
  assert.equal(results.filter((r) => r.status === 201).length, 7);
  const { rows: [row] } = await pool.query(
    'SELECT quantity_available, (SELECT sum(quantity) FROM reservations WHERE listing_id = $1) AS total FROM listings WHERE id = $1',
    [created.id]);
  assert.equal(row.quantity_available, 0);
  assert.equal(row.total, 7);
});

test('reservations: not on closed or past-deadline listings, recipients only', async () => {
  for (const id of [4, 5, 6, 7]) {
    const res = await api('POST', `/listings/${id}/reservations`, { as: ALEX, body: { quantity: 1 } });
    assert.equal(res.status, 409, `listing ${id}`);
    assert.equal(res.body.error.code, 'LISTING_NOT_ACTIVE');
  }
  const full = await api('POST', '/listings/3/reservations', { as: ALEX, body: { quantity: 1 } });
  assert.equal(full.body.error.code, 'INSUFFICIENT_QUANTITY');
  assert.equal((await api('POST', '/listings/1/reservations', { as: NORTH, body: { quantity: 1 } })).status, 403);
  assert.equal((await api('POST', '/listings/1/reservations', { as: ADMIN, body: { quantity: 1 } })).status, 403);
  assert.equal((await api('POST', '/listings/999/reservations', { as: ALEX, body: { quantity: 1 } })).status, 404);
  const zero = await api('POST', '/listings/1/reservations', { as: ALEX, body: { quantity: 0 } });
  assert.equal(zero.body.error.message, 'Reserve at least 1 portion.');
});

test('A4: cancelling restores availability', async () => {
  const made = await api('POST', '/listings/1/reservations', { as: SAM, body: { quantity: 2 } });
  const res = await api('DELETE', `/reservations/${made.body.reservation.id}`, { as: SAM });
  assert.equal(res.status, 200);
  assert.equal(res.body.reservation.status, 'CANCELLED');
  assert.equal(res.body.listing.quantityAvailable, 17);
  const twice = await api('DELETE', `/reservations/${made.body.reservation.id}`, { as: SAM });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, 'CANCELLATION_NOT_ALLOWED');
});

test('A4b: cancel blocked where the listing disallows it (reservation 4)', async () => {
  const res = await api('DELETE', '/reservations/4', { as: ALEX });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'CANCELLATION_NOT_ALLOWED');
  assert.equal(res.body.error.message, 'This cafeteria does not allow cancellations for this listing.');
});

test('cancel: own reservations only, before the deadline; FULLY_RESERVED goes back to ACTIVE', async () => {
  assert.equal((await api('DELETE', '/reservations/1', { as: SAM })).status, 404);
  // Let listing 3 allow cancellation, then cancel Pantry's 4 portions.
  await pool.query('UPDATE listings SET allow_cancellation = TRUE WHERE id = 3');
  const res = await api('DELETE', '/reservations/5', { as: PANTRY });
  assert.equal(res.body.listing.status, 'ACTIVE');
  assert.equal(res.body.listing.quantityAvailable, 4);

  await pool.query("UPDATE listings SET pickup_start = now() - interval '2 hours', pickup_end = now() - interval '1 second' WHERE id = 1");
  const late = await api('DELETE', '/reservations/1', { as: ALEX });
  assert.equal(late.body.error.code, 'CANCELLATION_NOT_ALLOWED');
  assert.equal(late.body.error.message, 'The pickup deadline has passed.');
});

test('GET /me/reservations: newest first, each with its listing', async () => {
  const res = await api('GET', '/me/reservations', { as: ALEX });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((r) => r.id), [1, 4, 7]);
  assert.deepEqual(Object.keys(res.body[0]).sort(), [...RESERVATION_KEYS, 'listing', 'recipientName'].sort());
  assert.equal(res.body[0].listing.title, 'Veggie wraps');
  assert.equal(res.body[0].recipientName, 'Alex (demo student)');
});

// ---------- provider dashboard & handoff ----------

test('provider dashboard: own listings with reservations and recipient names', async () => {
  const res = await api('GET', '/provider/listings', { as: RIVERSIDE });
  assert.deepEqual(res.body.map((l) => l.id).sort(), [2, 4, 7]);
  const pasta = res.body.find((l) => l.id === 4);
  assert.deepEqual(pasta.reservations.map((r) => r.recipientName),
    ['Sam (demo student)', 'Alex (demo student)', 'Campus Pantry (demo)']);
  assert.equal((await api('GET', '/provider/listings', { as: ALEX })).status, 403);
  assert.equal((await api('GET', '/provider/listings?providerId=2', { as: RIVERSIDE })).status, 403);
  assert.equal((await api('GET', '/provider/listings', { as: ADMIN })).body.length, 7);
  assert.equal((await api('GET', '/provider/listings?providerId=2', { as: ADMIN })).body.length, 4);
});

test('handoff: COLLECTED / NO_SHOW by the listing\'s provider, once', async () => {
  const ok = await api('PATCH', '/reservations/3', { as: RIVERSIDE, body: { status: 'COLLECTED' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'COLLECTED');
  const again = await api('PATCH', '/reservations/3', { as: RIVERSIDE, body: { status: 'NO_SHOW' } });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'RESERVATION_NOT_OPEN');
  assert.equal((await api('PATCH', '/reservations/1', { as: RIVERSIDE, body: { status: 'COLLECTED' } })).status, 403);
  assert.equal((await api('PATCH', '/reservations/1', { as: ALEX, body: { status: 'COLLECTED' } })).status, 403);
  assert.equal((await api('PATCH', '/reservations/1', { as: NORTH, body: { status: 'GONE' } })).status, 400);
});

// ---------- impact ----------

test('impact totals match the seed, before and after the expiry run (A7)', async () => {
  const before = (await api('GET', '/admin/impact', { as: ADMIN })).body;
  assert.deepEqual(
    [before.portionsListed, before.portionsReserved, before.portionsCollected, before.portionsNoShow, before.portionsExpired, before.portionsAvailableNow],
    [72, 27, 12, 2, 11, 25]);
  assert.deepEqual(before.listingsByStatus, { ACTIVE: 3, FULLY_RESERVED: 1, EXPIRED: 1, CANCELLED: 1, COMPLETED: 1 });
  await runExpiry();
  const after = (await api('GET', '/admin/impact', { as: ADMIN })).body;
  assert.equal(after.portionsExpired, 20);
  assert.equal(after.portionsAvailableNow, 25);
  assert.match(after.label, /Demo/);
});

test('A7b: impact is admin-only', async () => {
  assert.equal((await api('GET', '/admin/impact', { as: ALEX })).status, 403);
  assert.equal((await api('GET', '/admin/impact')).status, 401);
});

// ---------- logging hygiene ----------

test('request logs carry path, status and user ID, never bodies or headers', async () => {
  logs.length = 0;
  await api('POST', '/listings/1/reservations', { as: ALEX, body: { quantity: 1 } });
  await api('GET', '/me', { as: 999 });
  assert.ok(logs.some((l) => l.msg === 'request' && l.path === '/listings/1/reservations' && l.userId === ALEX && l.status === 201));
  assert.ok(logs.some((l) => l.msg === 'request' && l.path === '/me' && l.status === 401 && l.userId === null));
  const text = JSON.stringify(logs);
  assert.ok(!text.includes('quantity'));
  assert.ok(!/x-demo-user/i.test(text));
});
