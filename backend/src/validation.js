'use strict';

const { z } = require('zod');
const { badRequest } = require('./errors');

/** Parse input with a zod schema, or throw a 400 listing every problem. */
function parse(schema, input) {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const details = result.error.issues.map((i) => ({
    field: i.path.join('.') || null,
    message: i.message,
  }));
  throw badRequest('Request validation failed.', details);
}

const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
// ISO-8601 with an explicit offset or Z, e.g. 2026-12-05T18:00:00Z
const timestamp = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
// S3 object key: path-like, no "..", no leading slash.
const imageKey = z.string().trim().max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_\-./]*$/, 'must be an S3 key made of letters, digits, - _ . /')
  .refine((s) => !s.includes('..'), 'must not contain ".."');

const title = z.string().trim().min(1).max(120);
const description = z.string().trim().max(2000);
const quantity = z.number().int().min(1).max(1000);

const idParam = z.object({ id });

const listingCreate = z.strictObject({
  title,
  description: description.default(''),
  quantity_offered: quantity,
  location_id: id,
  pickup_start: timestamp.optional(),           // defaults to now
  pickup_end: timestamp,
  image_key: imageKey.nullable().optional(),
  allow_cancellation: z.boolean().default(true), // may recipients cancel before the deadline?
  provider_id: id.optional(),                   // admin only: create on behalf of a provider
});

const listingPatch = z.strictObject({
  title: title.optional(),
  description: description.optional(),
  quantity_offered: quantity.optional(),
  location_id: id.optional(),
  pickup_start: timestamp.optional(),
  pickup_end: timestamp.optional(),
  image_key: imageKey.nullable().optional(),
  allow_cancellation: z.boolean().optional(),
  status: z.enum(['CANCELLED', 'COMPLETED']).optional(),
}).refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update.')
  .refine((b) => b.status === undefined || Object.keys(b).length === 1,
    'Change status on its own, without other fields.');

const listingQuery = z.object({
  location_id: id.optional(),
  pickup_after: timestamp.optional(),   // pickup window ends at or after this time
  pickup_before: timestamp.optional(),  // pickup window starts at or before this time
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const reservationCreate = z.strictObject({
  quantity: z.number().int().min(1).max(100),
});

const reservationPatch = z.strictObject({
  status: z.enum(['COLLECTED', 'NO_SHOW']),
});

const providerQuery = z.object({
  provider_id: id.optional(), // admin only
  status: z.enum(['ACTIVE', 'FULLY_RESERVED', 'EXPIRED', 'CANCELLED', 'COMPLETED']).optional(),
});

module.exports = {
  parse,
  schemas: {
    idParam, listingCreate, listingPatch, listingQuery,
    reservationCreate, reservationPatch, providerQuery,
  },
};
