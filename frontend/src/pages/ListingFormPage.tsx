import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type Listing, type ListingInput, type Location } from '../api';
import { useUser } from '../auth/UserContext';
import { Field } from '../components/Field';
import { EmptyState, ErrorState, Loading, Notice } from '../components/States';
import { fromLocalInputValue, toLocalInputValue } from '../lib/time';
import { errorMessage, useAsync } from '../lib/useAsync';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  LIMITS,
  validateListingForm,
  type ListingFormErrors,
  type ListingFormValues,
  type TextField,
} from '../lib/validation';

/** New listings start at the provider's own cafeteria, if they have one. */
function defaultValues(defaultLocationId: number | null): ListingFormValues {
  const start = new Date();
  start.setMinutes(Math.ceil(start.getMinutes() / 15) * 15, 0, 0);
  const end = new Date(start.getTime() + 2 * 60 * 60_000);
  return {
    title: '',
    description: '',
    quantityOffered: '',
    locationId: defaultLocationId === null ? '' : String(defaultLocationId),
    pickupStart: toLocalInputValue(start.toISOString()),
    pickupEnd: toLocalInputValue(end.toISOString()),
    imageUrl: '',
    allowCancellation: true,
  };
}

function valuesFrom(l: Listing): ListingFormValues {
  return {
    title: l.title,
    description: l.description,
    quantityOffered: String(l.quantityOffered),
    locationId: String(l.locationId),
    pickupStart: toLocalInputValue(l.pickupStart),
    pickupEnd: toLocalInputValue(l.pickupEnd),
    imageUrl: l.imageUrl ?? '',
    allowCancellation: l.allowCancellation,
  };
}

function toInput(v: ListingFormValues): ListingInput {
  return {
    title: v.title.trim(),
    description: v.description.trim(),
    quantityOffered: Number(v.quantityOffered),
    locationId: Number(v.locationId),
    pickupStart: fromLocalInputValue(v.pickupStart)!,
    pickupEnd: fromLocalInputValue(v.pickupEnd)!,
    imageUrl: v.imageUrl.trim() || null,
    allowCancellation: v.allowCancellation,
  };
}

/** Loads what the form needs, then hands it to the form as starting values. */
export function ListingFormPage() {
  const param = useParams().id;
  const id = param === undefined ? null : Number(param);
  const { user } = useUser();
  useDocumentTitle(id === null ? 'New listing' : 'Edit listing');

  const locations = useAsync(() => api.listLocations(), []);
  const existing = useAsync<Listing | null>(() => (id !== null ? api.getListing(id) : Promise.resolve(null)), [id]);

  if (existing.loading || locations.loading) return <Loading />;
  if (existing.error) return <ErrorState error={existing.error} onRetry={existing.reload} />;
  if (locations.error) return <ErrorState error={locations.error} onRetry={locations.reload} />;

  const listing = existing.data;
  if (listing) {
    if (user.role !== 'ADMIN' && listing.providerId !== user.id) {
      return <EmptyState title="You can only edit your own listings" pageHeading />;
    }
    if (listing.status !== 'ACTIVE' && listing.status !== 'FULLY_RESERVED') {
      return (
        <EmptyState title="This listing can no longer be edited" pageHeading>
          <p>
            It is {listing.status.toLowerCase().replace('_', ' ')}. <Link to="/provider">Back to my listings</Link>
          </p>
        </EmptyState>
      );
    }
  }
  return <ListingForm listing={listing} locations={locations.data ?? []} />;
}

function ListingForm({ listing, locations }: { listing: Listing | null; locations: Location[] }) {
  const editing = listing !== null;
  const navigate = useNavigate();
  const { user } = useUser();
  const [values, setValues] = useState<ListingFormValues>(() =>
    listing ? valuesFrom(listing) : defaultValues(user.locationId),
  );
  const [errors, setErrors] = useState<ListingFormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const reserved = listing ? listing.quantityOffered - listing.quantityAvailable : 0;

  const set = (field: TextField) => (
    e: { target: { value: string } },
  ) => {
    setValues((v) => ({ ...v, [field]: e.target.value }));
    setErrors((errs) => ({ ...errs, [field]: undefined }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    const found = validateListingForm(values, Date.now(), reserved);
    setErrors(found);
    const firstBad = Object.keys(found)[0];
    if (firstBad) {
      document.getElementById(`f-${firstBad}`)?.focus();
      return;
    }

    setSaving(true);
    try {
      const saved = listing
        ? await api.updateListing(listing.id, toInput(values))
        : await api.createListing(toInput(values));
      navigate('/provider', {
        state: { flash: listing ? `Saved changes to “${saved.title}”.` : `Published “${saved.title}”. It now appears in Browse food.` },
      });
    } catch (err) {
      setSubmitError(errorMessage(err));
      setSaving(false);
    }
  }

  const bind = (field: TextField) => ({ value: values[field], onChange: set(field) });
  const fieldBase = (field: TextField) => ({ id: `f-${field}`, error: errors[field] });

  return (
    <section className="form-page">
      <Link to="/provider" className="back">
        <span aria-hidden="true">← </span>My listings
      </Link>
      <h1>{editing ? 'Edit listing' : 'New listing'}</h1>

      {submitError && (
        <Notice kind="error" onDismiss={() => setSubmitError(null)} focusOnShow>
          {submitError}
        </Notice>
      )}

      <form className="card card-body form" onSubmit={submit} noValidate>
        <Field {...fieldBase('title')} label="Title" required>
          {(c) => <input {...c} {...bind('title')} type="text" maxLength={LIMITS.titleMax} placeholder="e.g. Vegetable biryani trays" />}
        </Field>

        <Field {...fieldBase('description')} label="Description" hint="What it is, how it's packed, and any allergens you know of.">
          {(c) => <textarea {...c} {...bind('description')} rows={4} maxLength={LIMITS.descriptionMax} />}
        </Field>

        <div className="field-row">
          <Field
            {...fieldBase('quantityOffered')}
            label="Portions offered"
            required
            hint={reserved > 0 ? `${reserved} already reserved` : undefined}
          >
            {(c) => (
              <input {...c} {...bind('quantityOffered')} type="number" inputMode="numeric" min={Math.max(1, reserved)} max={LIMITS.quantityMax} step={1} />
            )}
          </Field>

          <Field {...fieldBase('locationId')} label="Pickup location" required>
            {(c) => (
              <select {...c} {...bind('locationId')}>
                <option value="">Choose a location</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>

        <div className="field-row">
          <Field {...fieldBase('pickupStart')} label="Pickup starts" required>
            {(c) => <input {...c} {...bind('pickupStart')} type="datetime-local" />}
          </Field>
          <Field
            {...fieldBase('pickupEnd')}
            label="Pickup deadline"
            required
            hint="The listing expires automatically at this time."
          >
            {(c) => <input {...c} {...bind('pickupEnd')} type="datetime-local" />}
          </Field>
        </div>

        <Field {...fieldBase('imageUrl')} label="Photo link (optional)" hint="A full https:// link.">
          {(c) => <input {...c} {...bind('imageUrl')} type="url" />}
        </Field>

        <div className="check">
          <input
            id="f-allowCancellation"
            type="checkbox"
            aria-describedby="f-allowCancellation-hint"
            checked={values.allowCancellation}
            onChange={(e) => setValues((v) => ({ ...v, allowCancellation: e.target.checked }))}
          />
          <div>
            <label htmlFor="f-allowCancellation">Let recipients cancel before the deadline</label>
            <span id="f-allowCancellation-hint" className="hint">
              Cancelled portions go back on offer.
            </span>
          </div>
        </div>

        <div className="row-actions">
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Publish listing'}
          </button>
          <Link to="/provider" className="btn btn-quiet">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}
