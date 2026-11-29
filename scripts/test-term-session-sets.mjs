/**
 * A term's sessions past the booking page's 40 days must be pickable, and an archived term's
 * sessions must not be offered.
 *
 *   node scripts/test-term-session-sets.mjs
 */
import assert from 'node:assert/strict';
import { termSessionSets, withTermSessions } from '../frontends/parent/src/lib/termSessionSets.ts';

let passed = 0;
const check = (name, run) => {
  run();
  passed++;
  console.log(`  ok  ${name}`);
};

const tagged = (id, slot) => ({ id, term_slot_id: slot });
const session = (id, day, capacity = 5) => ({ id, starts_at: `2027-01-${String(day).padStart(2, '0')}T01:00:00Z`, capacity });
const ids = (list) => list.map((s) => s.id);

const published = [tagged('t1', 'live'), tagged('t2', 'live')];
const upcoming = [tagged('t1', 'live'), tagged('t2', 'live'), tagged('old1', 'archived')];

check('an archived term’s upcoming session is closed, and is not an ordinary session either', () => {
  const sets = termSessionSets(published, upcoming, new Set(['live']));
  assert.deepEqual([...sets.closedSessionIds], ['old1']);
  assert.ok(sets.termSessionIds.has('old1'));
});

check('with every term archived, all its sessions are closed', () => {
  const sets = termSessionSets([], upcoming, new Set());
  assert.deepEqual([...sets.closedSessionIds], ['t1', 't2', 'old1']);
});

check('a session later than the page loaded is added, in date order', () => {
  const loaded = [session('t1', 2), session('plain', 9)];
  const out = withTermSessions(loaded, [session('t1', 2), session('t2', 5)], new Set());
  assert.deepEqual(ids(out), ['t1', 't2', 'plain']);
});

check('a session the page loaded keeps the page’s own places', () => {
  const out = withTermSessions([session('t1', 2, 1)], [session('t1', 2, 8)], new Set());
  assert.equal(out.length, 1);
  assert.equal(out[0].capacity, 1);
});

check('closed sessions are dropped, ordinary ones stay', () => {
  const out = withTermSessions([session('old1', 3), session('plain', 4)], [], new Set(['old1']));
  assert.deepEqual(ids(out), ['plain']);
});

check('with no term rows and nothing closed, the page’s list is returned unchanged', () => {
  const loaded = [session('plain', 4)];
  assert.equal(withTermSessions(loaded, [], new Set()), loaded);
});

console.log(`\n${passed} checks passed`);
