/**
 * What a whole-term payment says on Stripe Checkout and on the confirmation page.
 *
 *   node scripts/test-term-checkout-summary.mjs
 */
import assert from 'node:assert/strict';
import { countChildren, termLineItem, termWhen, weeklyTimes } from '../lib/term-checkout-summary.ts';

let passed = 0;
const check = (name, run) => {
  run();
  passed++;
  console.log(`  ok  ${name}`);
};

/** `n` weekly sessions from a Singapore local date and time. */
const weekly = (date, time, n) => {
  const first = Date.parse(`${date}T${time}:00+08:00`);
  return Array.from({ length: n }, (_, i) => new Date(first + i * 7 * 864e5).toISOString());
};

check('one child in two groups (two enrolments) is one child', () => {
  const kids = countChildren([{ child_id: 'a' }, { child_id: 'a' }]);
  assert.equal(kids, 1);
  assert.equal(termLineItem('Swim · Term 1', kids, 20), 'Swim · Term 1 · whole term (20 sessions)');
});

check('two brothers in two groups are two children, not four', () => {
  const kids = countChildren([{ child_id: 'a' }, { child_id: 'a' }, { child_id: 'b' }, { child_id: 'b' }]);
  assert.equal(termLineItem('Swim · Term 1', kids, 40), 'Swim · Term 1 · whole term for 2 children');
});

check('an enrolment with no child still counts once', () => {
  assert.equal(countChildren([{ child_id: null }, {}]), 1);
});

check('the confirmation names every session of the term, per child', () => {
  const all = [...weekly('2027-01-04', '09:30', 10), ...weekly('2027-01-07', '13:30', 10)].sort();
  assert.match(termWhen(20, 1, all[0], all.at(-1)), /^20 sessions · Mon,? 4 Jan to Thu,? 11 Mar$/);
  assert.match(termWhen(40, 2, all[0], all.at(-1)), /^20 sessions · /);
  assert.match(termWhen(1, 1, all[0], all[0]), /^1 session · Mon,? 4 Jan$/);
});

check('the weekly days and times, Monday first, in Singapore time', () => {
  const all = [...weekly('2027-01-07', '13:30', 10), ...weekly('2027-01-04', '09:30', 10)];
  assert.match(weeklyTimes(all), /^Mondays 9:30\s?am, Thursdays 1:30\s?pm$/i);
});

check('an early class is not shifted to the day before', () => {
  assert.match(weeklyTimes(weekly('2027-01-04', '07:00', 3)), /^Mondays 7:00\s?am$/i);
});

check('dates with no weekly pattern say nothing rather than a long list', () => {
  const odd = Array.from({ length: 7 }, (_, i) => `2027-01-${String(4 + i).padStart(2, '0')}T02:00:00Z`);
  assert.equal(weeklyTimes(odd), '');
});

console.log(`\n${passed} passed`);
