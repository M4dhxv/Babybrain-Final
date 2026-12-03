/**
 * The seat list a term checkout carries in Stripe metadata, run without Stripe or a database:
 *
 *   node scripts/test-term-checkout-seats.mjs
 */
import { randomUUID } from 'node:crypto';
import { termSeatMetadata, chargedSeatIds, MAX_TERM_CHECKOUT_SEATS } from '../lib/term-checkout-seats.ts';

let pass = 0, fail = 0;
const t = (name, cond, detail = '') => { if (cond) { pass++; console.log(`PASS  ${name}`); } else { fail++; console.log(`FAIL  ${name} ${detail}`); } };
const ids = (n) => Array.from({ length: n }, () => randomUUID());
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

for (const n of [1, 22, 23, 200, 800, MAX_TERM_CHECKOUT_SEATS]) {
  const list = ids(n);
  const meta = termSeatMetadata(list);
  t(`${n} seats come back as they went in`, same(chargedSeatIds(meta), list));
  t(`${n} seats fit Stripe's limits`, Object.keys(meta).length <= 40 && Object.values(meta).every((v) => v.length <= 500));
}
let threw = false;
try { termSeatMetadata(ids(MAX_TERM_CHECKOUT_SEATS + 1)); } catch { threw = true; }
t('too many seats is refused, never cut short', threw);

const two = ids(2);
t('an ordinary booking still reads seat_ids', same(chargedSeatIds({ seat_ids: two.join(',') }), two));
t('a session that lists nothing gives nothing (callers use the group)', chargedSeatIds({ booking_group_id: two[0] }).length === 0);
t('no metadata at all is safe', chargedSeatIds(null).length === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
