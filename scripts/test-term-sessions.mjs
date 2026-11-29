/**
 * The family's session total must survive Simple/Flexible and group changes in the vendor's term form.
 *
 *   node scripts/test-term-sessions.mjs
 */
import assert from 'node:assert/strict';
import { familyLanes, keepFamilyTotal, sessionsPerSlot } from '../frontends/vendor/src/lib/termSessions.ts';

const MAX = 200;
let passed = 0;
const check = (name, run) => {
  run();
  passed++;
  console.log(`  ok  ${name}`);
};

const term = (slotMode, groups, counts) => ({
  slotMode,
  groups: Array.from({ length: groups }, (_, i) => ({ id: `g${i}` })),
  slots: counts.map((count) => ({ count })),
});
const perFamily = (t) => familyLanes(t) * t.slots[0].count;

check('the 2 Nov path: 20 typed in Simple, then Flexible, then a second group = 20, not 40', () => {
  const simple = term('simple', 1, [20]);
  const flexible = term('flexible', 1, [20]);
  const a = keepFamilyTotal(simple, flexible, 20, MAX);
  const twoGroups = term('flexible', 2, [20, 20]);
  const b = keepFamilyTotal(a.term, twoGroups, a.wanted, MAX);
  assert.deepEqual(b.term.slots.map((s) => s.count), [10, 10]);
  assert.equal(perFamily(b.term), 20);
});

check('removing a group, or going back to Simple, gives the one slot the whole total', () => {
  const two = term('flexible', 2, [10, 10]);
  assert.equal(perFamily(keepFamilyTotal(two, term('flexible', 1, [10]), null, MAX).term), 20);
  assert.equal(perFamily(keepFamilyTotal(two, term('simple', 1, [10, 10]), null, MAX).term), 20);
});

check('an uneven split does not drift: 20 over 3 groups, back to 2, is 20 again', () => {
  const a = keepFamilyTotal(term('flexible', 2, [10, 10]), term('flexible', 3, [10, 10, 10]), 20, MAX);
  assert.deepEqual(a.term.slots.map((s) => s.count), [7, 7, 7]);
  const b = keepFamilyTotal(a.term, term('flexible', 2, [7, 7]), a.wanted, MAX);
  assert.deepEqual(b.term.slots.map((s) => s.count), [10, 10]);
  assert.equal(b.wanted, 20);
});

check('a total the slots no longer match (changed by hand) is ignored', () => {
  const r = keepFamilyTotal(term('flexible', 2, [6, 6]), term('flexible', 3, [6, 6, 6]), 20, MAX);
  assert.equal(r.wanted, 12);
  assert.deepEqual(r.term.slots.map((s) => s.count), [4, 4, 4]);
});

check('slots set by weeks are left alone', () => {
  const after = term('flexible', 2, [null, null]);
  assert.equal(keepFamilyTotal(term('simple', 1, [null]), after, null, MAX).term, after);
  const grown = term('flexible', 2, [null, null]);
  assert.equal(keepFamilyTotal(term('flexible', 1, [null]), grown, 20, MAX).term, grown);
});

check('slots with different counts are left alone', () => {
  const after = term('flexible', 3, [10, 8, 8]);
  assert.equal(keepFamilyTotal(term('flexible', 2, [10, 8]), after, null, MAX).term, after);
});

check('no change in slots per family, no change in counts', () => {
  const after = term('flexible', 2, [10, 10, 10]);
  const r = keepFamilyTotal(term('flexible', 2, [10, 10]), after, 20, MAX);
  assert.equal(r.term, after);
  assert.equal(r.wanted, 20);
});

check('a slot always keeps at least one session and never more than the maximum', () => {
  assert.equal(sessionsPerSlot(1, 3, MAX), 1);
  assert.equal(sessionsPerSlot(500, 1, MAX), MAX);
});

console.log(`\n${passed} passed`);
