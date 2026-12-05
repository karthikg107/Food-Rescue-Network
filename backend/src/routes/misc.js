'use strict';

const express = require('express');
const { requireRole } = require('../auth');
const { parse, schemas } = require('../validation');
const { forbidden } = require('../errors');
const {
  LISTING_COLUMNS, LISTING_FROM, listingToJson, reservationToJson, iso,
} = require('../serialize');
const { cancelReservation, recordHandoff } = require('../services/reservations');

const pkg = require('../../package.json');

function healthRouter({ pool }) {
  const router = express.Router();
  // GET /health: the process is up and the database answers.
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
      uptimeSeconds: Math.round(process.uptime()),
      time: new Date().toISOString(),
    });
  });
  return router;
}

function locationsRouter({ pool }) {
  const router = express.Router();
  // GET /locations: active pickup locations for the browse filter and the listing form.
  router.get('/', async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, description FROM locations WHERE is_active ORDER BY name');
    res.json(rows.map((r) => ({ id: r.id, name: r.name, description: r.description ?? '' })));
  });
  return router;
}

function reservationsRouter({ pool, config }) {
  const router = express.Router();

  // DELETE /reservations/:id: the recipient (or an admin) cancels before the deadline.
  router.delete('/:id', requireRole('RECIPIENT', 'ADMIN'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const { reservation, listing } = await cancelReservation(pool, { reservationId: id, user: req.user });
    res.json({ reservation: reservationToJson(reservation), listing: listingToJson(listing, config) });
  });

  // PATCH /reservations/:id {status: COLLECTED|NO_SHOW}: the provider records the handoff.
  router.patch('/:id', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const { status } = parse(schemas.reservationPatch, req.body ?? {});
    const reservation = await recordHandoff(pool, { reservationId: id, status, user: req.user });
    res.json(reservationToJson(reservation));
  });

  return router;
}

function meRouter({ pool, config }) {
  const router = express.Router();
  router.use(requireRole());

  // GET /me: the acting demo account, same shape as the frontend's User type.
  router.get('/', (req, res) => {
    const u = req.user;
    res.json({ id: u.id, displayName: u.displayName, role: u.role, locationId: u.locationId });
  });

  // GET /me/reservations: the user's reservations, newest first, each with its
  // listing (api-contract request 2).
  router.get('/reservations', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT ${LISTING_COLUMNS},
              r.id AS r_id, r.listing_id AS r_listing_id, r.recipient_id AS r_recipient_id,
              r.quantity AS r_quantity, r.status AS r_status,
              r.created_at AS r_created_at, r.updated_at AS r_updated_at
         FROM reservations r
         JOIN listings l    ON l.id = r.listing_id
         JOIN users p       ON p.id = l.provider_id
         JOIN locations loc ON loc.id = l.location_id
        WHERE r.recipient_id = $1
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 500`,
      [req.user.id],
    );
    res.json(rows.map((r) => ({
      id: r.r_id,
      listingId: r.r_listing_id,
      recipientId: r.r_recipient_id,
      recipientName: req.user.displayName,
      quantity: r.r_quantity,
      status: r.r_status,
      createdAt: iso(r.r_created_at),
      updatedAt: iso(r.r_updated_at),
      listing: listingToJson(r, config),
    })));
  });

  return router;
}

function providerRouter({ pool, config }) {
  const router = express.Router();

  // GET /provider/listings: the provider's listings in every status, latest
  // deadline first, each with its reservations. Admins see all listings, or
  // one provider's with ?providerId=.
  router.get('/listings', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const q = parse(schemas.providerQuery, req.query);
    if (q.providerId !== undefined && req.user.role !== 'ADMIN') {
      throw forbidden('Only an admin can view another provider\'s listings.');
    }
    const providerId = req.user.role === 'ADMIN' ? (q.providerId ?? null) : req.user.id;
    const listings = await pool.query(
      `SELECT ${LISTING_COLUMNS} ${LISTING_FROM}
        WHERE ($1::bigint IS NULL OR l.provider_id = $1)
        ORDER BY l.pickup_end DESC, l.id DESC
        LIMIT 500`,
      [providerId],
    );
    const ids = listings.rows.map((l) => l.id);
    const reservations = ids.length === 0 ? { rows: [] } : await pool.query(
      `SELECT r.*, u.display_name AS recipient_name
         FROM reservations r JOIN users u ON u.id = r.recipient_id
        WHERE r.listing_id = ANY($1::bigint[])
        ORDER BY r.created_at ASC, r.id ASC`,
      [ids],
    );
    const byListing = new Map(ids.map((id) => [id, []]));
    for (const r of reservations.rows) byListing.get(r.listing_id).push(reservationToJson(r));

    res.json(listings.rows.map((l) => ({ ...listingToJson(l, config), reservations: byListing.get(l.id) })));
  });

  return router;
}

function adminRouter({ pool }) {
  const router = express.Router();
  router.use(requireRole('ADMIN'));

  // GET /admin/impact: v_impact_totals in camelCase (api-contract request 7).
  // Demo/project totals, in portions only.
  router.get('/impact', async (req, res) => {
    const { rows: [t] } = await pool.query('SELECT * FROM v_impact_totals');
    res.json({
      label: 'Demo/project totals (fictional data, counted in portions)',
      portionsListed: t.portions_listed,
      portionsReserved: t.portions_reserved,
      portionsCollected: t.portions_collected,
      portionsNoShow: t.portions_no_show,
      portionsExpired: t.portions_expired,
      portionsAvailableNow: t.portions_available_now,
      listingsByStatus: {
        ACTIVE: t.listings_active,
        FULLY_RESERVED: t.listings_fully_reserved,
        EXPIRED: t.listings_expired,
        CANCELLED: t.listings_cancelled,
        COMPLETED: t.listings_completed,
      },
      listingsTotal: t.listings_total,
      generatedAt: new Date().toISOString(),
    });
  });

  return router;
}

module.exports = {
  healthRouter, locationsRouter, reservationsRouter, meRouter, providerRouter, adminRouter,
};
