/**
 * Editing a published term must keep what the vendor changed (offers, single and trial price,
 * booking policy), without overwriting per-session settings that were not changed.
 *
 *   node scripts/test-term-slot-update.mjs
 */
import assert from 'node:assert/strict';
import { publishedSlotUpdate } from '../frontends/vendor/src/lib/termSlotUpdate.ts';

let passed = 0;
const check = (name, run) => {
  run();
  passed++;
  console.log(`  ok  ${name}`);
};

const base = {
  id: 's', term_id: 't', group_id: 'g', position: 0, location_id: null, pattern: { days: [1] },
  capacity: 8, single_cap: null, price_cents: null,
  offer_term: true, offer_single: false, offer_trial: false, offer_package: true,
  single_price_cents: 3000, trial_price_cents: 1500,
  allow_cancellation: null, cancellation_cutoff_hours: null, cancellation_refund_mode: null,
  allow_rescheduling: null, reschedule_cutoff_hours: null, booking_cutoff_minutes: null,
};

check('switching single sessions on and changing both prices is written', () => {
  const u = publishedSlotUpdate(base, { ...base, offer_single: true, single_price_cents: 3500, trial_price_cents: 2000 });
  assert.equal(u.offer_single, true);
  assert.equal(u.single_price_cents, 3500);
  assert.equal(u.trial_price_cents, 2000);
});

check('fixed things are never written', () => {
  const u = publishedSlotUpdate(base, { ...base, pattern: { days: [2] }, location_id: 'x', group_id: 'y' });
  for (const k of ['id', 'term_id', 'group_id', 'position', 'location_id', 'pattern']) assert.ok(!(k in u), k);
});

check('an unchanged policy and unchanged seats are left alone', () => {
  const u = publishedSlotUpdate(base, { ...base, offer_trial: true });
  assert.ok(!('allow_cancellation' in u));
  assert.ok(!('booking_cutoff_minutes' in u));
  assert.ok(!('capacity' in u));
});

check('one policy change writes the whole policy', () => {
  const u = publishedSlotUpdate(base, { ...base, allow_cancellation: false });
  assert.equal(u.allow_cancellation, false);
  assert.equal(u.allow_rescheduling, null);
  assert.ok('booking_cutoff_minutes' in u);
});

check('going back to the activity’s policy writes nulls', () => {
  const own = { ...base, allow_cancellation: true, booking_cutoff_minutes: 60 };
  const u = publishedSlotUpdate(own, base);
  assert.equal(u.allow_cancellation, null);
  assert.equal(u.booking_cutoff_minutes, null);
});

check('changed seats, single cap and slot price are written, including back to none', () => {
  const u = publishedSlotUpdate({ ...base, single_cap: 2, price_cents: 20000 }, { ...base, capacity: 10 });
  assert.equal(u.capacity, 10);
  assert.equal(u.single_cap, null);
  assert.equal(u.price_cents, null);
});

console.log(`\n${passed} checks passed`);
