'use strict';

const express = require('express');
const { withTransaction } = require('../db');
const { requireRole } = require('../auth');
const { parse, schemas } = require('../validation');
const { badRequest, forbidden, notFound, conflict } = require('../errors');
const {
  LISTING_COLUMNS, LISTING_FROM, EFFECTIVE_STATUS_SQL, listingToJson, reservationToJson,
} = require('../serialize');
const { createReservation } = require('../services/reservations');

async function fetchListing(db, id) {
  const { rows } = await db.query(`SELECT ${LISTING_COLUMNS} ${LISTING_FROM} WHERE l.id = $1`, [id]);
  return rows[0] ?? null;
}

async function assertActiveLocation(db, locationId) {
  const { rows } = await db.query('SELECT 1 FROM locations WHERE id = $1 AND is_active', [locationId]);
  if (rows.length === 0) {
    throw badRequest('Request validation failed.', [{ field: 'location_id', message: 'Unknown or inactive location.' }]);
  }
}

function listingsRouter({ pool, config, notifier }) {
  const router = express.Router();

  // GET /listings: the default browse view. Only ACTIVE listings with portions
  // left and a future deadline. Public, because listings hold no personal data.
  router.get('/', async (req, res) => {
    const q = parse(schemas.listingQuery, req.query);
    const where = ["l.status = 'ACTIVE'", 'l.quantity_available > 0', 'l.pickup_end > now()'];
    const params = [];
    if (q.location_id) { params.push(q.location_id); where.push(`l.location_id = $${params.length}`); }
    if (q.pickup_after) { params.push(q.pickup_after); where.push(`l.pickup_end >= $${params.length}`); }
    if (q.pickup_before) { params.push(q.pickup_before); where.push(`l.pickup_start <= $${params.length}`); }
    params.push(q.limit + 1, q.offset); // fetch one extra row to compute has_more
    const { rows } = await pool.query(
      `SELECT ${LISTING_COLUMNS} ${LISTING_FROM}
        WHERE ${where.join(' AND ')}
        ORDER BY l.pickup_end ASC, l.id ASC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const hasMore = rows.length > q.limit;
    res.json({
      data: rows.slice(0, q.limit).map((r) => listingToJson(r, config)),
      page: { limit: q.limit, offset: q.offset, has_more: hasMore },
    });
  });

  // GET /listings/:id: detail for any status, so users can see why a listing closed.
  router.get('/:id', async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const row = await fetchListing(pool, id);
    if (!row) throw notFound('Listing');
    res.json({ data: listingToJson(row, config) });
  });

  // POST /listings: create (provider, or admin on a provider's behalf).
  router.post('/', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const body = parse(schemas.listingCreate, req.body ?? {});
    const now = new Date();
    const pickupStart = body.pickup_start ?? now;
    const problems = [];
    if (body.pickup_end <= now) problems.push({ field: 'pickup_end', message: 'Pickup deadline must be in the future.' });
    if (pickupStart >= body.pickup_end) problems.push({ field: 'pickup_start', message: 'Pickup start must be before the pickup deadline.' });
    if (problems.length) throw badRequest('Request validation failed.', problems);

    let providerId = req.user.id;
    if (body.provider_id !== undefined) {
      if (req.user.role !== 'ADMIN') throw forbidden('Only an admin can create a listing for another provider.');
      const { rows } = await pool.query("SELECT 1 FROM users WHERE id = $1 AND role = 'PROVIDER'", [body.provider_id]);
      if (rows.length === 0) throw badRequest('Request validation failed.', [{ field: 'provider_id', message: 'Not a provider.' }]);
      providerId = body.provider_id;
    } else if (req.user.role === 'ADMIN') {
      throw badRequest('Request validation failed.', [{ field: 'provider_id', message: 'Admins must say which provider the listing is for.' }]);
    }
    await assertActiveLocation(pool, body.location_id);

    const { rows } = await pool.query(
      `INSERT INTO listings (provider_id, location_id, title, description, quantity_offered,
                             quantity_available, pickup_start, pickup_end, image_key, allow_cancellation)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9) RETURNING id`,
      [providerId, body.location_id, body.title, body.description, body.quantity_offered,
        pickupStart, body.pickup_end, body.image_key ?? null, body.allow_cancellation],
    );
    const created = await fetchListing(pool, rows[0].id);
    res.status(201).location(`/listings/${created.id}`).json({ data: listingToJson(created, config) });
  });

  // PATCH /listings/:id: edit fields, or close with status CANCELLED/COMPLETED (owner or admin).
  router.patch('/:id', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const body = parse(schemas.listingPatch, req.body ?? {});

    await withTransaction(pool, async (client) => {
      const { rows } = await client.query(
        `SELECT l.*, ${EFFECTIVE_STATUS_SQL} AS effective_status FROM listings l WHERE l.id = $1 FOR UPDATE`,
        [id],
      );
      const listing = rows[0];
      if (!listing) throw notFound('Listing');
      if (req.user.role !== 'ADMIN' && listing.provider_id !== req.user.id) {
        throw forbidden('You can only edit your own listings.');
      }
      const status = listing.effective_status;
      if (status === 'CANCELLED' || status === 'COMPLETED') {
        throw conflict('LISTING_CLOSED', `This listing is ${status} and can no longer be changed.`);
      }

      // Closing the listing
      if (body.status === 'CANCELLED') {
        await client.query(
          "UPDATE listings SET status = 'CANCELLED', updated_at = now() WHERE id = $1", [id]);
        // Outstanding reservations can't be collected from a cancelled listing.
        await client.query(
          `UPDATE reservations SET status = 'CANCELLED', updated_at = now()
            WHERE listing_id = $1 AND status = 'RESERVED'`, [id]);
        return;
      }
      if (body.status === 'COMPLETED') {
        await client.query(
          "UPDATE listings SET status = 'COMPLETED', updated_at = now() WHERE id = $1", [id]);
        return;
      }

      // Editing fields
      if (status === 'EXPIRED') {
        throw conflict('LISTING_EXPIRED', 'The pickup deadline has passed; the listing can only be marked COMPLETED or CANCELLED.');
      }
      const next = {
        title: body.title ?? listing.title,
        description: body.description ?? listing.description,
        location_id: body.location_id ?? listing.location_id,
        pickup_start: body.pickup_start ?? listing.pickup_start,
        pickup_end: body.pickup_end ?? listing.pickup_end,
        image_key: body.image_key !== undefined ? body.image_key : listing.image_key,
        quantity_offered: body.quantity_offered ?? listing.quantity_offered,
        allow_cancellation: body.allow_cancellation ?? listing.allow_cancellation,
      };
      const problems = [];
      if (next.pickup_end <= new Date()) problems.push({ field: 'pickup_end', message: 'Pickup deadline must be in the future.' });
      if (next.pickup_start >= next.pickup_end) problems.push({ field: 'pickup_start', message: 'Pickup start must be before the pickup deadline.' });
      if (problems.length) throw badRequest('Request validation failed.', problems);
      if (body.location_id !== undefined) await assertActiveLocation(client, body.location_id);

      const reserved = listing.quantity_offered - listing.quantity_available;
      if (next.quantity_offered < reserved) {
        throw conflict('QUANTITY_BELOW_RESERVED',
          `${reserved} portion(s) are already reserved; quantity cannot be set below that.`);
      }
      const available = next.quantity_offered - reserved;

      await client.query(
        `UPDATE listings
            SET title = $2, description = $3, location_id = $4, pickup_start = $5, pickup_end = $6,
                image_key = $7, quantity_offered = $8, quantity_available = $9,
                status = $10, allow_cancellation = $11, updated_at = now()
          WHERE id = $1`,
        [id, next.title, next.description, next.location_id, next.pickup_start, next.pickup_end,
          next.image_key, next.quantity_offered, available, available === 0 ? 'FULLY_RESERVED' : 'ACTIVE',
          next.allow_cancellation],
      );
    });

    const updated = await fetchListing(pool, id);
    res.json({ data: listingToJson(updated, config) });
  });

  // POST /listings/:id/reservations: reserve portions (recipient or admin).
  router.post('/:id/reservations', requireRole('RECIPIENT', 'ADMIN'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const { quantity } = parse(schemas.reservationCreate, req.body ?? {});
    const { reservation, listing } = await createReservation(pool, {
      listingId: id, recipientId: req.user.id, quantity,
    });
    // Notify after commit; failures are logged and never undo the reservation.
    notifier.reservationCreated({
      reservationId: reservation.id,
      quantity,
      listingTitle: listing.title,
      locationName: listing.location_name,
      pickupEnd: listing.pickup_end.toISOString(),
      quantityAvailable: listing.quantity_available,
    }).catch(() => {});
    res.status(201).location(`/reservations/${reservation.id}`).json({
      data: {
        reservation: reservationToJson(reservation),
        listing: listingToJson(listing, config),
      },
    });
  });

  return router;
}

module.exports = { listingsRouter, fetchListing };
