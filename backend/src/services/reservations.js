'use strict';

const { withTransaction } = require('../db');
const { notFound, forbidden, conflict } = require('../errors');
const { LISTING_COLUMNS, LISTING_FROM } = require('../serialize');

const portions = (n) => `${n} portion${n === 1 ? '' : 's'}`;

async function selectListing(client, listingId) {
  const { rows } = await client.query(`SELECT ${LISTING_COLUMNS} ${LISTING_FROM} WHERE l.id = $1`, [listingId]);
  return rows[0];
}

/**
 * Reserve portions without overselling (integration-notes section 4, "Reserve").
 *
 * One conditional UPDATE checks and decrements availability. Postgres locks the
 * row; a concurrent UPDATE waits, then re-checks the WHERE clause against the
 * new row, so two requests can never both take the last portions. The
 * quantity_available_in_range CHECK is the second guard. The listings trigger
 * flips ACTIVE to FULLY_RESERVED when availability reaches 0.
 */
async function createReservation(pool, { listingId, recipientId, quantity }) {
  return withTransaction(pool, async (client) => {
    const upd = await client.query(
      `UPDATE listings
          SET quantity_available = quantity_available - $2
        WHERE id = $1
          AND status = 'ACTIVE'
          AND pickup_end > now()
          AND quantity_available >= $2
        RETURNING id`,
      [listingId, quantity],
    );

    if (upd.rowCount === 0) {
      // Work out which rule failed, to return the right error.
      const { rows } = await client.query(
        'SELECT status, quantity_available, pickup_end > now() AS open FROM listings WHERE id = $1', [listingId]);
      if (rows.length === 0) throw notFound('That listing no longer exists.');
      const l = rows[0];
      if (!l.open || (l.status !== 'ACTIVE' && l.status !== 'FULLY_RESERVED')) {
        throw conflict('LISTING_NOT_ACTIVE', 'This listing is no longer taking reservations.');
      }
      throw conflict('INSUFFICIENT_QUANTITY',
        l.quantity_available === 0 ? 'All portions have already been reserved.' : `Only ${portions(l.quantity_available)} left.`,
        { available: l.quantity_available });
    }

    const ins = await client.query(
      'INSERT INTO reservations (listing_id, recipient_id, quantity) VALUES ($1, $2, $3) RETURNING *',
      [listingId, recipientId, quantity]);
    return { reservation: ins.rows[0], listing: await selectListing(client, listingId) };
  });
}

/**
 * Cancel a reservation (integration-notes section 4, "Cancel a reservation").
 * Allowed for the reservation's recipient (or an admin) while it is RESERVED, the
 * listing allows cancellation, and the deadline hasn't passed. Portions go back
 * unless the listing was cancelled. Lock order is listing then reservation,
 * the same as everywhere else, so concurrent requests can't deadlock.
 */
async function cancelReservation(pool, { reservationId, user }) {
  return withTransaction(pool, async (client) => {
    const pre = await client.query('SELECT listing_id, recipient_id FROM reservations WHERE id = $1', [reservationId]);
    // Someone else's reservation looks the same as a missing one.
    if (pre.rows.length === 0 || (user.role !== 'ADMIN' && pre.rows[0].recipient_id !== user.id)) {
      throw notFound('That reservation no longer exists.');
    }
    const lst = await client.query(
      'SELECT id, status, allow_cancellation, pickup_end > now() AS open FROM listings WHERE id = $1 FOR UPDATE',
      [pre.rows[0].listing_id]);
    const listing = lst.rows[0];
    const resv = await client.query('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [reservationId]);
    const reservation = resv.rows[0];

    if (!listing.allow_cancellation) {
      throw conflict('CANCELLATION_NOT_ALLOWED', 'This cafeteria does not allow cancellations for this listing.');
    }
    if (reservation.status !== 'RESERVED') {
      throw conflict('CANCELLATION_NOT_ALLOWED', 'This reservation can no longer be cancelled.');
    }
    if (!listing.open) {
      throw conflict('CANCELLATION_NOT_ALLOWED', 'The pickup deadline has passed.');
    }

    const updated = await client.query(
      "UPDATE reservations SET status = 'CANCELLED' WHERE id = $1 RETURNING *", [reservationId]);
    if (listing.status !== 'CANCELLED') {
      // The trigger turns FULLY_RESERVED back into ACTIVE.
      await client.query(
        'UPDATE listings SET quantity_available = quantity_available + $2 WHERE id = $1',
        [listing.id, reservation.quantity]);
    }
    return { reservation: updated.rows[0], listing: await selectListing(client, listing.id) };
  });
}

/** Record a handoff: COLLECTED or NO_SHOW. The listing's provider, or an admin. */
async function recordHandoff(pool, { reservationId, status, user }) {
  return withTransaction(pool, async (client) => {
    const pre = await client.query(
      `SELECT r.listing_id, l.provider_id FROM reservations r JOIN listings l ON l.id = r.listing_id
        WHERE r.id = $1`, [reservationId]);
    if (pre.rows.length === 0) throw notFound('That reservation no longer exists.');
    if (user.role !== 'ADMIN' && pre.rows[0].provider_id !== user.id) {
      throw forbidden('You can only update reservations on your own listings.');
    }
    await client.query('SELECT 1 FROM listings WHERE id = $1 FOR UPDATE', [pre.rows[0].listing_id]);
    const upd = await client.query(
      "UPDATE reservations SET status = $2 WHERE id = $1 AND status = 'RESERVED' RETURNING *",
      [reservationId, status]);
    if (upd.rowCount === 0) {
      throw conflict('RESERVATION_NOT_OPEN', 'Only open reservations can be updated.');
    }
    return upd.rows[0];
  });
}

module.exports = { createReservation, cancelReservation, recordHandoff };
