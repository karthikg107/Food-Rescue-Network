'use strict';

const { withTransaction } = require('../db');
const { notFound, forbidden, conflict } = require('../errors');
const { LISTING_COLUMNS, LISTING_FROM, EFFECTIVE_STATUS_SQL } = require('../serialize');

/**
 * Reserve portions without overselling (PRD section 7, Reservations).
 *
 * A single conditional UPDATE checks and decrements availability in one step.
 * Postgres locks the row for the update; a concurrent UPDATE waits, then
 * re-checks the WHERE clause against the new row (READ COMMITTED). Two requests
 * can therefore never both take the last portions. The CHECK constraint
 * quantity_available >= 0 is a backstop.
 */
async function createReservation(pool, { listingId, recipientId, quantity }) {
  return withTransaction(pool, async (client) => {
    const upd = await client.query(
      `UPDATE listings
          SET quantity_available = quantity_available - $2,
              status = CASE WHEN quantity_available - $2 = 0 THEN 'FULLY_RESERVED' ELSE status END,
              updated_at = now()
        WHERE id = $1
          AND status = 'ACTIVE'
          AND pickup_end > now()
          AND quantity_available >= $2
        RETURNING id`,
      [listingId, quantity],
    );

    if (upd.rowCount === 0) {
      // Work out why, to give a useful error.
      const { rows } = await client.query(
        `SELECT l.quantity_available, ${EFFECTIVE_STATUS_SQL} AS status FROM listings l WHERE l.id = $1`,
        [listingId],
      );
      if (rows.length === 0) throw notFound('Listing');
      const { status, quantity_available: available } = rows[0];
      if (status !== 'ACTIVE' && status !== 'FULLY_RESERVED') {
        throw conflict('LISTING_NOT_AVAILABLE', `This listing is ${status} and cannot be reserved.`);
      }
      throw conflict('INSUFFICIENT_QUANTITY',
        available === 0
          ? 'All portions have already been reserved.'
          : `Only ${available} portion(s) are left; you asked for ${quantity}.`);
    }

    const ins = await client.query(
      `INSERT INTO reservations (listing_id, recipient_id, quantity)
       VALUES ($1, $2, $3) RETURNING *`,
      [listingId, recipientId, quantity],
    );
    const listing = await client.query(`SELECT ${LISTING_COLUMNS} ${LISTING_FROM} WHERE l.id = $1`, [listingId]);
    return { reservation: ins.rows[0], listing: listing.rows[0] };
  });
}

/**
 * Cancel a reservation before the pickup deadline. The portions go back to the
 * listing if it is still open (ACTIVE or FULLY_RESERVED).
 * Lock order is listing then reservation, the same as everywhere else, to avoid deadlocks.
 */
async function cancelReservation(pool, { reservationId, user }) {
  return withTransaction(pool, async (client) => {
    const pre = await client.query('SELECT listing_id, recipient_id FROM reservations WHERE id = $1', [reservationId]);
    if (pre.rows.length === 0) throw notFound('Reservation');
    if (user.role !== 'ADMIN' && pre.rows[0].recipient_id !== user.id) {
      throw forbidden('You can only cancel your own reservations.');
    }

    const lst = await client.query(
      'SELECT id, status, pickup_end, allow_cancellation FROM listings WHERE id = $1 FOR UPDATE',
      [pre.rows[0].listing_id]);
    const listing = lst.rows[0];
    const resv = await client.query('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [reservationId]);
    const reservation = resv.rows[0];

    if (reservation.status !== 'RESERVED') {
      throw conflict('RESERVATION_NOT_CANCELLABLE', `This reservation is already ${reservation.status}.`);
    }
    if (!listing.allow_cancellation && user.role !== 'ADMIN') {
      throw conflict('CANCELLATION_NOT_ALLOWED', 'The provider does not allow cancelling reservations for this listing.');
    }
    if (listing.pickup_end <= new Date()) {
      throw conflict('PICKUP_DEADLINE_PASSED', 'The pickup deadline has passed; the reservation can no longer be cancelled.');
    }

    const updated = await client.query(
      `UPDATE reservations SET status = 'CANCELLED', updated_at = now() WHERE id = $1 RETURNING *`,
      [reservationId]);

    let quantityRestored = 0;
    if (listing.status === 'ACTIVE' || listing.status === 'FULLY_RESERVED') {
      await client.query(
        `UPDATE listings SET quantity_available = quantity_available + $2, status = 'ACTIVE', updated_at = now()
          WHERE id = $1`,
        [listing.id, reservation.quantity]);
      quantityRestored = reservation.quantity;
    }
    return { reservation: updated.rows[0], quantityRestored };
  });
}

/** Record a handoff: COLLECTED or NO_SHOW. Listing owner or admin only. */
async function recordHandoff(pool, { reservationId, status, user }) {
  return withTransaction(pool, async (client) => {
    const pre = await client.query(
      `SELECT r.listing_id, l.provider_id FROM reservations r JOIN listings l ON l.id = r.listing_id
        WHERE r.id = $1`, [reservationId]);
    if (pre.rows.length === 0) throw notFound('Reservation');
    if (user.role !== 'ADMIN' && pre.rows[0].provider_id !== user.id) {
      throw forbidden('Only the listing\'s provider can record a handoff.');
    }
    const lst = await client.query('SELECT status FROM listings WHERE id = $1 FOR UPDATE', [pre.rows[0].listing_id]);
    if (lst.rows[0].status === 'CANCELLED') {
      throw conflict('LISTING_CLOSED', 'This listing was cancelled.');
    }
    const resv = await client.query('SELECT status FROM reservations WHERE id = $1 FOR UPDATE', [reservationId]);
    if (resv.rows[0].status !== 'RESERVED') {
      throw conflict('RESERVATION_NOT_OPEN', `This reservation is already ${resv.rows[0].status}.`);
    }
    const updated = await client.query(
      'UPDATE reservations SET status = $2, updated_at = now() WHERE id = $1 RETURNING *',
      [reservationId, status]);
    return updated.rows[0];
  });
}

module.exports = { createReservation, cancelReservation, recordHandoff };
