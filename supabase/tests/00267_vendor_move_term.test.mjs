/**
 * Behaviour tests for 00267_vendor_move_counts_party_on_one_session.sql, run against an
 * in-process Postgres (PGlite) — no database, no Docker, nothing touches production.
 *
 *   npm i --no-save @electric-sql/pglite
 *   node supabase/tests/00267_vendor_move_term.test.mjs
 *
 * Same stand-in tables as the 00263 test (read from that file) and the term migrations up to
 * 00279, so the two later guards on a booking's session (00263, 00279) are in place. Shows the
 * 2 Nov refusal with the old function (00249), then the move working with 00267.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const file = (n) => read(`../migrations/${n}`);
const src = read('./00263_term_withdraw_reschedule_leave.test.mjs');
const stub = src.match(/const stub = `([\s\S]*?)`;\n/)[1];
const stub257 = src.match(/const stub257 = `([\s\S]*?)`;\n/)[1];

/** One function's `create or replace` statement, lifted whole from a migration. */
function fn(migration, name) {
  const sql = file(migration);
  const start = sql.search(new RegExp(`create or replace function public\\.${name}\\s*\\(`, 'i'));
  if (start < 0) throw new Error(`${name} not found in ${migration}`);
  const open = /\bas\s+(\$[a-z_]*\$)/i.exec(sql.slice(start));
  const bodyFrom = start + open.index + open[0].length;
  const close = sql.indexOf(open[1], bodyFrom);
  return sql.slice(start, sql.indexOf(';', close + open[1].length) + 1);
}

const db = new PGlite();
let pass = 0, fail = 0;
const results = [];
const asUser = async (uid, role = 'authenticated') =>
  db.query(`select set_config('test.uid', $1, false), set_config('test.role', $2, false)`, [uid ?? '', role]);
// The API calls the move with the service role (/api/vendor/bookings/reschedule).
const asService = () => asUser(null, 'service_role');
async function ok(name, run) {
  try { const v = await run(); results.push(`PASS  ${name}${v ? '  -> ' + v : ''}`); pass++; }
  catch (e) { results.push(`FAIL  ${name}  -> ${e.message}`); fail++; }
}
async function rejects(name, run, match) {
  try { await run(); results.push(`FAIL  ${name}  -> did not raise`); fail++; }
  catch (e) {
    if (match && !String(e.message).includes(match)) { results.push(`FAIL  ${name}  -> wrong error: ${e.message}`); fail++; }
    else { results.push(`PASS  ${name}  -> ${e.message}`); pass++; }
  }
}
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const eq = (a, b, what) => { if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`); };

await db.exec(stub);
await db.exec(`
  alter table public.activity_sessions
    add column if not exists allow_cancellation boolean, add column if not exists cancellation_refund_mode text,
    add column if not exists allow_rescheduling boolean, add column if not exists reschedule_cutoff_hours int,
    add column if not exists bookings_paused boolean default false;
  alter table public.activities
    add column if not exists monthly_billing_enabled boolean not null default false,
    add column if not exists terms_enabled boolean not null default false,
    add column if not exists allow_rescheduling boolean default true,
    add column if not exists reschedule_cutoff_hours int default 0,
    add column if not exists day_prices jsonb not null default '{}'::jsonb,
    add column if not exists is_published boolean default true,
    add column if not exists archived_at timestamptz,
    add column if not exists wix_missing_since timestamptz,
    add column if not exists wix_removed_at timestamptz,
    add column if not exists location_id uuid,
    add column if not exists address text;
  alter table public.provider_locations add column if not exists name text, add column if not exists address text;
  alter table public.bookings
    add column if not exists provider_id uuid, add column if not exists stripe_payment_intent text;
  alter table public.make_up_tokens
    add column if not exists provider_id uuid, add column if not exists user_id uuid,
    add column if not exists child_id uuid, add column if not exists origin_booking_id uuid,
    add column if not exists issued_by uuid, add column if not exists expires_at timestamptz,
    add column if not exists auto_issued boolean, add column if not exists amount_cents int,
    add column if not exists balance_cents int;
  create table public.make_up_token_spends (booking_id uuid, status text);
  create table public.package_purchases (id uuid primary key, package_id uuid, status text, expires_at timestamptz, credits_remaining int);
  create table public.packages (id uuid primary key, activity_ids uuid[]);
`);

await db.exec(file('00256_term_enrolment.sql'));
await db.exec(stub257);
for (const n of [
  '00259_term_single_waitlist', '00260_term_place_waitlist', '00261_term_waitlist_vendor', '00262_term_waitlist_closing',
  '00263_term_withdraw_reschedule_leave', '00264_term_slot_groups', '00269_term_waitlist_pairs_and_used_trials',
  '00274_term_withdrawal_policy', '00275_term_group_offers', '00277_term_function_order_guard',
  '00278_term_early_price_and_cancel_guard',
]) await db.exec(file(`${n}.sql`));
await db.exec(fn('00250_activity_locations_and_day_prices.sql', 'effective_session_price'));
await db.exec(fn('00258_single_location_day_prices_on_activity.sql', 'session_price'));
await db.exec(fn('00209_change_notification_details.sql', 'change_when'));
await db.exec(fn('00209_change_notification_details.sql', 'change_venue'));
await db.exec(file('00279_term_money_guards.sql'));
// The function as it was on 2 Nov.
await db.exec(fn('00249_vendor_reschedule_and_pack_booking.sql', 'vendor_reschedule_booking'));

const P = (await one(`insert into providers (business_name) values ('Little Fish') returning id`)).id;
const VENDOR = '11111111-1111-1111-1111-111111111111';
const PA = '22222222-2222-2222-2222-222222222222';
await q(`insert into provider_members (user_id, provider_id) values ($1, $2)`, [VENDOR, P]);
await q(`insert into parent_profiles (id) values ($1)`, [PA]);
let kids = 0;
const kid = async () => (await one(`insert into children (parent_id, name) values ($1, $2) returning id`, [PA, `Kid ${++kids}`])).id;
const start = (await one(`select to_char((now() at time zone 'Asia/Singapore')::date + 8, 'YYYY-MM-DD') d`)).d;
const dow = (await one(`select extract(dow from $1::date)::int d`, [start])).d;
const pattern = (time) => JSON.stringify({ days: [dow], time, duration: 45, start, weeks: 8, skip: [], perDay: false, dayTimes: {} });

// One term, two times on the same day, eight weeks each, six places a session.
await asUser(VENDOR);
const A = (await one(`insert into activities (provider_id, title, slug, price) values ($1, 'Swim', 'swim', 20) returning id`, [P])).id;
const T = (await one(`insert into terms (provider_id, activity_id, name, price_cents) values ($1, $2, 'Term 1', 16000) returning id`, [P, A])).id;
const slot = async (time) => (await one(
  `insert into term_slots (term_id, capacity, pattern, offer_term, offer_single, offer_trial, offer_package, single_price_cents, trial_price_cents)
   values ($1, 6, $2, true, false, false, false, 0, 0) returning id`, [T, pattern(time)])).id;
const S1 = await slot('09:00');
const S2 = await slot('13:00');
await one(`select publish_term($1) n`, [T]);
const sessions = (S) => q(`select id from activity_sessions where term_slot_id = $1 order by starts_at`, [S]);
const morning = await sessions(S1);
const afternoon = await sessions(S2);

const child = await kid();
await asUser(PA);
const enrolment = await one(`select * from enrol_in_term($1, $2)`, [S1, child]);
await asService();
await q(`update bookings set status = 'confirmed', payment_status = 'paid', amount = 20 where booking_group_id = $1`, [enrolment.group_id]);
const seatOn = async (session) => (await one(`select id from bookings where booking_group_id = $1 and session_id = $2`, [enrolment.group_id, session])).id;
const held = async () => (await q(`select session_id from bookings where booking_group_id = $1 and status = 'confirmed'`, [enrolment.group_id])).map((r) => r.session_id);
const move = async (booking, session, raise = false) => {
  await asService();
  return one(`select * from vendor_reschedule_booking($1, $2, $3, $4)`, [P, booking, session, raise]);
};

const first = await seatOn(morning[0].id);
await rejects('before: the old function refuses a term session as "full"', () => move(first, afternoon[0].id),
  'That session is full (0 of 6 places taken). Raise its capacity to move this party there.');

await ok('00267 applies', async () => { await db.exec(file('00267_vendor_move_counts_party_on_one_session.sql')); });
await ok('00267 is idempotent (second run)', async () => { await db.exec(file('00267_vendor_move_counts_party_on_one_session.sql')); });

await ok("one term session moves to another time's session with room", async () => {
  const r = await move(first, afternoon[0].id);
  eq(r.moved, 1, 'moved');
  eq(r.capacity_raised, 0, 'raised');
});
await ok('only that session moved; the other seven stay where they were', async () => {
  const on = await held();
  eq(on.length, 8, 'seats');
  eq(on.includes(afternoon[0].id), true, 'on the new session');
  eq(on.includes(morning[0].id), false, 'off the old session');
  eq(morning.slice(1).every((s) => on.includes(s.id)), true, 'rest unchanged');
});
const ordinary = async (days, capacity) => (await one(
  `insert into activity_sessions (activity_id, starts_at, ends_at, capacity, price)
   values ($1, now() + make_interval(days => $2), now() + make_interval(days => $2, hours => 1), $3, 20) returning id`, [A, days, capacity])).id;
await ok('a term session can also move to a date outside the term', async () => {
  eq((await move(await seatOn(morning[1].id), await ordinary(40, 6))).moved, 1, 'moved');
});
await ok('the parent is told about the move', async () => {
  eq((await one(`select count(*)::int n from notifications where user_id = $1 and type = 'session_rescheduled'`, [PA])).n, 2, 'notices');
});

const full = await ordinary(41, 1);
const other = await kid();
await q(`insert into bookings (user_id, session_id, child_id, status) values ($1, $2, $3, 'confirmed')`, [PA, full, other]);
await rejects('a session with no room is still refused, as one booking not a party', async () => move(await seatOn(morning[2].id), full),
  'That session is full (1 of 1 places taken). Raise its capacity to move this booking there.');

// An ordinary booking for two children on one session still moves together.
const from = await ordinary(42, 6);
const to = await ordinary(43, 6);
const group = (await one(`select gen_random_uuid() g`)).g;
await asService();
const pair = [];
for (const c of [await kid(), await kid()]) {
  pair.push((await one(`insert into bookings (user_id, session_id, child_id, booking_group_id, status) values ($1, $2, $3, $4, 'confirmed') returning id`, [PA, from, c, group])).id);
}
await ok('two children on one booking still move together', async () => {
  eq((await move(pair[0], to)).moved, 2, 'moved');
  eq((await one(`select count(*)::int n from bookings where booking_group_id = $1 and session_id = $2`, [group, to])).n, 2, 'both there');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
