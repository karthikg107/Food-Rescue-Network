'use strict';

const express = require('express');
const { requireRole } = require('../auth');
const { parse, schemas } = require('../validation');
const { forbidden } = require('../errors');
const {
  LISTING_COLUMNS, LISTING_FROM, EFFECTIVE_STATUS_SQL, listingToJson, reservationToJson, iso,
} = require('../serialize');
const { cancelReservation, recordHandoff } = require('../services/reservations');

const pkg = require('../../package.json');

function healthRouter({ pool }) {
  const router = express.Router();
  // GET /health: process is up and the database answers.
  router.get('/', async (req, res) => {
    let db = 'ok';
    try {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise((_, reject) => { setTimeout(() => reject(new Error('timeout')), 2000).unref(); }),
      ]);
    } catch {
      db = 'unavailable';
    }
    res.status(db === 'ok' ? 200 : 503).json({
      status: db === 'ok' ? 'ok' : 'degraded',
      db,
      version: process.env.APP_VERSION ?? pkg.version,
      uptime_s: Math.round(process.uptime()),
      time: new Date().toISOString(),
    });
  });
  return router;
}

function locationsRouter({ pool }) {
  const router = express.Router();
  // GET /locations: active pickup locations, for filters and the listing form.
  router.get('/', async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, description FROM locations WHERE active ORDER BY name');
    res.json({ data: rows });
  });
  return router;
}

function reservationsRouter({ pool }) {
  const router = express.Router();

  // DELETE /reservations/:id: recipient cancels before the deadline.
  router.delete('/:id', requireRole('RECIPIENT', 'ADMIN'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const { reservation, quantityRestored } = await cancelReservation(pool, { reservationId: id, user: req.user });
    res.json({ data: { reservation: reservationToJson(reservation), quantity_restored: quantityRestored } });
  });

  // PATCH /reservations/:id {status: COLLECTED|NO_SHOW}: provider records the handoff.
  router.patch('/:id', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const { status } = parse(schemas.reservationPatch, req.body ?? {});
    const reservation = await recordHandoff(pool, { reservationId: id, status, user: req.user });
    res.json({ data: reservationToJson(reservation) });
  });

  return router;
}

function meRouter({ pool, config }) {
  const router = express.Router();
  router.use(requireRole());

  // GET /me: who the token belongs to, so the frontend can show the right screens.
  router.get('/', (req, res) => {
    res.json({ data: { id: req.user.id, display_name: req.user.displayName, role: req.user.role } });
  });

  // GET /me/reservations: the signed-in recipient's reservations, newest first.
  router.get('/reservations', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT ${LISTING_COLUMNS}, r.quantity, r.id AS reservation_id, r.status AS reservation_status,
              r.created_at AS reservation_created_at, r.updated_at AS reservation_updated_at
         FROM reservations r
         JOIN listings l ON l.id = r.listing_id
         JOIN users p ON p.id = l.provider_id
         JOIN locations loc ON loc.id = l.location_id
        WHERE r.recipient_id = $1
        ORDER BY r.created_at DESC
        LIMIT 200`,
      [req.user.id],
    );
    const now = new Date();
    res.json({
      data: rows.map((r) => ({
        id: r.reservation_id,
        quantity: r.quantity,
        status: r.reservation_status,
        can_cancel: r.reservation_status === 'RESERVED' && r.pickup_end > now,
        created_at: iso(r.reservation_created_at),
        updated_at: iso(r.reservation_updated_at),
        listing: listingToJson(r, config),
      })),
    });
  });

  return router;
}

function providerRouter({ pool, config }) {
  const router = express.Router();

  // GET /provider/listings: a provider's listings (all statuses) with their reservations.
  // Admins see every provider's, or one provider's with ?provider_id=.
  router.get('/listings', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const q = parse(schemas.providerQuery, req.query);
    if (q.provider_id !== undefined && req.user.role !== 'ADMIN') {
      throw forbidden('Only an admin can view another provider\'s listings.');
    }
    const where = [];
    const params = [];
    const providerId = req.user.role === 'ADMIN' ? q.provider_id : req.user.id;
    if (providerId !== undefined) { params.push(providerId); where.push(`l.provider_id = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`(${EFFECTIVE_STATUS_SQL}) = $${params.length}`); }

    const listings = await pool.query(
      `SELECT ${LISTING_COLUMNS} ${LISTING_FROM}
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY l.pickup_end DESC, l.id DESC
        LIMIT 500`,
      params,
    );
    const ids = listings.rows.map((l) => l.id);
    const reservations = ids.length === 0 ? { rows: [] } : await pool.query(
      `SELECT r.*, u.display_name AS recipient_name
         FROM reservations r JOIN users u ON u.id = r.recipient_id
        WHERE r.listing_id = ANY($1::bigint[])
        ORDER BY r.created_at ASC`,
      [ids],
    );
    const byListing = new Map(ids.map((id) => [id, []]));
    for (const r of reservations.rows) byListing.get(r.listing_id).push(reservationToJson(r));

    res.json({
      data: listings.rows.map((l) => ({ ...listingToJson(l, config), reservations: byListing.get(l.id) })),
    });
  });

  return router;
}

function adminRouter({ pool }) {
  const router = express.Router();
  router.use(requireRole('ADMIN'));

  // GET /admin/impact: project-wide totals. Demo figures, in portions only.
  router.get('/impact', async (req, res) => {
    const { rows: [t] } = await pool.query(`
      WITH eff AS (
        SELECT l.*, ${EFFECTIVE_STATUS_SQL} AS eff_status FROM listings l
      )
      SELECT
        (SELECT count(*)                          FROM eff WHERE eff_status <> 'CANCELLED') AS listings,
        (SELECT coalesce(sum(quantity_offered),0) FROM eff WHERE eff_status <> 'CANCELLED') AS portions_listed,
        (SELECT coalesce(sum(quantity),0) FROM reservations WHERE status IN ('RESERVED','COLLECTED','NO_SHOW')) AS portions_reserved,
        (SELECT coalesce(sum(quantity),0) FROM reservations WHERE status = 'COLLECTED') AS portions_collected,
        (SELECT coalesce(sum(quantity),0) FROM reservations WHERE status = 'NO_SHOW')   AS portions_no_show,
        (SELECT coalesce(sum(quantity_available),0) FROM eff WHERE eff_status = 'EXPIRED') AS portions_expired_unclaimed
    `);
    const { rows: byStatus } = await pool.query(`
      SELECT ${EFFECTIVE_STATUS_SQL} AS status, count(*) AS count FROM listings l GROUP BY 1`);

    res.json({
      data: {
        label: 'Demo/project totals (fictional data, counted in portions)',
        listings: t.listings,
        portions_listed: t.portions_listed,
        portions_reserved: t.portions_reserved,
        portions_collected: t.portions_collected,
        portions_no_show: t.portions_no_show,
        portions_expired_unclaimed: t.portions_expired_unclaimed,
        listings_by_status: Object.fromEntries(
          ['ACTIVE', 'FULLY_RESERVED', 'EXPIRED', 'CANCELLED', 'COMPLETED']
            .map((s) => [s, byStatus.find((b) => b.status === s)?.count ?? 0])),
        generated_at: new Date().toISOString(),
      },
    });
  });

  return router;
}

module.exports = {
  healthRouter, locationsRouter, reservationsRouter, meRouter, providerRouter, adminRouter,
};
