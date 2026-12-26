/**
 * Behaviour tests for 00296_trial_reschedule.sql, on PGlite loaded with the live schema
 * (scripts/lib/prod-schema-pglite.mjs: catalog reads only, no data copied, nothing written to a real database).
 *
 *   node supabase/tests/00296_trial_reschedule.test.mjs           # with 00296
 *   node supabase/tests/00296_trial_reschedule.test.mjs before    # without: both kinds of trial refuse to move
 *
 * Run from the repo root (reads SUPABASE_DB_URL from .env.local for the schema; BB_ENV_FILE from a worktree).
 * Goes through the RPCs the parent app calls: book_term_class, book_party, reschedule_booking, cancel_booking.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prodSchemaDb } from '../../scripts/lib/prod-schema-pglite.mjs';

const MIG = fileURLToPath(new URL('../migrations/00296_trial_reschedule.sql', import.meta.url));
const before = process.argv[2] === 'before';
const { db, skipped } = await prodSchemaDb();
console.log('schema statements skipped', skipped);
if (!before) {
  await db.exec(readFileSync(MIG, 'utf8'));
  await db.exec(readFileSync(MIG, 'utf8')); // idempotent
  console.log('00296 applied twice');
}

let pass = 0, fail = 0;
const as = async (uid, role = 'authenticated') => db.query(`select set_config('test.uid',$1,false), set_config('test.role',$2,false)`, [uid ?? '', role]);
const q = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await q(sql, p))[0];
const svc = async (sql, p) => { await as('', 'service_role'); return q(sql, p); };
async function ok(name, fn) { try { const v = await fn(); console.log('PASS', name, v ?? ''); pass++; } catch (e) { console.log('FAIL', name, '->', e.message); fail++; } }
async function rejects(name, fn, m) { try { await fn(); console.log('FAIL', name, '-> did not raise'); fail++; } catch (e) { if (m && !e.message.includes(m)) { console.log('FAIL', name, '-> wrong error', e.message); fail++; } else { console.log('PASS', name, '->', e.message); pass++; } } }
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); return `${what}=${JSON.stringify(a)}`; };

const V = '11111111-1111-1111-1111-111111111111';   // vendor owner
const P = '22222222-2222-2222-2222-222222222222';   // parent
const X = '33333333-3333-3333-3333-333333333333';   // another parent
const kid = (n) => `44444444-4444-4444-4444-4444444444${String(n).padStart(2, '0')}`;
await as('', 'service_role');
await db.exec(`
insert into auth.users (id, email) values ('${V}','v@x.test'), ('${P}','p@x.test'), ('${X}','x@x.test');
insert into public.parent_profiles (id, email, full_name) values ('${P}','p@x.test','Pat Parent'), ('${X}','x@x.test','Xen Parent');
`);
// A child each for the separate cases: one trial per child per vendor.
for (let i = 1; i <= 20; i++) await q(`insert into public.children (id, parent_id, name, date_of_birth) values ($1,$2,$3,'2024-01-01')`, [kid(i), i > 18 ? X : P, `Kid ${i}`]);
let next = 1;
const PR = (await one(`insert into public.providers (business_name, owner_id, status) values ('Test Co','${V}','active') returning id`)).id;
await q(`insert into public.provider_members (provider_id, user_id, role, status) values ($1,$2,'owner','active') on conflict do nothing`, [PR, V]);
const cat = 1;
const newActivity = async (slug, terms) => (await svc(
  `insert into public.activities (slug, title, category_id, provider_id, price, terms_enabled, is_published, allow_cancellation, cancellation_cutoff_hours, cancellation_refund_mode, allow_rescheduling, reschedule_cutoff_hours)
   values ($1,$1,$2,$3,30,$4,true,true,24,'refund',true,24) returning id`, [slug, cat, PR, terms]))[0].id;
const policy = (id, set) => svc(`update public.activities set ${set} where id = $1`, [id]);
const session = async (activity, days, { trial = false, price = null, capacity = 8, extra = '' } = {}) => (await svc(
  `insert into public.activity_sessions (activity_id, starts_at, ends_at, capacity, price, is_trial) values ($1, now() + make_interval(days => $2), now() + make_interval(days => $2, mins => 45), $3, $4, $5) returning id`,
  [activity, days, capacity, price, trial]))[0].id;
const sessionOf = async (b) => (await svc(`select session_id from public.bookings where id=$1`, [b]))[0].session_id;
const statusOf = async (b) => (await svc(`select status from public.bookings where id=$1`, [b]))[0].status;
const pay = (b, amount) => svc(`update public.bookings set status='confirmed', payment_status='paid', amount=$2 where id=$1`, [b, amount]);

async function bookTrial(sessionId, { term, amount = 0, who = P, child = kid(next++) }) {
  await as(who);
  const r = term
    ? await one(`select * from public.book_term_class($1, 'trial', $2)`, [sessionId, child])
    : await one(`select * from public.book_party($1, $2, '{}', '{}', null, null)`, [sessionId, child]);
  const b = (await svc(`select id from public.bookings where booking_group_id = $1 or id = $1`, [r.group_id]))[0].id;
  await pay(b, amount);
  return b;
}
const move = async (b, s, who = P) => { await as(who); await q(`select public.reschedule_booking($1,$2)`, [b, s]); if ((await sessionOf(b)) !== s) throw new Error('not moved'); };
const cancel = async (b, who = P) => { await as(who); await q(`select public.cancel_booking($1)`, [b]); if ((await statusOf(b)) !== 'cancelled') throw new Error('not cancelled'); };
const dates = async (b, who = P) => { await as(who); return q(`select id, places_left from public.trial_reschedule_dates($1)`, [b]); };
const tokens = async (b) => (await svc(`select amount_cents from public.make_up_tokens where origin_booking_id=$1`, [b])).map((t) => t.amount_cents);

// ---------------- A regular activity, no term: trial sessions ----------------
const R = await newActivity('regular', false);
const R1 = await session(R, 5, { trial: true, price: 0 });
const R2 = await session(R, 8, { trial: true, price: 0 });
const R3 = await session(R, 9, { trial: true, price: 15 });
const R4 = await session(R, 10);                                  // an ordinary session
const RF = await session(R, 11, { trial: true, price: 0, capacity: 1 });
const other = await newActivity('other', false);
const O1 = await session(other, 8, { trial: true, price: 0 });
const O2 = await session(other, 9);

let rb;
await ok('regular: a free trial session is booked', async () => { rb = await bookTrial(R1, { term: false }); });
if (before) {
  await rejects('regular: BEFORE 00296 it can\'t move to another trial', () => move(rb, R2), "can't be moved to another date");
} else {
  await ok('regular: another child fills a 1-place trial', async () => { await bookTrial(RF, { term: false, who: X, child: kid(19) }); });
  await ok('regular: the picker offers only same-price trial sessions, the full one with 0 places', async () =>
    eq((await dates(rb)).map((d) => [d.id === R2 ? 'R2' : d.id === RF ? 'RF' : '?', d.places_left]), [['R2', 8], ['RF', 0]], 'dates'));
  await ok('regular: someone else gets no dates for it', async () => eq(await dates(rb, X), [], 'dates'));
  await ok('regular: it moves to another trial session', () => move(rb, R2));
  await ok('regular: the child still has used exactly one trial', async () => {
    await as(P);
    const r = await one(`select used, remaining from public.session_trial_remaining($1,$2)`, [R, kid(1)]);
    return eq([r.used, r.remaining], [1, 0], 'used, remaining');
  });
  await rejects('regular: not onto an ordinary session', () => move(rb, R4), 'another trial session of the same class');
  await rejects('regular: not onto a trial at another price', () => move(rb, R3), 'priced differently');
  await rejects('regular: not onto a full trial', () => move(rb, RF), 'full');
  await rejects('regular: not onto another activity\'s trial', () => move(rb, O1), 'same class');
  await rejects('regular: someone else can\'t move it', () => move(rb, R1, X), 'not found');
  await policy(R, 'allow_rescheduling = false');
  await rejects('regular: not when the vendor turned rescheduling off', () => move(rb, R1), 'does not allow rescheduling');
  await policy(R, 'allow_rescheduling = true, reschedule_cutoff_hours = 240');
  await rejects('regular: not inside the vendor\'s cut-off', () => move(rb, R1), 'window for this class has closed');
  await svc(`update public.activity_sessions set reschedule_cutoff_hours = 2 where id = $1`, [R2]);
  await ok('regular: the session\'s own cut-off wins over the activity\'s', () => move(rb, R1));
  await policy(R, 'reschedule_cutoff_hours = 24');
  const ord = (await svc(`insert into public.bookings (user_id, session_id, child_id, provider_id, status) values ($1,$2,$3,$4,'confirmed') returning id`, [P, R4, kid(18), PR]))[0].id;
  await rejects('regular: an ordinary booking still can\'t move onto a trial', () => move(ord, R2), 'is a trial session');
}
await policy(R, 'allow_cancellation = false');
await rejects('regular: no cancelling when the vendor turned it off', () => cancel(rb), 'does not allow cancellations');
await policy(R, 'allow_cancellation = true, cancellation_cutoff_hours = 480');
await rejects('regular: no cancelling inside the cut-off', () => cancel(rb), 'cancellation window');
await policy(R, 'cancellation_cutoff_hours = 24');
await ok('regular: the parent cancels a free trial, nothing to give back', async () => { await cancel(rb); return eq(await tokens(rb), [], 'tokens'); });
await ok('regular: the trial is the child\'s to use again', async () => {
  await as(P);
  return eq((await one(`select remaining from public.session_trial_remaining($1,$2)`, [R, kid(1)])).remaining, 1, 'remaining');
});
await ok('regular: a paid trial comes back as make-up balance', async () => { const b = await bookTrial(R3, { term: false, amount: 15 }); await cancel(b); return eq(await tokens(b), [1500], 'tokens'); });
await policy(R, `cancellation_refund_mode = 'none'`);
await ok('regular: a paid trial with a no-refund policy cancels and gives nothing back', async () => { const b = await bookTrial(R3, { term: false, amount: 15 }); await cancel(b); return eq(await tokens(b), [], 'tokens'); });

// ---------------- A term: trial seats ----------------
const T = await newActivity('termed', true);
const sg = await one(`select (now() at time zone 'Asia/Singapore')::date::text d, extract(dow from (now() at time zone 'Asia/Singapore'))::int dow`);
const addDays = (n) => { const d = new Date(sg.d + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
async function makeTerm(name, groups) {
  const t = (await svc(`insert into public.terms (provider_id, activity_id, name, price_cents, allow_trial, trial_price_cents, trial_limit, allow_singles, single_price_cents) values ($1,$2,$3,25000,true,1000,1,true,3000) returning id`, [PR, T, name]))[0].id;
  const out = [];
  for (const [i, g] of groups.entries()) {
    const cols = { term_id: t, capacity: 8, pattern: JSON.stringify({ days: [(sg.dow + 3 + i) % 7], time: '10:00', duration: 45, start: addDays(3 + i), weeks: 3 }), ...g };
    const k = Object.keys(cols);
    out.push((await svc(`insert into public.term_slots (${k.join(',')}) values (${k.map((_, n) => '$' + (n + 1)).join(',')}) returning id`, k.map((x) => cols[x])))[0].id);
  }
  await as(V);
  await one(`select public.publish_term($1)`, [t]);
  const ses = [];
  for (const s of out) ses.push((await svc(`select id from public.activity_sessions where term_slot_id=$1 order by starts_at`, [s])).map((r) => r.id));
  return { t, ses };
}
const A = await makeTerm('Term A', [{}, {}, { offer_trial: false }, { trial_price_cents: 2500 }, { single_cap: 1 }]);
const B = await makeTerm('Term B', [{}]).catch((e) => { console.log('second term:', e.message); return null; });
const [g1, g2, gNo, gDear, gCap] = A.ses;
const TS = await session(T, 12, { trial: true, price: 10 });       // the vendor's trial session outside the term

let tb;
await ok('term: a trial is booked and paid', async () => { tb = await bookTrial(g1[0], { term: true, amount: 10 }); });
if (before) {
  await rejects('term: BEFORE 00296 it can\'t move', () => move(tb, g1[1]), "can't be moved online");
} else {
  await ok('term: another child takes the one single/trial place of a capped group', async () => { await bookTrial(gCap[0], { term: true, amount: 10, who: X, child: kid(20) }); });
  await ok('term: the picker offers the same-price trial groups only, and 0 places on the capped date', async () => {
    const d = await dates(tb);
    const want = new Set([g1[1], g1[2], ...g2, ...gCap]);
    if (d.length !== want.size || d.some((x) => !want.has(x.id))) throw new Error(`got ${d.length} dates, want ${want.size}`);
    return eq([d.find((x) => x.id === gCap[0]).places_left, d.find((x) => x.id === gCap[1]).places_left], [0, 1], 'capped places');
  });
  await ok('term: every offered date with a place accepts the move', async () => {
    const d = (await dates(tb)).filter((x) => x.places_left !== 0);
    for (const x of d) await move(tb, x.id);
    await move(tb, g1[0]);
    return `${d.length} moves`;
  });
  await ok('term: it is still a trial seat, paid the same, and the child\'s one trial', async () => {
    const r = (await svc(`select term_booking_kind, amount::float as amount from public.bookings where id=$1`, [tb]))[0];
    await as(P);
    const u = await one(`select used from public.term_trial_remaining($1, (select child_id from public.bookings where id=$2))`, [T, tb]);
    return eq([r.term_booking_kind, r.amount, u.used], ['trial', 10, 1], 'kind, amount, used');
  });
  await rejects('term: not onto a date whose single/trial places are taken', () => move(tb, gCap[0]), 'trial places on that date are taken');
  await rejects('term: not to a group with no trial', () => move(tb, gNo[0]), "doesn't offer a trial");
  await rejects('term: not to a dearer trial', () => move(tb, gDear[0]), 'priced differently');
  if (B) await rejects('term: not to another term', () => move(tb, B.ses[0][0]), 'same term');
  await rejects('term: not to a trial session outside the term', () => move(tb, TS), 'same term');
  await policy(T, 'allow_rescheduling = false');
  await rejects('term: not when the vendor turned rescheduling off', () => move(tb, g1[1]), 'does not allow rescheduling');
  await policy(T, 'allow_rescheduling = true, reschedule_cutoff_hours = 500');
  await rejects('term: not inside the cut-off', () => move(tb, g1[1]), 'window for this class has closed');
  await policy(T, 'reschedule_cutoff_hours = 24');
  const out = await bookTrial(TS, { term: false, amount: 10 });
  await rejects('a trial session outside the term can\'t move onto a term date', () => move(out, g1[1]), '');
  await ok('the vendor can still move a trial to any group', async () => { await as(V); await q(`update public.bookings set session_id=$1 where id=$2`, [gNo[0], tb]); await svc(`update public.bookings set session_id=$1 where id=$2`, [g1[0], tb]); });
}
await ok('term: the term has started (first date moved into the past)', async () => { await svc(`update public.activity_sessions set starts_at = now() - interval '2 days', ends_at = now() - interval '2 days' + interval '45 min' where id=$1`, [g2[0]]); });
if (!before) {
  await ok('term: a trial still moves once the term has started', () => move(tb, g1[1]));
  await rejects('term: not onto a date that has passed', () => move(tb, g2[0]), 'already started');
}
await policy(T, 'allow_cancellation = false');
await rejects('term: no cancelling when the vendor turned it off', () => cancel(tb), 'does not allow cancellations');
await policy(T, 'allow_cancellation = true');
await ok('term: the parent cancels a paid trial after the term has started and gets make-up balance', async () => { await cancel(tb); return eq(await tokens(tb), [1000], 'tokens'); });
await ok('term: a free trial cancels with nothing to give back', async () => { const b = await bookTrial(g1[1], { term: true, amount: 0 }); await cancel(b); return eq(await tokens(b), [], 'tokens'); });
if (!before) {
  await ok('a whole-term seat still can\'t be moved online', async () => {
    const b = (await svc(`insert into public.bookings (user_id, session_id, child_id, provider_id, status, term_booking_kind) values ($1,$2,$3,$4,'confirmed','term') returning id`, [P, g1[1], kid(17), PR]))[0].id;
    try { await move(b, g1[2]); } catch (e) { if (e.message.includes("can't be moved online")) return e.message; throw e; }
    throw new Error('moved');
  });
}
await ok('the new functions are not open to logged-out callers', async () => {
  if (before) return 'n/a';
  const r = await one(`select has_function_privilege('anon','public.trial_reschedule_dates(uuid)','execute') a, has_function_privilege('authenticated','public.trial_move_problem(uuid,uuid)','execute') b, has_function_privilege('authenticated','public.trial_reschedule_dates(uuid)','execute') c`);
  return eq([r.a, r.b, r.c], [false, false, true], 'anon, internal, parent');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
