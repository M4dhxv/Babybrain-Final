/**
 * Behaviour tests for 00298_activity_trials_and_capacity_link.sql, on PGlite loaded with the live schema
 * (scripts/lib/prod-schema-pglite.mjs: catalog reads only, no data copied, nothing written to a real database).
 *
 *   node supabase/tests/00298_activity_trials_and_capacity_link.test.mjs
 *
 * Run from the repo root (reads SUPABASE_DB_URL from .env.local for the schema; BB_ENV_FILE from a worktree).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prodSchemaDb } from '../../scripts/lib/prod-schema-pglite.mjs';

const MIG = readFileSync(fileURLToPath(new URL('../migrations/00298_activity_trials_and_capacity_link.sql', import.meta.url)), 'utf8');
const { db, skipped } = await prodSchemaDb();
console.log('schema statements skipped', skipped);
await db.exec(MIG);
await db.exec(MIG); // idempotent

let pass = 0, fail = 0;
const as = async (uid, role = 'authenticated') => db.query(`select set_config('test.uid',$1,false), set_config('test.role',$2,false)`, [uid ?? '', role]);
const q = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await q(sql, p))[0];
const svc = async (sql, p) => { await as('', 'service_role'); return q(sql, p); };
async function ok(name, fn) { try { const v = await fn(); console.log('PASS', name, v ?? ''); pass++; } catch (e) { console.log('FAIL', name, '->', e.message); fail++; } }
async function rejects(name, fn, m) { try { await fn(); console.log('FAIL', name, '-> did not raise'); fail++; } catch (e) { if (m && !e.message.includes(m)) { console.log('FAIL', name, '-> wrong error', e.message); fail++; } else { console.log('PASS', name, '->', e.message); pass++; } } }
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); return JSON.stringify(a); };

const V = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222', X = '33333333-3333-3333-3333-333333333333';
const kid = (n) => `44444444-4444-4444-4444-4444444444${String(n).padStart(2, '0')}`;
await as('', 'service_role');
await db.exec(`
insert into auth.users (id, email) values ('${V}','v@x.test'), ('${P}','p@x.test'), ('${X}','x@x.test');
insert into public.parent_profiles (id, email, full_name) values ('${P}','p@x.test','Pat Parent'), ('${X}','x@x.test','Xen Parent');`);
for (let i = 1; i <= 30; i++) await q(`insert into public.children (id, parent_id, name, date_of_birth) values ($1,$2,$3,'2024-01-01')`, [kid(i), i > 25 ? X : P, `Kid ${i}`]);
let next = 1;
const PR = (await one(`insert into public.providers (business_name, owner_id, status) values ('Test Co','${V}','active') returning id`)).id;
await q(`insert into public.provider_members (provider_id, user_id, role, status) values ($1,$2,'owner','active') on conflict do nothing`, [PR, V]);
const activity = async (slug, set = '') => {
  const id = (await svc(`insert into public.activities (slug, title, category_id, provider_id, price, is_published, allow_cancellation, cancellation_cutoff_hours, cancellation_refund_mode, allow_rescheduling, reschedule_cutoff_hours)
    values ($1,$1,1,$2,30,true,true,24,'refund',true,24) returning id`, [slug, PR]))[0].id;
  if (set) await svc(`update public.activities set ${set} where id = $1`, [id]);
  return id;
};
const session = async (a, days, { trial = false, price = null, capacity = 8 } = {}) => (await svc(
  `insert into public.activity_sessions (activity_id, starts_at, ends_at, capacity, price, is_trial) values ($1, now() + make_interval(days => $2), now() + make_interval(days => $2, mins => 45), $3, $4, $5) returning id`,
  [a, days, capacity, price, trial]))[0].id;
const row = async (id) => (await svc(`select id, session_id, status, term_booking_kind kind, payment_status, child_id from public.bookings where id=$1 or booking_group_id=$1`, [id]))[0];
const trial = async (s, { who = P, child = kid(next++) } = {}) => { await as(who); const r = await one(`select * from public.book_activity_trial($1,$2)`, [s, child]); return { ...(await row(r.group_id)), ret: r.status, group: r.group_id }; };
const plain = async (s, { who = P, child = kid(next++) } = {}) => { await as(who); const r = await one(`select * from public.book_party($1,$2,'{}','{}',null,null)`, [s, child]); return { ...(await row(r.group_id)), ret: r.status, group: r.group_id }; };
const pay = (b, amount) => svc(`update public.bookings set status='confirmed', payment_status='paid', amount=$2 where id=$1`, [b, amount]);
const seatPrice = async (b) => (await svc(`select public.booking_seat_price($1)::float p`, [b]))[0].p;

const OFF = await activity('off'), off1 = await session(OFF, 5);
const A = await activity('paid', 'offer_trial = true, trial_price_cents = 1250');
const A1 = await session(A, 5), A2 = await session(A, 8), A3 = await session(A, 9, { price: 45 }), AT = await session(A, 10, { trial: true, price: 15 });
const F = await activity('free', 'offer_trial = true');
const F1 = await session(F, 5), F2 = await session(F, 6), FULL = await session(F, 7, { capacity: 1 });

// ---- Off by default, and nobody can claim one
await rejects('a class that offers no trial has none to book', () => trial(off1), "doesn't offer a trial");
await ok('booking the ordinary way there is unchanged', async () => { const b = await plain(off1); return eq([b.status, b.kind], ['pending', null]); });
await ok('a parent stamping "trial" on their own row gets an ordinary booking', async () => {
  await as(P);
  const id = (await q(`insert into public.bookings (user_id, session_id, child_id, provider_id, term_booking_kind) values ($1,$2,$3,$4,'trial') returning id`, [P, A1, kid(next++), PR]))[0].id;
  const b = await row(id);
  return eq([b.status, b.kind], ['pending', null]);
});
await rejects('logged out: refused', async () => { await as(''); await one(`select * from public.book_activity_trial($1,$2)`, [A1, kid(1)]); }, 'log in');
await rejects('without a child: refused', () => trial(A1, { child: null }), 'which child');
await rejects("someone else's child: refused", () => trial(A1, { child: kid(27) }), 'no longer on your profile');
await ok('the public cannot call it; signed-in parents can', async () => eq(await q(`select has_function_privilege('anon','public.book_activity_trial(uuid,uuid,uuid[],text,text)','execute') anon, has_function_privilege('authenticated','public.book_activity_trial(uuid,uuid,uuid[],text,text)','execute') auth, has_function_privilege('authenticated','public.booking_seat_price(uuid)','execute') price`), [{ anon: false, auth: true, price: false }]));

// ---- A paid trial
let t, c = kid(next++);
await ok('a paid trial waits for payment at the trial price', async () => { t = await trial(A1, { child: c }); return eq([t.ret, t.status, t.kind, await seatPrice(t.id)], ['pending', 'pending', 'trial', 12.5]); });
await ok('trying again hands back the same unpaid trial', async () => eq((await trial(A1, { child: c })).id === t.id, true));
await ok('booking the same session normally makes a separate full-price booking', async () => { const b = await plain(A1, { child: c }); const r = [b.id !== t.id, b.kind, await seatPrice(b.id)]; await svc(`delete from public.bookings where id=$1`, [b.id]); return eq(r, [true, null, 30]); });
await pay(t.id, 12.5);
await rejects('the same child cannot have a second trial', () => trial(A2, { child: c }), 'already had their trial');
await rejects('nor a trial session of the vendor', () => plain(AT, { child: c }), 'already had their trial');
await rejects('a date marked as a trial is not booked this way', () => trial(AT), "doesn't offer a trial");
await ok('the page is told 1 used, 0 left', async () => { await as(P); return eq(await one(`select used, trial_limit, remaining from public.session_trial_remaining($1,$2)`, [A, c]), { used: 1, trial_limit: 1, remaining: 0 }); });
await ok('the child can still book a single session', async () => eq((await plain(A2, { child: c })).kind, null));
await ok('it can move to another ordinary date, also one with its own price', async () => {
  await as(P);
  const d = (await q(`select id from public.trial_reschedule_dates($1)`, [t.id])).map((x) => x.id);
  await q(`select public.reschedule_booking($1,$2)`, [t.id, A3]);
  return eq([d.includes(A2), d.includes(A3), d.includes(AT), (await row(t.id)).session_id === A3, await seatPrice(t.id)], [true, true, false, true, 12.5]);
});
await rejects('but not onto a date marked as a trial', async () => { await as(P); await q(`select public.reschedule_booking($1,$2)`, [t.id, AT]); }, 'ordinary date');
await ok('cancelling gives back what was paid and frees the trial', async () => {
  await as(P); await q(`select public.cancel_booking($1)`, [t.id]);
  const tok = await svc(`select amount_cents from public.make_up_tokens where origin_booking_id=$1`, [t.id]);
  await as(P);
  return eq([tok, (await one(`select remaining from public.session_trial_remaining($1,$2)`, [A, c])).remaining], [[{ amount_cents: 1250 }], 1]);
});
await ok('paid with no amount on record is made good at the trial price', async () => {
  const b = await trial(A1); await pay(b.id, null);
  await as(P); await q(`select public.cancel_booking($1)`, [b.id]);
  return eq(await svc(`select amount_cents from public.make_up_tokens where origin_booking_id=$1`, [b.id]), [{ amount_cents: 1250 }]);
});

// ---- A free trial, its limit and the waitlist
await ok('a free trial on a paid class is confirmed at once', async () => { const b = await trial(F1); return eq([b.ret, b.status, b.payment_status, await seatPrice(b.id)], ['confirmed', 'confirmed', 'none', 0]); });
await ok('the vendor\'s limit of 2 allows two, not three', async () => {
  await svc(`update public.activities set trial_limit = 2 where id=$1`, [F]);
  const k = kid(next++); await trial(F1, { child: k }); await trial(F2, { child: k });
  await as(P);
  let m = ''; try { await trial(FULL, { child: k }); } catch (e) { m = e.message; }
  return eq(m.includes('already had'), true);
});
await rejects('the limit must be 1 to 10', () => svc(`update public.activities set trial_limit = 11 where id=$1`, [F]), 'activities_trial_limit_check');
let first, waiting, wk = kid(next++);
await ok('a full session puts the trial on the waitlist, still a trial', async () => { first = await trial(FULL, { who: X, child: kid(26) }); waiting = await trial(FULL, { child: wk }); return eq([first.status, waiting.status, waiting.kind], ['confirmed', 'waitlisted', 'trial']); });
await ok('"a spot is available" opens the booking page as a trial', async () => {
  await as(X); await q(`select public.cancel_booking($1)`, [first.id]);
  const n = await svc(`select type, data->>'url' url from public.notifications where user_id=$1 and data->>'url' like '%session=%' order by created_at desc limit 1`, [P]);
  return eq([n[0]?.url?.includes('&trial=1'), n[0]?.url?.includes('&mode=')], [true, false]);
});
await ok('the vendor promoting it confirms it: nothing to pay', async () => { await as(V); await q(`select public.promote_waitlist_entry($1)`, [waiting.id]); return eq((await row(waiting.id)).status, 'confirmed'); });
await svc(`update public.activities set trial_limit = 1 where id=$1`, [F]);
await ok('taking the trial closes the child\'s other trial waitlist places', async () => {
  const k = kid(next++); const w = await trial(FULL, { child: k }); const got = await trial(F1, { child: k });
  return eq([w.status, got.status, (await row(w.id)).status], ['waitlisted', 'confirmed', 'cancelled']);
});
await rejects('a freed place cannot be claimed once the trial is used', async () => {
  const k = kid(next++); const w = await trial(FULL, { child: k });
  await svc(`update public.activities set trial_limit = 2 where id=$1`, [F]); await trial(F1, { child: k });
  await svc(`update public.activities set trial_limit = 1 where id=$1`, [F]);
  await svc(`update public.bookings set status='waitlisted' where id=$1`, [w.id]);
  await svc(`update public.activity_sessions set capacity = 20 where id=$1`, [FULL]);
  await svc(`select public.claim_waitlist_seats($1)`, [[w.id]]);
}, 'trial');

// ---- Wix and the capacity email
await rejects('a Wix-linked class offers none', async () => { const w = await activity('wix', `offer_trial = true, wix_service_type = 'CLASS'`); await trial(await session(w, 5)); }, "doesn't offer a trial");
await ok('the "extend your capacity" email opens that session', async () => {
  const a = await activity('cap'), s = await session(a, 5, { capacity: 1 });
  const b = await plain(s); await pay(b.id, 30);
  const n = await svc(`select data->>'url' url, data->>'session_id' sid from public.notifications where type='provider_activity_full' and data->>'activity_id'=$1::text`, [a]);
  return eq(n, [{ url: `/vendor/#/activities?session=${s}`, sid: s }]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
