import { fromLocalInputValue } from './time';

export const LIMITS = {
  titleMax: 100,
  descriptionMax: 1000,
  quantityMax: 1000,
} as const;

/** Form values as typed into the provider listing form. */
export interface ListingFormValues {
  title: string;
  description: string;
  quantityOffered: string;
  locationId: string;
  pickupStart: string; // datetime-local value
  pickupEnd: string; // datetime-local value
  imageUrl: string;
}

export type ListingFormErrors = Partial<Record<keyof ListingFormValues, string>>;

/**
 * Checks the listing form before it is sent (PRD section 8). The API repeats
 * these checks; this is only so people see problems straight away.
 * `reserved` is the number of portions already held, when editing.
 */
export function validateListingForm(
  v: ListingFormValues,
  now: number = Date.now(),
  reserved = 0,
): ListingFormErrors {
  const errors: ListingFormErrors = {};

  const title = v.title.trim();
  if (!title) errors.title = 'Enter a title.';
  else if (title.length > LIMITS.titleMax) errors.title = `Keep the title under ${LIMITS.titleMax} characters.`;

  if (v.description.trim().length > LIMITS.descriptionMax) {
    errors.description = `Keep the description under ${LIMITS.descriptionMax} characters.`;
  }

  const qtyText = v.quantityOffered.trim();
  const qty = Number(qtyText);
  if (!qtyText) errors.quantityOffered = 'Enter how many portions are available.';
  else if (!Number.isInteger(qty) || qty < 1) errors.quantityOffered = 'Use a whole number of 1 or more.';
  else if (qty > LIMITS.quantityMax) errors.quantityOffered = `Use ${LIMITS.quantityMax} or fewer.`;
  else if (qty < reserved) errors.quantityOffered = `${reserved} portions are already reserved, so the quantity can't be lower than that.`;

  if (!v.locationId) errors.locationId = 'Choose a pickup location.';

  const start = fromLocalInputValue(v.pickupStart);
  const end = fromLocalInputValue(v.pickupEnd);
  if (!start) errors.pickupStart = 'Choose when pickup starts.';
  if (!end) errors.pickupEnd = 'Choose the pickup deadline.';
  else if (Date.parse(end) <= now) errors.pickupEnd = 'The pickup deadline must be in the future.';
  else if (start && Date.parse(end) <= Date.parse(start)) errors.pickupEnd = 'The deadline must be after pickup starts.';

  const url = v.imageUrl.trim();
  if (url) {
    let ok = false;
    try {
      ok = new URL(url).protocol === 'https:';
    } catch {
      ok = false;
    }
    if (!ok) errors.imageUrl = 'Use a full https:// link, or leave this empty.';
  }

  return errors;
}

/** Returns an error message, or null when the requested quantity is fine. */
export function validateReservationQuantity(value: string, available: number): string | null {
  const text = value.trim();
  const qty = Number(text);
  if (!text) return 'Enter how many portions you want.';
  if (!Number.isInteger(qty) || qty < 1) return 'Use a whole number of 1 or more.';
  if (qty > available) return `Only ${available} portion${available === 1 ? '' : 's'} left.`;
  return null;
}
