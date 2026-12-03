/**
 * Behaviour tests for 00281_term_paused_date_and_one_withdrawal_notice.sql, on PGlite (nothing
 * touches a real database).
 *
 *   node supabase/tests/00281_term_paused_date_and_one_withdrawal_notice.test.mjs
 *
 * The 00279 test setup, plus the REAL per-booking check (00193) and cancellation notice (00197).
 * Checks that a paused date blocks one-off bookings but not a whole-term enrolment, and that a
 * vendor withdrawal sends one message, not one per session.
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
await db.exec(`
  alter table public.providers add column if not exists status text default "active";
  alter table public.activities add column if not exists info_request_enabled boolean default false;
`.replace(/"active"/, String.fromCharCode(39)+"active"+String.fromCharCode(39)));
await db.exec(fn("00193_booking_cutoff_message.sql", "enforce_booking_insert_defaults"));
await db.exec(`create trigger before_booking_insert_defaults before insert on public.bookings
  for each row execute function public.enforce_booking_insert_defaults();`);
await db.exec(fn("00197_free_waitlist.sql", "notify_booking_cancelled"));
await db.exec(`create trigger on_booking_cancelled after update of status on public.bookings
  for each row execute function public.notify_booking_cancelled();`);

const pauseSecond = async (S) => { const s = await sessions(S); await q(`update activity_sessions set bookings_paused = true where id = $1`, [s[1].id]); return s[1].id; };
const notes = (types) => q(`select type, title, body, data from notifications where user_id = $1 and type = any($2::text[]) order by created_at`, [PA, types]);
const clear = () => q(`delete from notifications`);
const CANCEL = ["class_cancelled", "make_up_token_issued"];

// ---------------------------------------------------------------- 10. paused date
const a = await term({ price: 10000, single: 2500 });
await pauseSecond(a.S);
await rejects("10: before 00281, one paused date blocks the whole-term enrolment", () => enrol(a.S), "currently paused");

await ok("00281 applies", async () => { await db.exec(file("00281_term_paused_date_and_one_withdrawal_notice.sql")); });
await ok("00281 is idempotent (second run)", async () => { await db.exec(file("00281_term_paused_date_and_one_withdrawal_notice.sql")); });

await ok("10: now the whole term can be enrolled, the paused date included", async () => {
  const e = await enrol(a.S);
  eq((await seats(e.group_id)).length, 4, "seats");
});
await rejects("10: a single booking on the paused date is still refused", async () => {
  const c = await kid(); await asUser(PA); const [, second] = await sessions(a.S);
  await one(`select * from book_term_class($1, $2, $3)`, [second.id, "single", c]);
}, "currently paused");
await ok("10: a single booking on another date of that term still works", async () => { eq((await single(a.S)).status, "pending", "status"); });
await rejects("10: pausing the whole activity still stops enrolment", async () => {
  const p = await term({ price: 10000 });
  await q(`update activities set bookings_paused = true where id = $1`, [p.A]);
  await enrol(p.S);
}, "currently paused");
await rejects("10: an ordinary paused session is still closed to parents", async () => {
  const [s] = await sessions(a.S);
  const A = (await one(`select activity_id a from activity_sessions where id = $1`, [s.id])).a;
  const id = (await one(`insert into activity_sessions (activity_id, starts_at, ends_at, price, bookings_paused) values ($1, now() + interval ${String.fromCharCode(39)}3 days${String.fromCharCode(39)}, now() + interval ${String.fromCharCode(39)}4 days${String.fromCharCode(39)}, 20, true) returning id`, [A])).id;
  await asUser(PA);
  await q(`insert into bookings (user_id, session_id) values ($1, $2)`, [PA, id]);
}, "currently paused");

// ---------------------------------------------------------------- 11. one message per withdrawal
const enrolled = async () => {
  const t = await term({ price: 10000 });
  const e = await enrol(t.S);
  await pay(e.group_id, 25);
  const row = await one(`select id from term_enrolments where booking_group_id = $1`, [e.group_id]);
  await clear();
  return { ...t, group: e.group_id, enrolment: row.id };
};

const w = await enrolled();
await ok("11: a vendor withdrawal cancels every session", async () => {
  await asUser(VENDOR);
  eq((await one(`select vendor_withdraw_from_term($1, $2, null) n`, [w.enrolment, "refund"])).n, 4, "cancelled");
});
await ok("11: and sends one message, not one per session", async () => {
  const n = await notes(CANCEL);
  eq(n.length, 1, "notices");
  eq(n[0].type, "class_cancelled", "type");
  eq(n[0].data.sessions, 4, "sessions");
  // What the tokens hold. They carry a dollar value from 00276, which not every term branch has.
  const held = (await one(`select coalesce(sum(amount_cents), 0)::int n from make_up_tokens where origin_booking_id = any($1::uuid[])`, [(await seats(w.group)).map((x) => x.id)])).n;
  if (readdirSync(fileURLToPath(new URL("../migrations/", import.meta.url))).some((f) => f.startsWith("00276_"))) eq(held, 10000, "tokens held");
  eq(n[0].data.credit_cents, held, "credit");
  return n[0].body;
});
await ok("11: every paid seat still got its make-up token", async () => { eq(await tokens((await seats(w.group)).map((s) => s.id)), 4, "tokens"); });

const x = await enrolled();
await ok("11: with no refund, one message that says so, and no credit", async () => {
  await asUser(VENDOR);
  await one(`select vendor_withdraw_from_term($1, $2, $3) n`, [x.enrolment, "none", "Moved away"]);
  const n = await notes(CANCEL);
  eq(n.length, 1, "notices");
  eq(n[0].data.credit_cents, 0, "credit");
  eq(n[0].data.reason, "Moved away", "reason");
  return n[0].body;
});
await ok("11: withdrawing again sends nothing", async () => {
  await clear(); await asUser(VENDOR);
  eq((await one(`select vendor_withdraw_from_term($1, $2, $3) n`, [x.enrolment, "none", "Again"])).n, 0, "cancelled");
  eq((await notes(CANCEL)).length, 0, "notices");
});
await rejects("11: a parent still cannot use the vendor withdrawal", async () => {
  await asUser(PA);
  await one(`select vendor_withdraw_from_term($1, $2, null) n`, [x.enrolment, "refund"]);
}, "not authorized");
await ok("11: cancelling one session by the vendor still notifies as before", async () => {
  const y = await enrolled();
  await asUser(VENDOR);
  const [first] = await seats(y.group);
  await q(`update bookings set status = $2, cancel_refund_mode = $3, cancelled_by = $4 where id = $1`, [first.id, "cancelled", "refund", VENDOR]);
  eq((await notes(["class_cancelled"])).length, 1, "class notices");
  eq((await notes(["make_up_token_issued"])).length, 1, "token notices");
});

for (const r of results) console.log(r);
console.log(`
${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
