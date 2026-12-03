/**
 * What saving a PUBLISHED term writes to one of its slots. Days, times and venue go through
 * edit_published_term (00283) instead, and the group is fixed;
 * everything else the form lets a vendor change must be written. Pure, so
 * scripts/test-term-slot-update.mjs can run it.
 */

type Row = Record<string, unknown>;

/** Always written (as the slot's own values, so a slot never silently follows a term-wide setting). */
const OFFERS = ['offer_term', 'offer_single', 'offer_trial', 'offer_package', 'single_price_cents', 'trial_price_cents'] as const;

/** Written only when changed. */
const NUMBERS = ['capacity', 'single_cap', 'price_cents'] as const;

/** Written together, and only when one changed: the database copies a slot's policy onto every
 *  upcoming session (00275), which would undo a policy set on one session from the schedule. */
const POLICY = [
  'allow_cancellation', 'cancellation_cutoff_hours', 'cancellation_refund_mode',
  'allow_rescheduling', 'reschedule_cutoff_hours', 'booking_cutoff_minutes',
] as const;

export function publishedSlotUpdate(was: Row, now: Row): Row {
  const changed = (k: string) => (was[k] ?? null) !== (now[k] ?? null);
  const keys: string[] = [...OFFERS, ...NUMBERS.filter(changed), ...(POLICY.some(changed) ? POLICY : [])];
  return Object.fromEntries(keys.map((k) => [k, now[k] ?? null]));
}
