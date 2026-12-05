import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type Listing, type ListingInput, type Location } from '../api';
import { useUser } from '../auth/UserContext';
import { EmptyState, ErrorState, Loading, Notice } from '../components/States';
import { fromLocalInputValue, toLocalInputValue } from '../lib/time';
import { errorMessage, useAsync } from '../lib/useAsync';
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

  const locations = useAsync(() => api.listLocations(), []);
  const existing = useAsync<Listing | null>(() => (id !== null ? api.getListing(id) : Promise.resolve(null)), [id]);

  if (existing.loading || locations.loading) return <Loading />;
  if (existing.error) return <ErrorState error={existing.error} onRetry={existing.reload} />;
  if (locations.error) return <ErrorState error={locations.error} onRetry={locations.reload} />;

  const listing = existing.data;
  if (listing) {
    if (user.role !== 'ADMIN' && listing.providerId !== user.id) {
      return <EmptyState title="You can only edit your own listings" />;
    }
    if (listing.status !== 'ACTIVE' && listing.status !== 'FULLY_RESERVED') {
      return (
        <EmptyState title="This listing can no longer be edited">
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

  const fieldProps = (field: TextField) => ({
    id: `f-${field}`,
    value: values[field],
    onChange: set(field),
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `e-${field}` : undefined,
  });
  const fieldError = (field: TextField) =>
    errors[field] && (
      <span id={`e-${field}`} className="field-error">
        {errors[field]}
      </span>
    );

  return (
    <section className="form-page">
      <Link to="/provider" className="back">
        ← My listings
      </Link>
      <h1>{editing ? 'Edit listing' : 'New listing'}</h1>

      {submitError && (
        <Notice kind="error" onDismiss={() => setSubmitError(null)}>
          {submitError}
        </Notice>
      )}

      <form className="card card-body form" onSubmit={submit} noValidate>
        <label className="field">
          Title <span className="req">required</span>
          <input type="text" maxLength={LIMITS.titleMax} placeholder="e.g. Vegetable biryani trays" {...fieldProps('title')} />
          {fieldError('title')}
        </label>

        <label className="field">
          Description
          <textarea rows={4} maxLength={LIMITS.descriptionMax} placeholder="What it is, how it's packed, and any allergens you know of" {...fieldProps('description')} />
          {fieldError('description')}
        </label>

        <div className="field-row">
          <label className="field">
            Portions offered <span className="req">required</span>
            <input type="number" inputMode="numeric" min={Math.max(1, reserved)} max={LIMITS.quantityMax} step={1} {...fieldProps('quantityOffered')} />
            {reserved > 0 && <span className="hint">{reserved} already reserved</span>}
            {fieldError('quantityOffered')}
          </label>

          <label className="field">
            Pickup location <span className="req">required</span>
            <select {...fieldProps('locationId')}>
              <option value="">Choose a location</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            {fieldError('locationId')}
          </label>
        </div>

        <div className="field-row">
          <label className="field">
            Pickup starts <span className="req">required</span>
            <input type="datetime-local" {...fieldProps('pickupStart')} />
            {fieldError('pickupStart')}
          </label>
          <label className="field">
            Pickup deadline <span className="req">required</span>
            <input type="datetime-local" {...fieldProps('pickupEnd')} />
            <span className="hint">The listing expires automatically at this time.</span>
            {fieldError('pickupEnd')}
          </label>
        </div>

        <label className="field">
          Photo link (optional)
          <input type="url" placeholder="https://…" {...fieldProps('imageUrl')} />
          {fieldError('imageUrl')}
        </label>

        <label className="check">
          <input
            type="checkbox"
            checked={values.allowCancellation}
            onChange={(e) => setValues((v) => ({ ...v, allowCancellation: e.target.checked }))}
          />
          <span>
            Let recipients cancel before the deadline
            <span className="hint"> Cancelled portions go back on offer.</span>
          </span>
        </label>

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
