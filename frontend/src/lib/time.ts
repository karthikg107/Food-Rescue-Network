// Timestamps travel as UTC ISO strings and are shown in the viewer's local
// time zone (PRD section 12).

const dateTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const timeOnly = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function formatDateTime(isoUtc: string): string {
  return dateTime.format(new Date(isoUtc));
}

/** "Mon, Dec 7, 2:00 PM – 4:30 PM", or two full dates when the days differ. */
export function formatWindow(startIso: string, endIso: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const sameDay = start.toDateString() === end.toDateString();
  return `${dateTime.format(start)} – ${sameDay ? timeOnly.format(end) : dateTime.format(end)}`;
}

/** "in 25 min", "in 3 h", "5 min ago". */
export function relativeToNow(isoUtc: string, now = Date.now()): string {
  const diffMin = Math.round((Date.parse(isoUtc) - now) / 60_000);
  const abs = Math.abs(diffMin);
  const text = abs < 60 ? `${abs} min` : abs < 48 * 60 ? `${Math.round(abs / 60)} h` : `${Math.round(abs / 1440)} days`;
  return diffMin >= 0 ? `in ${text}` : `${text} ago`;
}

/** UTC ISO -> value for <input type="datetime-local"> in local time. */
export function toLocalInputValue(isoUtc: string): string {
  const d = new Date(isoUtc);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Value from <input type="datetime-local"> (local time) -> UTC ISO, or null if empty/invalid. */
export function fromLocalInputValue(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
