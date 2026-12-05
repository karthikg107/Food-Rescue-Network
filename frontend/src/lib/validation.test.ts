import { describe, expect, it } from 'vitest';
import { toLocalInputValue } from './time';
import { validateListingForm, validateReservationQuantity, type ListingFormValues } from './validation';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const local = (offsetMin: number) => toLocalInputValue(new Date(NOW + offsetMin * 60_000).toISOString());

const valid: ListingFormValues = {
  title: 'Soup',
  description: '',
  quantityOffered: '10',
  locationId: '1',
  pickupStart: local(0),
  pickupEnd: local(120),
  imageUrl: '',
  allowCancellation: true,
};

describe('validateListingForm', () => {
  it('accepts a complete form', () => {
    expect(validateListingForm(valid, NOW)).toEqual({});
  });

  it('requires title, quantity, location and times', () => {
    const errors = validateListingForm(
      { ...valid, title: '  ', quantityOffered: '', locationId: '', pickupStart: '', pickupEnd: '' },
      NOW,
    );
    expect(Object.keys(errors).sort()).toEqual(['locationId', 'pickupEnd', 'pickupStart', 'quantityOffered', 'title']);
  });

  it('rejects a deadline in the past or before the start', () => {
    expect(validateListingForm({ ...valid, pickupEnd: local(-5) }, NOW).pickupEnd).toMatch(/future/);
    expect(validateListingForm({ ...valid, pickupStart: local(60), pickupEnd: local(30) }, NOW).pickupEnd).toMatch(/after/);
  });

  it('rejects fractional, zero and below-reserved quantities', () => {
    expect(validateListingForm({ ...valid, quantityOffered: '2.5' }, NOW).quantityOffered).toBeDefined();
    expect(validateListingForm({ ...valid, quantityOffered: '0' }, NOW).quantityOffered).toBeDefined();
    expect(validateListingForm({ ...valid, quantityOffered: '3' }, NOW, 4).quantityOffered).toMatch(/already reserved/);
    expect(validateListingForm({ ...valid, quantityOffered: '4' }, NOW, 4)).toEqual({});
  });

  it('uses the database length limits', () => {
    expect(validateListingForm({ ...valid, title: 'x'.repeat(120) }, NOW)).toEqual({});
    expect(validateListingForm({ ...valid, title: 'x'.repeat(121) }, NOW).title).toBeDefined();
    expect(validateListingForm({ ...valid, description: 'x'.repeat(2001) }, NOW).description).toBeDefined();
  });

  it('only accepts https photo links', () => {
    expect(validateListingForm({ ...valid, imageUrl: 'http://x.test/a.jpg' }, NOW).imageUrl).toBeDefined();
    expect(validateListingForm({ ...valid, imageUrl: 'javascript:alert(1)' }, NOW).imageUrl).toBeDefined();
    expect(validateListingForm({ ...valid, imageUrl: 'https://x.test/a.jpg' }, NOW)).toEqual({});
  });
});

describe('validateReservationQuantity', () => {
  it('checks format and remaining quantity', () => {
    expect(validateReservationQuantity('2', 5)).toBeNull();
    expect(validateReservationQuantity('', 5)).not.toBeNull();
    expect(validateReservationQuantity('0', 5)).not.toBeNull();
    expect(validateReservationQuantity('6', 5)).toMatch(/Only 5/);
  });
});
