/**
 * Behaviour tests for 00300_parent_bookings_pack_dates_curated_email.sql, on PGlite loaded with the live schema
 * (scripts/lib/prod-schema-pglite.mjs: catalog reads only, no data copied, nothing written to a real database).
 *
 *   node supabase/tests/00300_parent_bookings_pack_dates_curated_email.test.mjs
 *
 * Run from the repo root (reads SUPABASE_DB_URL from .env.local for the schema; BB_ENV_FILE from a worktree).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prodSchemaDb } from '../../scripts/lib/prod-schema-pglite.mjs';

const mig = (n) => readFileSync(fileURLToPath(new URL(`../migrations/${n}`, import.meta.url)), 'utf8');
const { db, skipped } = await prodSchemaDb();
console.log('schema statements skipped', skipped);
// Production is at 00297: 00298 and 00299 go on before 00300.
await db.exec(mig('00298_activity_trials_and_capacity_link.sql'));
await db.exec(mig('00299_hide_activities_with_only_closed_dates.sql'));
const MIG = mig('00300_parent_bookings_pack_dates_curated_email.sql');

let pass = 0, fail = 0;
const as = async (uid, role = 'authenticated') => db.query(`select set_config('test.uid',$1,false), set_config('test.role',$2,false)`, [uid ?? '', role]);
const q = async (sql, p) => (await db.query(sql, p)).rows;
const svc = async (sql, p) => { await as('', 'service_role'); return q(sql, p); };
async function ok(name, fn) { try { const v = await fn(); console.log('PASS', name, v ?? ''); pass++; } catch (e) { console.log('FAIL', name, '->', e.message); fail++; } }
async function rejects(name, fn, m) { try { await fn(); console.log('FAIL', name, '-> did not raise'); fail++; } catch (e) { if (m && !e.message.includes(m)) { console.log('FAIL', name, '-> wrong error', e.message); fail++; } else { console.log('PASS', name, '->', e.message); pass++; } } }
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); return JSON.stringify(a); };

await as('', 'service_role');
await q(`insert into public.activity_categories (id, slug, name) values (105,'early-learning','Early Learning'), (106,'music','Music') on conflict do nothing`);
await db.exec(MIG);
await db.exec(MIG); // idempotent
await ok('Early Learning is called Playgroup, others unchanged', async () => eq((await q(`select slug, name from public.activity_categories where slug in ('early-learning','music') order by slug`)), [{ slug: 'early-learning', name: 'Playgroup' }, { slug: 'music', name: 'Music' }]));

const V = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222', X = '33333333-3333-3333-3333-333333333333';
const kid = (n) => `44444444-4444-4444-4444-4444444444${String(n).padStart(2, '0')}`;
await db.exec(`
insert into auth.users (id, email) values ('${V}','v@x.test'), ('${P}','p@x.test'), ('${X}','x@x.test');
insert into public.parent_profiles (id, email, full_name) values ('${P}','p@x.test','Pat Parent'), ('${X}','x@x.test','Xen Parent');`);
for (let i = 1; i <= 20; i++) await q(`insert into public.children (id, parent_id, name, date_of_birth) values ($1,$2,$3,'2024-01-01')`, [kid(i), i > 15 ? X : P, `Kid ${i}`]);
const provider = async (name) => (await svc(`insert into public.providers (business_name, owner_id, status) values ($1,'${V}','active') returning id`, [name]))[0].id;
const PR = await provider('Test Co'), OTHER = await provider('Other Co');
await q(`insert into public.provider_members (provider_id, user_id, role, status) values ($1,$2,'owner','active') on conflict do nothing`, [PR, V]);
const activity = async (slug, set = '') => {
  const id = (await svc(`insert into public.activities (slug, title, category_id, provider_id, price, is_published, allow_cancellation, cancellation_cutoff_hours, cancellation_refund_mode)
    values ($1,$1,(select id from public.activity_categories where slug='music'),$2,30,true,true,24,'refund') returning id`, [slug, PR]))[0].id;
  if (set) await svc(`update public.activities set ${set} where id = $1`, [id]);
  return id;
};
const session = async (a, hours, { price = null, capacity = 8, set = '' } = {}) => {
  const id = (await svc(`insert into public.activity_sessions (activity_id, starts_at, ends_at, capacity, price) values ($1, now() + make_interval(hours => $2), now() + make_interval(hours => $2, mins => 45), $3, $4) returning id`, [a, hours, capacity, price]))[0].id;
  if (set) await svc(`update public.activity_sessions set ${set} where id=$1`, [id]);
  return id;
};
const add = async (s, { who = P, child = kid(1), paid = true, pr = PR } = {}) => (await svc(`select * from public.vendor_add_parent_booking($1,$2,$3,$4,$5)`, [pr, s, who, child, paid]))[0];
const row = async (id) => (await svc(`select status, payment_status, amount::float amount, waitlist_pay_invited inv, term_booking_kind kind from public.bookings where id=$1`, [id]))[0];
const notes = async (type, booking) => (await svc(`select user_id, body, data from public.notifications where type=$1 and data->>'booking_id'=$2::text`, [type, booking]));
const cap = async (s) => (await svc(`select capacity from public.activity_sessions where id=$1`, [s]))[0].capacity;

// ---- Vendor adds a parent
const A = await activity('class'), S1 = await session(A, 72), S2 = await session(A, 96, { price: 45 });
let b1;
await ok('paid outside: confirmed, at the session price, with no card payment on it', async () => { const r = await add(S1); b1 = r.booking_id; return eq([r.status, r.capacity_increased, await row(b1)], ['confirmed', false, { status: 'confirmed', payment_status: 'paid', amount: 30, inv: false, kind: null }]); });
await ok('the parent gets the usual confirmation', async () => eq((await notes('booking_confirmed', b1)).map((n) => n.user_id), [P]));
await rejects('the same child twice is refused', () => add(S1), 'already have a place');
await ok('another child of theirs is fine', async () => eq((await add(S1, { child: kid(2) })).status, 'confirmed'));
await ok("a session's own price is used", async () => eq((await row((await add(S2)).booking_id)).amount, 45));
await ok('cancelling it gives back its value as make-up credit', async () => {
  await as(P); await q(`select public.cancel_booking($1)`, [b1]);
  return eq(await svc(`select amount_cents from public.make_up_tokens where origin_booking_id=$1`, [b1]), [{ amount_cents: 3000 }]);
});
await rejects("someone else's child is refused", () => add(S1, { child: kid(18) }), 'not on this parent');
await rejects("another business's session is refused", () => add(S1, { pr: OTHER, child: kid(3) }), "isn't one of your classes");
await rejects('a session that has started is refused', async () => add(await session(A, -1), { child: kid(3) }), 'already started');
await rejects('a cancelled session is refused', async () => add(await session(A, 50, { set: "status='cancelled'" }), { child: kid(3) }), 'cancelled');
await rejects('an appointment is refused', async () => { const w = await activity('appt', "wix_service_type='APPOINTMENT'"); await add(await session(w, 50)); }, 'booked through Wix');
await ok('a parent with no child on their profile can be booked', async () => eq((await add(S1, { child: null })).status, 'confirmed'));

const FULL = await session(A, 80, { capacity: 1 });
await ok('full session, paid: one more place is made and the waitlist is not offered it', async () => {
  await add(FULL, { child: kid(4) });
  await svc(`insert into public.bookings (user_id, session_id, child_id) values ($1,$2,$3)`, [X, FULL, kid(16)]);
  const r = await add(FULL, { child: kid(5) });
  const offered = await svc(`select 1 from public.notifications where type='waitlist_available' and data->>'session_id'=$1::text`, [FULL]);
  return eq([r.status, r.capacity_increased, await cap(FULL), offered.length], ['confirmed', true, 2, 0]);
});
await rejects('full Wix class, paid: refused, Wix owns its capacity', async () => { const w = await activity('wixclass', "wix_service_type='CLASS', wix_service_id='x'"); const s = await session(w, 50, { capacity: 1 }); await add(s, { child: kid(4) }); await add(s, { child: kid(5) }); }, 'managed on Wix');

let inv;
const S3 = await session(A, 100, { capacity: 1 });
await ok('ask to pay: invited, no seat used, only the parent is told', async () => {
  const r = await add(S3, { child: kid(6), paid: false }); inv = r.booking_id;
  const n = await notes('booking_payment_request', inv);
  return eq([r.status, await row(inv), n.length, n[0].user_id === P, n[0].data.amount, n[0].data.child_name, (await notes('provider_waitlist_joined', inv)).length, (await notes('booking_confirmed', inv)).length],
    ['invited', { status: 'waitlisted', payment_status: 'none', amount: null, inv: true, kind: null }, 1, true, '30.00', 'Kid 6', 0, 0]);
});
await ok('they can pay even once the session has filled up', async () => {
  await add(S3, { child: kid(7) });
  await svc(`select public.claim_waitlist_seats(array[$1]::uuid[])`, [inv]);
  await svc(`update public.bookings set status='confirmed', payment_status='paid', amount=30 where id=$1`, [inv]);
  return eq([(await row(inv)).status, await cap(S3)], ['confirmed', 2]);
});
await ok('asking a family already on the waitlist invites the place they have', async () => {
  const s = await session(A, 110, { capacity: 1 }); await add(s, { child: kid(8) });
  const w = (await svc(`insert into public.bookings (user_id, session_id, child_id) values ($1,$2,$3) returning id, status`, [P, s, kid(9)]))[0];
  const told = (await notes('provider_waitlist_joined', w.id)).length;
  const r = await add(s, { child: kid(9), paid: false });
  return eq([w.status, told, r.booking_id === w.id, (await row(w.id)).inv], ['waitlisted', 1, true, true]);
});
await ok('booking a waiting family as paid closes their waitlist place', async () => {
  const s = await session(A, 111, { capacity: 1 }); await add(s, { child: kid(8) });
  const w = (await svc(`insert into public.bookings (user_id, session_id, child_id) values ($1,$2,$3) returning id`, [P, s, kid(9)]))[0];
  const r = await add(s, { child: kid(9) });
  return eq([r.status, (await row(w.id)).status], ['confirmed', 'cancelled']);
});
await ok('a free session is booked either way', async () => { const f = await activity('free', 'price=0'); const r = await add(await session(f, 60), { paid: false }); return eq([r.status, (await row(r.booking_id)).payment_status], ['confirmed', 'none']); });

// ---- A date of a term
const T = await activity('term');
const term = async (singles) => {
  const t = (await svc(`insert into public.terms (activity_id, provider_id, name, price_cents, allow_singles, single_price_cents) values ($1,$2,'T',10000,$3,2200) returning id`, [T, PR, singles]))[0].id;
  const sl = (await svc(`insert into public.term_slots (term_id, capacity, pattern) values ($1, 8, $2) returning id`, [t, JSON.stringify({ days: [1], time: '10:00', duration: 45, start: '2027-01-04', weeks: 4 })]))[0].id;
  await svc(`update public.terms set status='published' where id=$1`, [t]);
  const s = await session(T, singles ? 60 : 64); await svc(`update public.activity_sessions set term_slot_id=$2 where id=$1`, [s, sl]); return s;
};
let TS, TN;
try { TS = await term(true); TN = await term(false); } catch (e) { console.log('FAIL term fixture ->', e.message); fail++; }
if (TS) {
  await ok('one date of a term is a single, at the term single price', async () => { const r = await row((await add(TS)).booking_id); return eq([r.status, r.amount, r.kind], ['confirmed', 22, 'single']); });
  await ok('and can be asked to pay', async () => { const r = await add(TS, { child: kid(2), paid: false }); const x = await row(r.booking_id); return eq([r.status, x.kind, x.inv], ['invited', 'single', true]); });
  await ok('and can pay once that date is full', async () => {
    const r = await add(TS, { child: kid(3), paid: false });
    await svc(`update public.activity_sessions set capacity = 1 where id=$1`, [TS]);
    await svc(`select public.claim_term_waitlist_seats(array[$1]::uuid[])`, [r.booking_id]);
    return eq((await row(r.booking_id)).status, 'pending');
  });
  await rejects('not where singles are not offered', () => add(TN, { paid: false }), "aren't offered");
}

// ---- Several dates with a new pack
const pack = async (set = '') => { const id = (await svc(`insert into public.packages (provider_id, name, credits, price_cents, active) values ($1,'Pack',4,10000,true) returning id`, [PR]))[0].id; if (set) await svc(`update public.packages set ${set} where id=$1`, [id]); return id; };
const buy = async (pk, s, child, qty = 1) => (await svc(`select * from public.purchase_package_and_book($1,$2,$3,$4,$5,$6)`, [P, pk, `pi_${Math.random()}`, s, child, qty]))[0].purchase_id;
const more = async (pur, ids, child, qty = 1, names = []) => (await svc(`select * from public.book_pack_sessions($1,$2,$3,$4,'{}',null,null,$5)`, [pur, ids, child, qty, names])).map((r) => [ids.indexOf(r.session_id), r.booked, r.waitlisted]);
const left = async (pur) => (await svc(`select credits_remaining c, status from public.package_purchases where id=$1`, [pur]))[0];
const D = []; for (const h of [30, 198, 366, 534, 702]) D.push(await session(A, h));
let pur;
await ok('the extra dates are booked, one credit each', async () => { pur = await buy(await pack(), D[0], kid(10)); const r = await more(pur, [D[1], D[2]], kid(10)); return eq([r, await left(pur)], [[[0, 1, 0], [1, 1, 0]], { c: 1, status: 'active' }]); });
await ok('running it again books nothing more', async () => eq([await more(pur, [D[1], D[2]], kid(10)), await left(pur)], [[], { c: 1, status: 'active' }]));
await ok('nor does it bring back one they cancelled', async () => {
  const id = (await svc(`select id from public.bookings where session_id=$1 and package_purchase_id=$2`, [D[1], pur]))[0].id;
  await as(P); await q(`select public.cancel_booking($1)`, [id]);
  return eq([await more(pur, [D[1]], kid(10)), (await left(pur)).c], [[], 2]);
});
await ok('it stops when the credits run out', async () => { const r = await more(pur, [D[2], D[3], D[4], D[0], S1], kid(11)); return eq([r.length, await left(pur)], [2, { c: 0, status: 'used' }]); });
await ok('a party of two uses two credits a date, with the names', async () => {
  const p2 = await buy(await pack(), D[0], kid(12), 2), r = await more(p2, [D[1], D[2]], kid(12), 2, ['Ann']);
  const names = await svc(`select guest_name from public.bookings where package_purchase_id=$1 and session_id=$2 and guest_name is not null`, [p2, D[1]]);
  return eq([r, await left(p2), names], [[[0, 2, 0]], { c: 0, status: 'used' }, [{ guest_name: 'Ann' }]]);
});
await ok('a date that filled up waits and uses no credit', async () => {
  const full = await session(A, 220, { capacity: 1 }); await add(full, { who: X, child: kid(16) });
  const p3 = await buy(await pack(), D[0], kid(13));
  return eq([await more(p3, [full], kid(13)), (await left(p3)).c], [[[0, 0, 1]], 3]);
});
await ok('paused, cancelled, closed, another class or past the expiry: skipped, credits kept', async () => {
  const B = await activity('otherclass');
  const ids = [await session(A, 200, { set: 'bookings_paused=true' }), await session(A, 201, { set: "status='cancelled'" }), await session(A, 1, { set: 'booking_cutoff_minutes=600' }), await session(B, 200), await session(A, 24 * 40)];
  const p4 = await buy(await pack(`activity_ids=array['${A}']::uuid[], validity_days=30`), D[0], kid(14));
  return eq([await more(p4, ids, kid(14)), (await left(p4)).c], [[], 3]);
});

// ---- Curated activities email
await ok('only bookable classes 24 hours to 7 days away are suggested', async () => {
  await svc(`insert into public.user_preferences (user_id, preferred_regions) values ($1,'{}') on conflict (user_id) do update set preferred_regions='{}'`, [X]);
  const make = async (slug, hours, o = {}, set = '') => { const a = await activity(slug, set); await session(a, hours, o); await svc(`insert into public.user_recommendations (user_id, child_id, activity_id, score) values ($1,$2,$3,1)`, [X, kid(16), a]); };
  await make('soon', 1); await make('tomorrow', 23); await make('good', 25); await make('far', 24 * 8);
  await make('gone', 30, { set: "status='cancelled'" }); await make('paused', 30, {}, 'bookings_paused=true'); await make('closed', 30, { set: 'booking_cutoff_minutes=2880' });
  const r = (await svc(`select public.suggested_activities_for_parent($1) j`, [X]))[0].j;
  return eq(r.map((x) => x.url), ['/activity?slug=good']);
});

await ok('none of these can be called by the public or a signed-in user', async () => eq(await q(`select p.proname, has_function_privilege('anon',p.oid,'execute') anon, has_function_privilege('authenticated',p.oid,'execute') auth from pg_proc p where proname in ('vendor_add_parent_booking','book_pack_sessions','suggested_activities_for_parent') order by 1`),
  ['book_pack_sessions', 'suggested_activities_for_parent', 'vendor_add_parent_booking'].map((proname) => ({ proname, anon: false, auth: false }))));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
