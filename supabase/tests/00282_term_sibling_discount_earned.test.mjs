/**
 * Behaviour tests for 00282_term_sibling_discount_earned.sql, on PGlite (nothing touches a real
 * database).
 *
 *   node supabase/tests/00282_term_sibling_discount_earned.test.mjs
 *
 * The 00279 test setup. A sibling discount may only be paid once another child has a confirmed
 * place, or is paid for at full price in the same payment.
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
await ok("00282 applies", async () => { await db.exec(file("00282_term_sibling_discount_earned.sql")); });
await ok("00282 is idempotent (second run)", async () => { await db.exec(file("00282_term_sibling_discount_earned.sql")); });

const discounted = async (pct = 10) => {
  const t = await term({ price: 10000 });
  await q(`update terms set sibling_discount_pct = $2 where id = $1`, [t.T, pct]);
  return t;
};
let families = 0;
const family = async () => {
  const id = `33333333-3333-3333-3333-${String(++families).padStart(12, "0")}`;
  await q(`insert into parent_profiles (id) values ($1)`, [id]);
  const child = async () => (await one(`insert into children (parent_id, name) values ($1, $2) returning id`, [id, "Sib " + (++kids)])).id;
  const join = async (S, c, group = null) => { await asUser(id); return one(`select * from enrol_in_term($1, $2, p_group_id => $3)`, [S, c, group]); };
  return { id, child, join };
};
const flag = async (group) => (await q(`select sibling_discounted d, price_cents p from term_enrolments where booking_group_id = $1 order by price_cents desc`, [group]));
const ids = async (group, child) => (await q(`select id from bookings where booking_group_id = $1 and ($2::uuid is null or child_id = $2) and status <> ${String.fromCharCode(39)}cancelled${String.fromCharCode(39)}`, [group, child])).map((r) => r.id);
const unearned = async (f, seatIds) => (await one(`select term_sibling_discount_unearned($1, $2::uuid[]) u`, [f.id, seatIds])).u;

// Two children, each with their own checkout.
const t1 = await discounted();
const f1 = await family();
const a = await f1.join(t1.S, await f1.child());
const b = await f1.join(t1.S, await f1.child());
await ok("the first child pays full price and is not marked", async () => { const [x] = await flag(a.group_id); eq(x.d, false, "marked"); eq(x.p, 10000, "price"); });
await ok("the second gets 10% off and is marked", async () => { const [x] = await flag(b.group_id); eq(x.d, true, "marked"); eq(x.p, 9000, "price"); });
await ok("paying only the discounted child is refused", async () => { eq(await unearned(f1, await ids(b.group_id)), true, "unearned"); });
await ok("paying the full-price child is fine", async () => { eq(await unearned(f1, await ids(a.group_id)), false, "unearned"); });
await ok("once the first is paid, the second may be paid", async () => { await pay(a.group_id, 25); eq(await unearned(f1, await ids(b.group_id)), false, "unearned"); });

// Both children in one checkout.
const t2 = await discounted();
const f2 = await family();
const c1 = await f2.child(), c2 = await f2.child();
const first = await f2.join(t2.S, c1);
await f2.join(t2.S, c2, first.group_id);
await ok("both children in one payment is fine", async () => { eq(await unearned(f2, await ids(first.group_id)), false, "unearned"); });
await ok("but not the discounted child alone, with the other unpaid", async () => { eq(await unearned(f2, await ids(first.group_id, c2)), true, "unearned"); });
await ok("nor after the full-price place is withdrawn", async () => {
  await q(`update bookings set status = ${String.fromCharCode(39)}cancelled${String.fromCharCode(39)}, cancel_refund_mode = ${String.fromCharCode(39)}refund${String.fromCharCode(39)} where booking_group_id = $1 and child_id = $2`, [first.group_id, c1]);
  eq(await unearned(f2, await ids(first.group_id)), true, "unearned");
});
await ok("two discounted places cannot vouch for each other", async () => {
  const c3 = await f2.child();
  await f2.join(t2.S, c3, first.group_id);
  eq(await unearned(f2, await ids(first.group_id)), true, "unearned");
});

// No discount on the term, and another family.
const t3 = await discounted(0);
const f3 = await family();
await f3.join(t3.S, await f3.child());
const e2 = await f3.join(t3.S, await f3.child());
await ok("a term without a sibling discount marks nothing", async () => { eq((await flag(e2.group_id))[0].d, false, "marked"); eq(await unearned(f3, await ids(e2.group_id)), false, "unearned"); });
await ok("another family’s seats are not judged for this one", async () => { eq(await unearned(f3, await ids(b.group_id)), false, "unearned"); });
await ok("parents cannot call the check", async () => {
  const r = await one(`select has_function_privilege(${String.fromCharCode(39)}authenticated${String.fromCharCode(39)}, ${String.fromCharCode(39)}public.term_sibling_discount_unearned(uuid, uuid[])${String.fromCharCode(39)}, ${String.fromCharCode(39)}execute${String.fromCharCode(39)}) can`);
  eq(r.can, false, "authenticated");
});

for (const r of results) console.log(r);
console.log(`
${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
