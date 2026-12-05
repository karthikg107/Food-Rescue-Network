'use strict';

const express = require('express');
const { withTransaction } = require('../db');
const { requireRole } = require('../auth');
const { parse, schemas } = require('../validation');
const { badRequest, forbidden, notFound, conflict } = require('../errors');
const {
  LISTING_COLUMNS, LISTING_FROM, EFFECTIVE_STATUS_SQL, listingToJson, reservationToJson, urlToKey,
} = require('../serialize');
const { createReservation } = require('../services/reservations');

async function fetchListing(db, id) {
  const { rows } = await db.query(`SELECT ${LISTING_COLUMNS} ${LISTING_FROM} WHERE l.id = $1`, [id]);
  return rows[0] ?? null;
}

async function assertActiveLocation(db, locationId) {
  const { rows } = await db.query('SELECT 1 FROM locations WHERE id = $1 AND is_active', [locationId]);
  if (rows.length === 0) {
    throw badRequest('Unknown pickup location.', [{ field: 'locationId', message: 'Unknown pickup location.' }]);
  }
}

function imageKeyFrom(config, imageUrl) {
  const key = urlToKey(config.imageBaseUrl, imageUrl);
  if (key === undefined) {
    const message = config.imageBaseUrl
      ? 'Photo links must point to the project\'s photo bucket.'
      : 'Photo links are not enabled on this server yet. Leave the photo empty.';
    throw badRequest(message, [{ field: 'imageUrl', message }]);
  }
  return key;
}

function checkWindow(start, end, { endMustBeFuture }) {
  if (endMustBeFuture && end <= new Date()) {
    throw badRequest('The pickup deadline must be in the future.', [{ field: 'pickupEnd', message: 'The pickup deadline must be in the future.' }]);
  }
  if (end <= start) {
    throw badRequest('Pickup must end after it starts.', [{ field: 'pickupEnd', message: 'Pickup must end after it starts.' }]);
  }
}

function listingsRouter({ pool, config, notifier }) {
  const router = express.Router();

  // GET /listings: the browse view (v_active_listings: ACTIVE, portions left,
  // deadline in the future). availableAt keeps listings whose pickup window is
  // open at that time: pickup_start <= t < pickup_end (api-contract request 3).
  router.get('/', async (req, res) => {
    const q = parse(schemas.listingQuery, req.query);
    const { rows } = await pool.query(
      `SELECT ${LISTING_COLUMNS} ${LISTING_FROM}
        WHERE l.id IN (SELECT id FROM v_active_listings)
          AND ($1::bigint IS NULL OR l.location_id = $1)
          AND ($2::timestamptz IS NULL OR (l.pickup_start <= $2 AND $2 < l.pickup_end))
        ORDER BY l.pickup_end ASC, l.id ASC
        LIMIT 500`,
      [q.locationId ?? null, q.availableAt ?? null],
    );
    res.json(rows.map((r) => listingToJson(r, config)));
  });

  // GET /listings/:id: any status, so users can see why a listing closed.
  router.get('/:id', async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const row = await fetchListing(pool, id);
    if (!row) throw notFound('That listing no longer exists.');
    res.json(listingToJson(row, config));
  });

  // POST /listings: a provider creates a listing. An admin may too, as
  // themselves (like the frontend mock) or for a provider via providerId.
  router.post('/', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const body = parse(schemas.listingCreate, req.body ?? {});
    const pickupStart = body.pickupStart ?? new Date();
    checkWindow(pickupStart, body.pickupEnd, { endMustBeFuture: true });

    let providerId = req.user.id;
    if (body.providerId !== undefined) {
      if (req.user.role !== 'ADMIN') throw forbidden('Only an admin can create a listing for another provider.');
      const { rows } = await pool.query("SELECT 1 FROM users WHERE id = $1 AND role = 'PROVIDER'", [body.providerId]);
      if (rows.length === 0) throw badRequest('That account is not a provider.', [{ field: 'providerId', message: 'That account is not a provider.' }]);
      providerId = body.providerId;
    }
    await assertActiveLocation(pool, body.locationId);
    const imageKey = body.imageUrl === undefined ? null : imageKeyFrom(config, body.imageUrl);

    const { rows } = await pool.query(
      `INSERT INTO listings (provider_id, location_id, title, description, quantity_offered,
                             quantity_available, pickup_start, pickup_end, image_key, allow_cancellation)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, $9) RETURNING id`,
      [providerId, body.locationId, body.title, body.description ?? '', body.quantityOffered,
        pickupStart, body.pickupEnd, imageKey, body.allowCancellation ?? true],
    );
    const created = await fetchListing(pool, rows[0].id);
    res.status(201).location(`/listings/${created.id}`).json(listingToJson(created, config));
  });

  // PATCH /listings/:id: the owner (or an admin) edits any ListingInput fields
  // and/or closes it with status CANCELLED or COMPLETED (api-contract request 4).
  // Fields apply first, then the status change, all in one transaction.
  router.patch('/:id', requireRole('PROVIDER', 'ADMIN'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const body = parse(schemas.listingPatch, req.body ?? {});

    await withTransaction(pool, async (client) => {
      const { rows } = await client.query(
        `SELECT l.*, ${EFFECTIVE_STATUS_SQL} AS effective_status FROM listings l WHERE l.id = $1 FOR UPDATE`, [id]);
      const listing = rows[0];
      if (!listing) throw notFound('That listing no longer exists.');
      if (req.user.role !== 'ADMIN' && listing.provider_id !== req.user.id) {
        throw forbidden('You can only change your own listings.');
      }
      // EXPIRED, CANCELLED and COMPLETED are final (integration-notes section 2).
      // A listing past its deadline counts as EXPIRED even before the Lambda runs.
      if (listing.effective_status !== 'ACTIVE' && listing.effective_status !== 'FULLY_RESERVED') {
        const s = listing.effective_status.toLowerCase().replace('_', ' ');
        throw conflict('LISTING_NOT_ACTIVE', `This listing is ${s} and can no longer be changed.`);
      }

      const { status, ...fields } = body;
      if (Object.keys(fields).length > 0) {
        const next = {
          title: fields.title ?? listing.title,
          description: fields.description ?? listing.description,
          location_id: fields.locationId ?? listing.location_id,
          pickup_start: fields.pickupStart ?? listing.pickup_start,
          pickup_end: fields.pickupEnd ?? listing.pickup_end,
          image_key: fields.imageUrl === undefined ? listing.image_key : imageKeyFrom(config, fields.imageUrl),
          allow_cancellation: fields.allowCancellation ?? listing.allow_cancellation,
          quantity_offered: fields.quantityOffered ?? listing.quantity_offered,
        };
        checkWindow(next.pickup_start, next.pickup_end, { endMustBeFuture: fields.pickupEnd !== undefined });
        if (fields.locationId !== undefined && fields.locationId !== listing.location_id) {
          await assertActiveLocation(client, fields.locationId);
        }
        const held = listing.quantity_offered - listing.quantity_available;
        if (next.quantity_offered < held) {
          throw conflict('QUANTITY_BELOW_RESERVED',
            `Quantity can't be lower than the ${held} portion${held === 1 ? '' : 's'} already reserved.`,
            { reserved: held });
        }
        // The trigger keeps ACTIVE/FULLY_RESERVED in step and stamps updated_at.
        await client.query(
          `UPDATE listings
              SET title = $2, description = $3, location_id = $4, pickup_start = $5, pickup_end = $6,
                  image_key = $7, allow_cancellation = $8, quantity_offered = $9, quantity_available = $10
            WHERE id = $1`,
          [id, next.title, next.description, next.location_id, next.pickup_start, next.pickup_end,
            next.image_key, next.allow_cancellation, next.quantity_offered, next.quantity_offered - held],
        );
      }

      if (status === 'CANCELLED') {
        await client.query("UPDATE listings SET status = 'CANCELLED' WHERE id = $1", [id]);
        // Open reservations can't be collected from a cancelled listing.
        await client.query(
          "UPDATE reservations SET status = 'CANCELLED' WHERE listing_id = $1 AND status = 'RESERVED'", [id]);
      } else if (status === 'COMPLETED') {
        await client.query("UPDATE listings SET status = 'COMPLETED' WHERE id = $1", [id]);
      }
    });

    res.json(listingToJson(await fetchListing(pool, id), config));
  });

  // POST /listings/:id/reservations: a recipient reserves portions.
  router.post('/:id/reservations', requireRole('RECIPIENT'), async (req, res) => {
    const { id } = parse(schemas.idParam, req.params);
    const { quantity } = parse(schemas.reservationCreate, req.body ?? {});
    const { reservation, listing } = await createReservation(pool, {
      listingId: id, recipientId: req.user.id, quantity,
    });
    // Notify after the commit; a failure is logged and never undoes the reservation.
    notifier.reservationCreated({
      reservationId: reservation.id,
      quantity,
      listingTitle: listing.title,
      locationName: listing.location_name,
      pickupEnd: listing.pickup_end.toISOString(),
      quantityAvailable: listing.quantity_available,
    }).catch(() => {});
    res.status(201).location(`/reservations/${reservation.id}`).json({
      reservation: { ...reservationToJson(reservation), recipientName: req.user.displayName },
      listing: listingToJson(listing, config),
    });
  });

  return router;
}

module.exports = { listingsRouter };
