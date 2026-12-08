/**
 * Behaviour tests for 00288_vendor_term_enrolment_tools.sql, on PGlite (nothing touches a real
 * database).
 *
 *   node supabase/tests/00288_vendor_term_enrolment_tools.test.mjs
 *
 * The 00282 test setup. Covers: one vendor email per term enrolment, the make-up token list's new
 * columns and the expiry guard, and a vendor adding a family to a term (paid outside / pay link).
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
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
    add column if not exists wix_removed_at timestamptz;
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
  create function public.return_make_up_credit(p_booking uuid, p_hold uuid, p_statuses text[]) returns int language sql as $$ select 0 $$;
  create function public.test_booking_provider() returns trigger language plpgsql as $$
  begin
    select a.provider_id into new.provider_id from public.activity_sessions s
      join public.activities a on a.id = s.activity_id where s.id = new.session_id;
    return new;
  end $$;
  create trigger test_booking_provider before insert on public.bookings for each row execute function public.test_booking_provider();
`);

await db.exec(file('00256_term_enrolment.sql'));
// The live rule that a vendor cancel with nothing back needs a reason (00099), under its real trigger name:
// it has to run before 00279's free-seat trigger, which Postgres decides by name.
await db.exec(fn('00099_cancellation_refund_mode.sql', 'require_reason_for_no_refund_cancel'));
await db.exec(`create trigger before_booking_cancel_require_reason before update of status on public.bookings
  for each row execute function public.require_reason_for_no_refund_cancel();`);
await db.exec(stub257);
for (const n of [
  '00259_term_single_waitlist', '00260_term_place_waitlist', '00261_term_waitlist_vendor', '00262_term_waitlist_closing',
  '00263_term_withdraw_reschedule_leave', '00264_term_slot_groups', '00269_term_waitlist_pairs_and_used_trials',
  '00274_term_withdrawal_policy', '00275_term_group_offers', '00277_term_function_order_guard',
  '00278_term_early_price_and_cancel_guard',
]) await db.exec(file(`${n}.sql`));

await db.exec(fn('00250_activity_locations_and_day_prices.sql', 'effective_session_price'));
await db.exec(fn('00258_single_location_day_prices_on_activity.sql', 'session_price'));
await db.exec(fn('00188_block_cancel_event_course.sql', 'cancel_booking'));
await db.exec(fn('00160_lock_reschedule_target_session.sql', 'reschedule_booking'));
await db.exec(fn('00180_atomic_paid_seat_confirm_and_waitlist_lock.sql', 'confirm_paid_booking_seats'));
// The newest compensation function this branch has: 00276 (make-up credit) is not on every term branch.
const compensation = readdirSync(fileURLToPath(new URL('../migrations/', import.meta.url))).sort()
  .filter((n) => n.endsWith('.sql') && file(n).toLowerCase().includes('create or replace function public.compensate_cancelled_booking()')).pop();
await db.exec(fn(compensation, 'compensate_cancelled_booking'));
await db.exec(`create trigger after_booking_cancel_compensate after update of status on public.bookings
  for each row execute function public.compensate_cancelled_booking();`);

const P = (await one(`insert into providers (business_name) values ('Little Fish') returning id`)).id;
const VENDOR = '11111111-1111-1111-1111-111111111111';
const PA = '22222222-2222-2222-2222-222222222222';
await q(`insert into provider_members (user_id, provider_id) values ($1, $2)`, [VENDOR, P]);
await q(`insert into parent_profiles (id) values ($1)`, [PA]);
let kids = 0;
const kid = async () => (await one(`insert into children (parent_id, name) values ($1, $2) returning id`, [PA, `Kid ${++kids}`])).id;
const start = (await one(`select to_char((now() at time zone 'Asia/Singapore')::date + 8, 'YYYY-MM-DD') d`)).d;
const dow = (await one(`select extract(dow from $1::date)::int d`, [start])).d;
const pattern = JSON.stringify({ days: [dow], time: '09:00', duration: 45, start, weeks: 4, skip: [], perDay: false, dayTimes: {} });

let acts = 0;
/** One published term with one slot of four sessions. Prices in cents. */
async function term({ price = 10000, single = null, trial = null, offerTerm = true, withdraw = null, dayPrices = {} } = {}) {
  await asUser(VENDOR);
  const name = `A${++acts}`;
  const A = (await one(`insert into activities (provider_id, title, slug, price, day_prices) values ($1, $2, $2, 20, $3) returning id`, [P, name, JSON.stringify(dayPrices)])).id;
  const T = (await one(
    `insert into terms (provider_id, activity_id, name, price_cents, allow_singles, single_price_cents, allow_trial, trial_price_cents, withdraw_allowed, withdraw_refund_mode)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [P, A, name, price, single != null, single ?? 0, trial != null, trial ?? 0, withdraw, withdraw ? 'credit' : null])).id;
  const S = (await one(
    `insert into term_slots (term_id, capacity, pattern, offer_term, offer_single, offer_trial, offer_package, single_price_cents, trial_price_cents)
     values ($1, 6, $2, $3, $4, $5, false, $6, $7) returning id`,
    [T, pattern, offerTerm, single != null, trial != null, single ?? 0, trial ?? 0])).id;
  await one(`select publish_term($1) n`, [T]);
  return { A, T, S };
}
const sessions = (S) => q(`select id, price from activity_sessions where term_slot_id = $1 order by starts_at`, [S]);
const allPriced = async (S) => { const s = await sessions(S); if (!s.every((x) => Number(x.price) > 0)) throw new Error(`session prices ${s.map((x) => x.price)}`); return `${s[0].price} each`; };
const single = async (S, k = 'single') => { const c = await kid(); await asUser(PA); const [s] = await sessions(S); await one(`select * from book_term_class($1, $2, $3)`, [s.id, k, c]); return one(`select id, status, payment_status from bookings where child_id = $1`, [c]); };
const enrol = async (S) => { const c = await kid(); await asUser(PA); return one(`select * from enrol_in_term($1, $2)`, [S, c]); };
const seats = (group) => q(`select id, status, payment_status, amount from bookings where booking_group_id = $1 order by id`, [group]);
const pay = async (group, amount) => {
  await asService();
  await q(`update bookings set amount = $2 where booking_group_id = $1`, [group, amount]);
  await q(`select * from confirm_paid_booking_seats($1::uuid[], 'pi_test')`, [(await seats(group)).map((s) => s.id)]);
};
const tokens = async (ids) => (await one(`select count(*)::int n from make_up_tokens where origin_booking_id = any($1::uuid[])`, [ids])).n;

await db.exec(file("00279_term_money_guards.sql"));
await db.exec(`create role service_role`).catch(() => {});
await db.exec(file("00282_term_sibling_discount_earned.sql"));
// What 00288 reads from later migrations, as stubs: 00286's token link on term_withdrawals, 00228's sibling check.
await db.exec(`
  alter table public.term_withdrawals add column if not exists make_up_token_id uuid;
  alter table public.make_up_tokens add column if not exists created_at timestamptz default now();
  alter table public.term_waitlist add column if not exists combo_slot_ids uuid[];
`);
await db.exec(fn('00228_one_notification_per_multi_ticket_booking.sql', 'group_sibling_notified'));
// Supabase's auth.uid() reads the request's JWT claim first, which is what vendor_enrol_in_term sets.
await db.exec(`create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('test.uid', true), ''))::uuid $$;`);
await db.exec(`create table if not exists public.term_credits (id uuid primary key default gen_random_uuid())`).catch(() => {});

await ok("00288 applies", async () => { await db.exec(file("00288_vendor_term_enrolment_tools.sql")); });
await ok("00288 is idempotent (second run)", async () => { await db.exec(file("00288_vendor_term_enrolment_tools.sql")); });
await db.exec(`drop trigger if exists on_provider_booking_received on public.bookings;
  create trigger on_provider_booking_received after insert or update of status on public.bookings
  for each row execute function public.notify_provider_booking_received();`);
// The parent's own confirmation (00257: one 'term_enrolled' per enrolment), under its live trigger.
await db.exec(fn('00257_term_enrolment_management.sql', 'notify_booking_confirmed'));
await db.exec(`drop trigger if exists on_booking_confirmed on public.bookings;
  create trigger on_booking_confirmed after insert or update of status on public.bookings
  for each row execute function public.notify_booking_confirmed();`);

const vendorMail = async (type) => (await one(`select count(*)::int n from notifications where type = $1`, [type])).n;
let families = 0;
const family = async (email) => {
  const id = `44444444-4444-4444-4444-${String(++families).padStart(12, "0")}`;
  await q(`insert into parent_profiles (id, full_name, email) values ($1, $2, $3)`, [id, 'Parent ' + families, email]);
  const child = async () => (await one(`insert into children (parent_id, name, date_of_birth) values ($1, $2, '2022-01-01') returning id`, [id, "Kid F" + (++kids)])).id;
  return { id, child };
};

// ---- Row 70: one vendor email per enrolment
const t1 = await term({ price: 10000 });
const fa = await family('a@example.com');
const ca = await fa.child();
await asUser(fa.id);
const ea = await one(`select * from enrol_in_term($1, $2)`, [t1.S, ca]);
await pay(ea.group_id, 25);
await ok("a paid term enrolment sends the vendor one 'provider_term_enrolled'", async () => {
  eq(await vendorMail('provider_term_enrolled'), 1, 'term emails');
  eq(await vendorMail('provider_booking_received'), 0, 'per-session emails');
});
await ok("the vendor email lists every date", async () => {
  const n = await one(`select jsonb_array_length(data->'dates') d, data->>'term_name' t from notifications where type = 'provider_term_enrolled'`);
  eq(n.d, 4, 'dates'); eq(n.t, 'A1', 'term name');
});
await ok("no 'activity is full' nudge for term seats", async () => { eq(await vendorMail('provider_activity_full'), 0, 'full'); });

// A plain session booking still sends 'provider_booking_received'; a manual one sends nothing (00184).
await asService();
const plainAct = (await one(`insert into activities (provider_id, title, slug, price) values ($1, 'Plain', 'plain', 20) returning id`, [P])).id;
const plainSes = (await one(`insert into activity_sessions (activity_id, starts_at, ends_at, capacity) values ($1, now() + interval '3 days', now() + interval '3 days 1 hour', 5) returning id`, [plainAct])).id;
await q(`insert into bookings (user_id, session_id, status) values ($1, $2, 'confirmed')`, [fa.id, plainSes]);
await q(`insert into bookings (user_id, session_id, status, guest_name) values (null, $1, 'confirmed', 'Walk-in')`, [plainSes]);
await ok("a parent's session booking still emails the vendor once; a manual one does not", async () => {
  eq(await vendorMail('provider_booking_received'), 1, 'booking emails');
});

// ---- Row 76: vendor adds a family
const t2 = await term({ price: 9000 });
const fb = await family('B@Example.com');
const cb = await fb.child();
await asUser(VENDOR);
await ok("vendor_find_parent matches the email exactly (case-insensitive) and lists children", async () => {
  const r = await one(`select * from vendor_find_parent($1, 'b@example.com')`, [P]);
  eq(r.parent_id, fb.id, 'parent'); eq(r.children.length, 1, 'children');
});
await ok("vendor_find_parent finds nothing for a partial email", async () => {
  eq((await q(`select * from vendor_find_parent($1, 'example.com')`, [P])).length, 0, 'rows');
});
await asUser(PA);
await rejects("a parent can't look parents up", () => q(`select * from vendor_find_parent($1, 'b@example.com')`, [P]), 'not authorized');
await rejects("a parent can't enrol another family", () => q(`select vendor_enrol_in_term($1::uuid[], $2, $3, true)`, [[t2.S], fb.id, cb]), 'not authorized');

const mailsBefore = await vendorMail('provider_term_enrolled');
await asUser(VENDOR);
await ok("paid outside: the family is enrolled and every seat confirmed and paid", async () => {
  const r = (await one(`select vendor_enrol_in_term($1::uuid[], $2, $3, true) r`, [[t2.S], fb.id, cb])).r;
  eq(r, 'enrolled', 'result');
  const s = await q(`select b.status, b.payment_status, b.amount, b.user_id from bookings b join term_enrolments e on e.id = b.term_enrolment_id where e.child_id = $1`, [cb]);
  eq(s.length, 4, 'seats');
  if (!s.every((x) => x.status === 'confirmed' && x.payment_status === 'paid' && x.user_id === fb.id)) throw new Error(JSON.stringify(s));
  const total = s.reduce((n, x) => n + Math.round(Number(x.amount) * 100), 0);
  eq(total, 9000, 'amounts add up to the term price');
});
await ok("the vendor's own enrolment sends them no email", async () => { eq(await vendorMail('provider_term_enrolled'), mailsBefore, 'term emails'); });
await ok("the parent is told they are enrolled", async () => {
  eq((await one(`select count(*)::int n from notifications where type = 'term_enrolled' and user_id = $1`, [fb.id])).n, 1, 'parent emails');
});
await ok("auth is back to the vendor afterwards", async () => { eq((await one(`select auth.uid() u`)).u, VENDOR, 'uid'); });
await rejects("enrolling the same child twice is refused", () => q(`select vendor_enrol_in_term($1::uuid[], $2, $3, true)`, [[t2.S], fb.id, cb]), 'already enrolled');
await ok("auth is back to the vendor after a refusal too", async () => { eq((await one(`select auth.uid() u`)).u, VENDOR, 'uid'); });
const other = await fa.child();
await rejects("a child from another family is refused", () => q(`select vendor_enrol_in_term($1::uuid[], $2, $3, true)`, [[t2.S], fb.id, other]), "not on this parent");

await ok("pay link: a waitlist entry is offered and the parent is sent the link", async () => {
  const c2 = await fb.child();
  await asUser(VENDOR);
  const before = await vendorMail('provider_term_waitlist_joined');
  const r = (await one(`select vendor_enrol_in_term($1::uuid[], $2, $3, false) r`, [[t2.S], fb.id, c2])).r;
  eq(r, 'offered', 'result');
  const w = await one(`select status, vendor_offered from term_waitlist where child_id = $1`, [c2]);
  eq(w.status, 'waiting', 'status'); eq(w.vendor_offered, true, 'offered');
  eq((await one(`select count(*)::int n from notifications where type = 'term_waitlist_offer' and user_id = $1`, [fb.id])).n, 1, 'offer email');
  eq(await vendorMail('provider_term_waitlist_joined'), before, 'no waitlist-joined email to the vendor');
});

// ---- Rows 69, 72, 74: token list and expiry guard
await asService();
const tokPay = (await one(`insert into make_up_tokens (provider_id, user_id, status, auto_issued, amount_cents, balance_cents) values ($1, $2, 'issued', true, 2500, 2500) returning id`, [P, fa.id])).id;
await q(`insert into notifications (user_id, type, data) values ($1, 'make_up_token_issued', jsonb_build_object('token_id', $2::text, 'reason', 'waitlist_race'))`, [fa.id, tokPay]);
const tokAuto = (await one(`insert into make_up_tokens (provider_id, user_id, status, auto_issued, amount_cents, balance_cents) values ($1, $2, 'issued', true, 2500, 2500) returning id`, [P, fa.id])).id;
const tokTerm = (await one(`insert into make_up_tokens (provider_id, user_id, status, auto_issued, amount_cents, balance_cents) values ($1, $2, 'issued', true, 9000, 9000) returning id`, [P, fb.id])).id;
const enrolB = (await one(`select id from term_enrolments where child_id = $1`, [cb])).id;
await q(`insert into term_withdrawals (term_id, enrolment_id, provider_id, user_id, outcome, status, paid_cents, credit_cents, make_up_token_id) values ($1, $2, $3, $4, 'credit', 'credit_issued', 9000, 9000, $5)`, [t2.T, enrolB, P, fb.id, tokTerm]);
await asUser(VENDOR);
await ok("the token list labels a term withdrawal credit with its term", async () => {
  const r = await one(`select origin_kind, origin_term_name, origin_activity_title, expiry_locked from provider_make_up_tokens($1, true) where token_id = $2`, [P, tokTerm]);
  eq(r.origin_kind, 'term_withdrawal', 'kind'); eq(r.origin_term_name, 'A2', 'term'); eq(r.origin_activity_title, 'A2', 'activity'); eq(r.expiry_locked, false, 'locked');
});
await ok("a token made from a payment is marked locked", async () => {
  const r = await one(`select origin_kind, expiry_locked from provider_make_up_tokens($1, true) where token_id = $2`, [P, tokPay]);
  eq(r.origin_kind, 'payment', 'kind'); eq(r.expiry_locked, true, 'locked');
});
await ok("the vendor can now set an expiry on an automatic token", async () => {
  await q(`update make_up_tokens set expires_at = now() + interval '30 days' where id = $1`, [tokAuto]);
  eq((await one(`select expires_at is not null e from make_up_tokens where id = $1`, [tokAuto])).e, true, 'expiry set');
});
await rejects("but not on one made from the parent's payment", () => q(`update make_up_tokens set expires_at = now() + interval '30 days' where id = $1`, [tokPay]), "own payment");
await ok("the server can still change it", async () => {
  await asService();
  await q(`update make_up_tokens set expires_at = null where id = $1`, [tokPay]);
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
