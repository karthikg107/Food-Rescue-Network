'use strict';

const { z } = require('zod');
const { badRequest } = require('./errors');

/**
 * Parse input with a zod schema, or throw 400 VALIDATION_ERROR. The message is
 * the first problem as one readable sentence (the frontend shows it as written);
 * `details` lists every problem by field.
 */
function parse(schema, input) {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const details = result.error.issues.map((i) => ({
    field: i.path.join('.') || null,
    message: i.message,
  }));
  throw badRequest(details[0].message, details);
}

const id = (what) => z.coerce.number({ error: `${what} must be a number.` })
  .int(`${what} must be a whole number.`).positive(`${what} must be a positive number.`)
  .max(Number.MAX_SAFE_INTEGER, `${what} is too large.`);

// ISO-8601 with Z or an offset, e.g. 2026-12-05T18:00:00.000Z
const timestamp = (what) => z.iso.datetime({ offset: true, error: `${what} must be an ISO date-time such as 2026-12-05T18:00:00Z.` })
  .transform((s) => new Date(s));

const title = z.string({ error: 'Title is required.' }).trim()
  .min(1, 'Title is required.').max(120, 'Title must be 120 characters or fewer.');
const description = z.string({ error: 'Description must be text.' }).trim()
  .max(2000, 'Description must be 2000 characters or fewer.');
const quantityOffered = z.number({ error: 'Quantity must be a number.' })
  .int('Quantity must be a whole number.').min(1, 'Quantity must be at least 1.').max(1000, 'Quantity can be at most 1000.');
const imageUrl = z.url({ protocol: /^https$/, error: 'Photo link must be a full https:// URL.' })
  .max(1024, 'Photo link is too long.').nullable();
const allowCancellation = z.boolean({ error: 'allowCancellation must be true or false.' });

const idParam = z.object({ id: id('ID') });

const listingFields = {
  title,
  description,
  quantityOffered,
  locationId: id('Location'),
  pickupStart: timestamp('Pickup start'),
  pickupEnd: timestamp('Pickup deadline'),
  imageUrl,
  allowCancellation,
};

const listingCreate = z.strictObject({
  ...listingFields,
  description: description.optional(),
  pickupStart: listingFields.pickupStart.optional(),    // defaults to now
  imageUrl: imageUrl.optional(),
  allowCancellation: allowCancellation.optional(),     // defaults to true
  providerId: id('Provider').optional(),               // admin only: create for a provider
}, { error: (i) => (i.code === 'unrecognized_keys' ? `Unknown field: ${i.keys.join(', ')}.` : undefined) });

const listingPatch = z.strictObject({
  ...Object.fromEntries(Object.entries(listingFields).map(([k, v]) => [k, v.optional()])),
  status: z.enum(['CANCELLED', 'COMPLETED'], { error: 'Status can only be set to CANCELLED or COMPLETED.' }).optional(),
}, { error: (i) => (i.code === 'unrecognized_keys' ? `Unknown field: ${i.keys.join(', ')}.` : undefined) })
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to change.');

const listingQuery = z.object({
  locationId: id('Location').optional(),
  availableAt: timestamp('availableAt').optional(),   // pickup window open at this time
});

const reservationCreate = z.strictObject({
  quantity: z.number({ error: 'Quantity must be a number.' })
    .int('Quantity must be a whole number.').min(1, 'Reserve at least 1 portion.').max(100, 'You can reserve at most 100 portions at once.'),
}, { error: (i) => (i.code === 'unrecognized_keys' ? `Unknown field: ${i.keys.join(', ')}.` : undefined) });

const reservationPatch = z.strictObject({
  status: z.enum(['COLLECTED', 'NO_SHOW'], { error: 'Status must be COLLECTED or NO_SHOW.' }),
});

const providerQuery = z.object({
  providerId: id('Provider').optional(), // admin only
});

module.exports = {
  parse,
  schemas: {
    idParam, listingCreate, listingPatch, listingQuery,
    reservationCreate, reservationPatch, providerQuery,
  },
};
