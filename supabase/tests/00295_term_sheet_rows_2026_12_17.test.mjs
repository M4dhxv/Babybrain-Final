/**
 * Behaviour tests for 00295_term_sheet_rows_2026_12_17.sql (issues sheet rows 111, 112, 115, 117), on PGlite
 * loaded with the live schema (scripts/lib/prod-schema-pglite.mjs: catalog reads only, no data copied).
 *
 *   node supabase/tests/00295_term_sheet_rows_2026_12_17.test.mjs           # with 00295
 *   node supabase/tests/00295_term_sheet_rows_2026_12_17.test.mjs before    # without: shows rows 111 and 112
 *
 * Run from the repo root (reads SUPABASE_DB_URL from .env.local for the schema).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prodSchemaDb } from '../../scripts/lib/prod-schema-pglite.mjs';

const MIG = fileURLToPath(new URL('../migrations/00295_term_sheet_rows_2026_12_17.sql', import.meta.url));
const before = process.argv[2] === 'before';
const { db, skipped } = await prodSchemaDb();
console.log('schema statements skipped', skipped);
if (!before) {
  await db.exec(readFileSync(MIG, 'utf8'));
  await db.exec(readFileSync(MIG, 'utf8')); // idempotent
  console.log('00295 applied twice');
}

let pass = 0, fail = 0;
const as = async (uid, role = 'authenticated') => db.query(`select set_config('test.uid',$1,false), set_config('test.role',$2,false)`, [uid ?? '', role]);
const q = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await q(sql, p))[0];
async function ok(name, fn) { try { const v = await fn(); console.log('PASS', name, v ?? ''); pass++; } catch (e) { console.log('FAIL', name, '->', e.message); fail++; } }
async function rejects(name, fn, m) { try { await fn(); console.log('FAIL', name, '-> did not raise'); fail++; } catch (e) { if (m && !e.message.includes(m)) { console.log('FAIL', name, '-> wrong error', e.message); fail++; } else { console.log('PASS', name, '->', e.message); pass++; } } }
const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); return `${what}=${JSON.stringify(a)}`; };

const V = '11111111-1111-1111-1111-111111111111';   // vendor owner
const P = '22222222-2222-2222-2222-222222222222';   // parent
const X = '33333333-3333-3333-3333-333333333333';   // stranger
await as('', 'service_role');
await db.exec(`
insert into auth.users (id, email) values ('${V}','v@x.test'), ('${P}','p@x.test'), ('${X}','x@x.test');
insert into public.parent_profiles (id, email, full_name) values ('${P}','p@x.test','Pat Parent');
insert into public.children (id, parent_id, name, date_of_birth) values ('44444444-4444-4444-4444-444444444444','${P}','Kit','2024-01-01');
`);
const C = '44444444-4444-4444-4444-444444444444';
const PR = (await one(`insert into public.providers (business_name, owner_id, status) values ('Test Co','${V}','active') returning id`)).id;
await q(`insert into public.provider_members (provider_id, user_id, role, status) values ($1,$2,'owner','active') on conflict do nothing`, [PR, V]);
const cat = (await one(`select coalesce((select min(id) from public.categories), 1) as id`).catch(() => ({ id: 1 }))).id;
const newActivity = async (slug) => (await one(`insert into public.activities (slug, title, category_id, provider_id, price, terms_enabled, is_published) values ($1,$1,$2,$3,30,true,true) returning id`, [slug, cat, PR])).id;

// SGT helpers
const sgToday = (await one(`select (now() at time zone 'Asia/Singapore')::date::text d, extract(dow from (now() at time zone 'Asia/Singapore'))::int dow`));
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function makeTerm({ activity, name, start, days, time = '10:00', weeks = 5, extra = {} }) {
  await as('', 'service_role');
  const cols = { provider_id: PR, activity_id: activity, name, price_cents: 25000, allow_mid_term: true, min_left: 2, ...extra };
  const keys = Object.keys(cols);
  const t = (await one(`insert into public.terms (${keys.join(',')}) values (${keys.map((_, i) => '$' + (i + 1)).join(',')}) returning id`, keys.map((k) => cols[k]))).id;
  const slot = (await one(`insert into public.term_slots (term_id, capacity, pattern) values ($1, 8, $2) returning id`, [t, JSON.stringify({ days, time, duration: 45, start, weeks })])).id;
  await as(V);
  await one(`select public.publish_term($1)`, [t]);
  return { t, slot };
}
async function enrolPaid(slot) {
  await as(P);
  const r = await one(`select * from public.enrol_in_term($1, $2)`, [slot, C]);
  await as('', 'service_role');
  await q(`update public.bookings set status='confirmed', payment_status='paid', amount=50 where term_enrolment_id=$1 and status='pending'`, [r.enrolment_id]);
  return r.enrolment_id;
}

// ---------------- Row 111 ----------------
const A1 = await newActivity('row111');
const T1 = await makeTerm({ activity: A1, name: 'Row 111', start: addDays(sgToday.d, 1), days: [0, 1, 2, 3, 4, 5, 6].filter(() => true).slice(0, 1).map(() => (sgToday.dow + 1) % 7) });
let E1;
await ok('row 111: parent enrols and pays', async () => { E1 = await enrolPaid(T1.slot); return E1.slice(0, 8); });
await ok('row 111: first session has run (moved into the past)', async () => {
  await as('', 'service_role');
  await q(`update public.activity_sessions set starts_at = now() - interval '2 days', ends_at = now() - interval '2 days' + interval '45 min' where term_slot_id=$1 and term_session_no=1`, [T1.slot]);
});
await ok('row 111: vendor withdraws them with make-up credit', async () => {
  await as(V);
  const n = (await one(`select public.vendor_withdraw_from_term($1,'refund','') as n`, [E1])).n;
  return eq(n, 4, 'sessions cancelled');
});
await ok('row 111: roster shows them as withdrawn', async () => {
  await as(V);
  const r = await one(`select status, sessions_left from public.term_roster($1)`, [T1.t]);
  return eq(r.status, 'withdrawn', 'status');
});
await ok('row 111: stats do not count them as enrolled', async () => {
  await as(V);
  const r = await one(`select enrolled from public.term_slot_stats($1)`, [T1.t]);
  return eq(r.enrolled, 0, 'enrolled');
});
await ok('row 111: the family can enrol again', async () => {
  await as(P);
  const r = await one(`select * from public.enrol_in_term($1, $2)`, [T1.slot, C]);
  return eq(r.status, 'pending', 'new enrolment');
});
await rejects('row 111: but not twice while the new place is held', async () => {
  await as('', 'service_role');
  await q(`update public.bookings set status='confirmed', payment_status='paid', amount=50 where status='pending' and session_id in (select id from public.activity_sessions where term_slot_id=$1)`, [T1.slot]);
  await as(P);
  await one(`select * from public.enrol_in_term($1, $2)`, [T1.slot, C]);
}, 'already enrolled');

// ---------------- Row 112 ----------------
const A2 = await newActivity('row112');
let T2;
await ok('row 112: term starting today, published', async () => {
  T2 = await makeTerm({ activity: A2, name: 'Row 112', start: sgToday.d, days: [sgToday.dow], time: '23:58', weeks: 4 });
  const n = (await one(`select count(*)::int n from public.activity_sessions where term_slot_id=$1`, [T2.slot])).n;
  return eq(n, 4, 'sessions');
});
await ok("row 112: today's session has already run (00:05)", async () => {
  await as('', 'service_role');
  await q(`update public.activity_sessions set starts_at = ($2::date + time '00:05') at time zone 'Asia/Singapore', ends_at = ($2::date + time '00:50') at time zone 'Asia/Singapore' where term_slot_id=$1 and term_session_no=1`, [T2.slot, sgToday.d]);
  await q(`update public.term_slots set pattern = pattern || '{"time":"00:05"}' where id=$1`, [T2.slot]).catch(() => null);
});
await ok('row 112: vendor changes the time to later today (23:30)', async () => {
  await as(V);
  const pat = (await one(`select pattern from public.term_slots where id=$1`, [T2.slot])).pattern;
  const moved = (await one(`select public.edit_published_term($1, $2::jsonb) as n`, [T2.t, JSON.stringify([{ id: T2.slot, pattern: { ...pat, time: '23:30' }, location_id: null }])])).n;
  return `moved=${moved}`;
});
await ok('row 112: still one session today, four in all, the last a week later', async () => {
  const rows = await q(`select (starts_at at time zone 'Asia/Singapore')::date::text d, to_char(starts_at at time zone 'Asia/Singapore','HH24:MI') t from public.activity_sessions where term_slot_id=$1 order by starts_at`, [T2.slot]);
  const today = rows.filter((r) => r.d === sgToday.d).length;
  eq(today, 1, 'sessions today');
  eq(rows.length, 4, 'sessions');
  return eq(rows.map((r) => r.d), [sgToday.d, addDays(sgToday.d, 7), addDays(sgToday.d, 14), addDays(sgToday.d, 21)], 'dates');
});

// ---------------- Row 115 ----------------
const A3 = await newActivity('row115a');
const A4 = await newActivity('row115b');
const trialCols = { allow_trial: true, trial_limit: 1, trial_price_cents: 0 };
const T3 = await makeTerm({ activity: A3, name: 'Trial A', start: addDays(sgToday.d, 2), days: [(sgToday.dow + 2) % 7], extra: trialCols });
const T4 = await makeTerm({ activity: A4, name: 'Trial B', start: addDays(sgToday.d, 3), days: [(sgToday.dow + 3) % 7], extra: trialCols });
const firstSession = async (slot) => (await one(`select id from public.activity_sessions where term_slot_id=$1 order by starts_at limit 1`, [slot])).id;
await ok('row 115: trial in term A', async () => {
  await as(P);
  const r = await one(`select * from public.book_term_class($1,'trial',$2)`, [await firstSession(T3.slot), C]);
  return `status=${r.status}`;
});
await ok("row 115: default rule 'ever' - term B shows no trial left", async () => {
  await as(P);
  const r = await one(`select * from public.term_trial_remaining($1,$2)`, [A4, C]);
  return eq([r.used, r.remaining], [1, 0], 'used/remaining');
});
await rejects("row 115: default rule 'ever' - term B refuses a trial", async () => {
  await as(P);
  await one(`select * from public.book_term_class($1,'trial',$2)`, [await firstSession(T4.slot), C]);
}, 'trial session limit');
if (!before) {
  await ok("row 115: term B set to 'term' - its trial count is its own", async () => {
    await as('', 'service_role');
    await q(`update public.terms set trial_scope='term' where id=$1`, [T4.t]);
    await as(P);
    const r = await one(`select * from public.term_trial_remaining($1,$2)`, [A4, C]);
    return eq([r.used, r.remaining], [0, 1], 'used/remaining');
  });
  await ok("row 115: term B ('term') books a trial", async () => {
    await as(P);
    const r = await one(`select * from public.book_term_class($1,'trial',$2)`, [await firstSession(T4.slot), C]);
    return `status=${r.status}`;
  });
  await rejects("row 115: term B ('term') refuses a second trial", async () => {
    await as(P);
    const s2 = (await one(`select id from public.activity_sessions where term_slot_id=$1 order by starts_at offset 1 limit 1`, [T4.slot])).id;
    await one(`select * from public.book_term_class($1,'trial',$2)`, [s2, C]);
  }, 'trial session limit');
  await rejects('row 115: the scope only takes ever/term', async () => {
    await as('', 'service_role');
    await q(`update public.terms set trial_scope='forever' where id=$1`, [T4.t]);
  }, 'check');
}

// ---------------- Row 117 ----------------
const A5 = await newActivity('row117');
const T5 = await makeTerm({ activity: A5, name: 'Row 117', start: addDays(sgToday.d, 1), days: [(sgToday.dow + 1) % 7], weeks: 5, extra: { allow_singles: true, single_price_cents: 6000 } });
let E5;
await ok('row 117: a family enrols for the whole term and pays', async () => { E5 = await enrolPaid(T5.slot); });
const C2 = '55555555-5555-5555-5555-555555555555';
let S5;
await ok('row 117: a sibling books one single session and pays', async () => {
  await as('', 'service_role');
  await q(`insert into public.children (id, parent_id, name, date_of_birth) values ($1,$2,'Sib','2023-01-01')`, [C2, P]);
  S5 = (await one(`select id from public.activity_sessions where term_slot_id=$1 and term_session_no=3`, [T5.slot])).id;
  await as(P);
  await one(`select * from public.book_term_class($1,'single',$2)`, [S5, C2]);
  await as('', 'service_role');
  await q(`update public.bookings set status='confirmed', payment_status='paid', amount=60 where session_id=$1 and child_id=$2`, [S5, C2]);
});
await ok('row 117: first session has run', async () => {
  await as('', 'service_role');
  await q(`update public.activity_sessions set starts_at = now() - interval '1 day', ends_at = now() - interval '1 day' + interval '45 min' where term_slot_id=$1 and term_session_no=1`, [T5.slot]);
});
if (!before) {
  await rejects('row 117: someone else cannot delete it', async () => { await as(X); await one(`select public.vendor_delete_term($1)`, [T5.t]); }, 'not authorized');
  await ok('row 117: vendor deletes the published term', async () => {
    await as(V);
    const r = (await one(`select public.vendor_delete_term($1) as r`, [T5.t])).r;
    return eq([r.sessions, r.bookings], [4, 5], 'sessions/bookings cancelled');
  });
  await ok('row 117: term archived, upcoming sessions cancelled, past one kept', async () => {
    const t = await one(`select status from public.terms where id=$1`, [T5.t]);
    const s = await q(`select status, starts_at < now() as past from public.activity_sessions where term_slot_id=$1 order by starts_at`, [T5.slot]);
    eq(t.status, 'archived', 'term');
    return eq(s.map((x) => `${x.past ? 'past' : 'up'}:${x.status}`), ['past:scheduled', 'up:cancelled', 'up:cancelled', 'up:cancelled', 'up:cancelled'], 'sessions');
  });
  await ok('row 117: the family keeps the session that ran, the rest are cancelled', async () => {
    const b = await q(`select b.status, s.starts_at < now() as past from public.bookings b join public.activity_sessions s on s.id=b.session_id where b.term_enrolment_id=$1 order by s.starts_at`, [E5]);
    return eq(b.map((x) => `${x.past ? 'past' : 'up'}:${x.status}`), ['past:confirmed', 'up:cancelled', 'up:cancelled', 'up:cancelled', 'up:cancelled'], 'bookings');
  });
  await ok('row 117: one make-up token for the whole term (4 x $50)', async () => {
    const t = await q(`select amount_cents, balance_cents, term_enrolment_id from public.make_up_tokens where user_id=$1 and origin_booking_id in (select id from public.bookings where term_enrolment_id=$2)`, [P, E5]);
    return eq(t.map((x) => [x.amount_cents, x.balance_cents, x.term_enrolment_id === E5]), [[20000, 20000, true]], 'tokens');
  });
  await ok('row 117: the family gets one notice for the term', async () => {
        const n = await q(`select type, title from public.notifications where user_id=$1 and created_at >= now() - interval '1 minute' and data->>'activity_name' ilike '%117%' and coalesce(data->>'booking_id','') not in (select id::text from public.bookings where child_id = '${C2}') and type in ('class_cancelled','booking_cancelled','make_up_token_issued') order by created_at`, [P]);
    return eq(n.length, 1, 'notices') + ' ' + JSON.stringify(n);
  });
  await ok("row 117: the sibling's single session: its own $60 token and its own notice", async () => {
    const b = await one(`select id, status from public.bookings where session_id=$1 and child_id=$2`, [S5, C2]);
    const t = await q(`select amount_cents, term_enrolment_id from public.make_up_tokens where origin_booking_id=$1`, [b.id]);
    const n = await q(`select title from public.notifications where user_id=$1 and type='class_cancelled' and data->>'booking_id' = $2`, [P, b.id]);
    eq(b.status, 'cancelled', 'booking');
    eq(t.map((x) => [x.amount_cents, x.term_enrolment_id]), [[6000, null]], 'token');
    return eq(n.length, 1, 'notice');
  });
  await rejects('row 117: deleting it again is refused', async () => { await as(V); await one(`select public.vendor_delete_term($1)`, [T5.t]); }, 'already been deleted');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
