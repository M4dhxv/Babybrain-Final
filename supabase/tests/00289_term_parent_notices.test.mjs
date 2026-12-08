/**
 * Behaviour tests for 00289_term_parent_notices.sql, on PGlite (nothing touches a real database).
 *
 *   node supabase/tests/00289_term_parent_notices.test.mjs
 *
 * The 00288 test setup. Covers: one 'term_enrolled' notice for a two-group term, no per-session
 * "cancelled" notices when a parent withdraws under the term's policy, and one make-up token per child
 * when a vendor withdraws a family.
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

await db.exec(file("00288_vendor_term_enrolment_tools.sql"));
await ok("00288 applied", async () => { await db.exec(file("00288_vendor_term_enrolment_tools.sql")); });
await ok("00288 is idempotent (second run)", async () => { await db.exec(file("00288_vendor_term_enrolment_tools.sql")); });
await db.exec(`drop trigger if exists on_provider_booking_received on public.bookings;
  create trigger on_provider_booking_received after insert or update of status on public.bookings
  for each row execute function public.notify_provider_booking_received();`);
// The parent's own confirmation (00257: one 'term_enrolled' per enrolment), under its live trigger.
await db.exec(fn('00257_term_enrolment_management.sql', 'notify_booking_confirmed'));
await db.exec(`drop trigger if exists on_booking_confirmed on public.bookings;
  create trigger on_booking_confirmed after insert or update of status on public.bookings
  for each row execute function public.notify_booking_confirmed();`);


// The live triggers these fixes act on: the parent's confirmation (00257), the cancellation notice (00197),
// and the vendor's withdrawal with its notice mute (00281).
await db.exec(fn('00257_term_enrolment_management.sql', 'notify_booking_confirmed'));
await db.exec(`drop trigger if exists on_booking_confirmed on public.bookings;
  create trigger on_booking_confirmed after insert or update of status on public.bookings
  for each row execute function public.notify_booking_confirmed();`);
await db.exec(fn('00197_free_waitlist.sql', 'notify_booking_cancelled'));
await db.exec(`drop trigger if exists on_booking_cancelled on public.bookings;
  create trigger on_booking_cancelled after update of status on public.bookings
  for each row execute function public.notify_booking_cancelled();`);
await db.exec(`alter table public.activities add column if not exists cancellation_refund_mode text, add column if not exists allow_cancellation boolean, add column if not exists cancellation_cutoff_hours int;
  alter table public.make_up_tokens add column if not exists status text;`).catch(() => {});
await db.exec(`alter table public.notifications add column if not exists email_status text, add column if not exists push_status text;`).catch(() => {});
await db.exec(fn('00281_term_paused_date_and_one_withdrawal_notice.sql', 'term_bulk_cancel_mute'));
await db.exec(fn('00281_term_paused_date_and_one_withdrawal_notice.sql', 'vendor_withdraw_from_term'));
await db.exec(`drop trigger if exists term_bulk_cancel_mute on public.notifications;
  create trigger term_bulk_cancel_mute before insert on public.notifications for each row
  when (new.type in ('class_cancelled', 'make_up_token_issued') and current_setting('bb.term_bulk_cancel', true) = 'on')
  execute function public.term_bulk_cancel_mute();`);

await ok("00289 applies", async () => { await db.exec(file("00289_term_parent_notices.sql")); });
await ok("00289 is idempotent (second run)", async () => { await db.exec(file("00289_term_parent_notices.sql")); });

const count = async (type, user) => (await one(`select count(*)::int n from notifications where type = $1 and user_id = $2`, [type, user])).n;
let fams = 0;
const family = async () => {
  const id = `55555555-5555-5555-5555-${String(++fams).padStart(12, "0")}`;
  await q(`insert into parent_profiles (id, full_name, email) values ($1, 'Fam', $2)`, [id, `f${fams}@example.com`]);
  const c = (await one(`insert into children (parent_id, name, date_of_birth) values ($1, 'Kid', '2022-01-01') returning id`, [id])).id;
  return { id, c };
};

// ---- Row 82: a two-group term sends one 'term_enrolled'
await asUser(VENDOR);
const A2 = (await one(`insert into activities (provider_id, title, slug, price) values ($1, 'Two a week', 'two-a-week', 20) returning id`, [P])).id;
const T2 = (await one(`insert into terms (provider_id, activity_id, name, price_cents, slot_mode) values ($1, $2, 'Flexi', 16000, 'flexible') returning id`, [P, A2])).id;
const G1 = (await one(`insert into term_slot_groups (term_id, name, position) values ($1, 'Mon', 0) returning id`, [T2])).id;
const G2 = (await one(`insert into term_slot_groups (term_id, name, position) values ($1, 'Thu', 1) returning id`, [T2])).id;
const dowOf = async (n) => (await one(`select extract(dow from $1::date + $2::int)::int d`, [start, n])).d;
const pat2 = async (n) => JSON.stringify({ days: [await dowOf(n)], time: '09:00', duration: 45, start, weeks: 4, skip: [], perDay: false, dayTimes: {} });
const S1 = (await one(`insert into term_slots (term_id, group_id, capacity, pattern) values ($1, $2, 6, $3) returning id`, [T2, G1, await pat2(0)])).id;
const S2 = (await one(`insert into term_slots (term_id, group_id, capacity, pattern) values ($1, $2, 6, $3) returning id`, [T2, G2, await pat2(3)])).id;
await one(`select publish_term($1) n`, [T2]);
const f1 = await family();
await asUser(f1.id);
const combo = await one(`select * from enrol_in_term_combo($1::uuid[], $2)`, [[S1, S2], f1.c]);
await pay(combo.group_id, 20);
await ok("a two-group term sends the parent ONE enrolled notice", async () => { eq(await count('term_enrolled', f1.id), 1, 'notices'); });
await ok("that notice lists the dates of both groups", async () => {
  const n = await one(`select jsonb_array_length(data->'dates') d, jsonb_array_length(data->'sessions') s from notifications where type = 'term_enrolled' and user_id = $1`, [f1.id]);
  eq(n.d, 8, 'dates'); eq(n.s, 8, 'sessions');
});
const f1b = await family();
const one1 = await term({ price: 10000 });
await asUser(f1b.id);
const e1 = await one(`select * from enrol_in_term($1, $2)`, [one1.S, f1b.c]);
await pay(e1.group_id, 25);
await ok("a one-group term still sends one notice", async () => { eq(await count('term_enrolled', f1b.id), 1, 'notices'); });

// ---- Row 86: a parent's policy withdrawal sends no per-session notices
const t3 = await term({ price: 10000, withdraw: true });
const f2 = await family();
await asUser(f2.id);
const e2 = await one(`select * from enrol_in_term($1, $2)`, [t3.S, f2.c]);
await pay(e2.group_id, 25);
await asUser(f2.id);
await ok("withdrawing under a credit policy cancels every session", async () => {
  const n = (await one(`select withdraw_from_term($1) n`, [e2.enrolment_id])).n;
  eq(n, 4, 'sessions');
});
await ok("no per-session 'booking_cancelled' notices", async () => { eq(await count('booking_cancelled', f2.id), 0, 'per-session notices'); });
await ok("the one 'term_withdrawn' notice is still sent", async () => { eq(await count('term_withdrawn', f2.id), 1, 'withdrawal notice'); });
// An ordinary self-cancel still notifies.
await asService();
const plainA = (await one(`insert into activities (provider_id, title, slug, price) values ($1, 'Plain2', 'plain2', 20) returning id`, [P])).id;
const plainS = (await one(`insert into activity_sessions (activity_id, starts_at, ends_at, capacity) values ($1, now() + interval '3 days', now() + interval '3 days 1 hour', 5) returning id`, [plainA])).id;
const plainB = (await one(`insert into bookings (user_id, session_id, status) values ($1, $2, 'confirmed') returning id`, [f2.id, plainS])).id;
await q(`update bookings set status = 'cancelled' where id = $1`, [plainB]);
await ok("a plain cancellation still sends its notice", async () => { eq(await count('booking_cancelled', f2.id), 1, 'notices'); });

// ---- Row 85: a vendor's withdrawal with credit gives one token
const t4 = await term({ price: 10000 });
const f3 = await family();
await asUser(f3.id);
const e3 = await one(`select * from enrol_in_term($1, $2)`, [t4.S, f3.c]);
await pay(e3.group_id, 25);
await asUser(VENDOR);
await ok("the vendor withdraws the family with make-up credit", async () => {
  const n = (await one(`select vendor_withdraw_from_term($1, 'refund', null) n`, [e3.enrolment_id])).n;
  eq(n, 4, 'sessions');
});
await ok("ONE make-up token for the whole withdrawal, worth all four sessions", async () => {
  const r = await q(`select amount_cents, balance_cents from make_up_tokens where user_id = $1`, [f3.id]);
  eq(r.length, 1, 'tokens'); eq(r[0].amount_cents, 10000, 'amount'); eq(r[0].balance_cents, 10000, 'balance');
});
await ok("the parent's one summary states the total", async () => {
  const n = await one(`select count(*)::int c, max(data->>'credit_cents') cents from notifications where type = 'class_cancelled' and user_id = $1`, [f3.id]);
  eq(n.c, 1, 'notices'); eq(n.cents, '10000', 'credit');
});
await ok("a later single cancellation still makes its own token", async () => {
  await asService();
  const b = (await one(`insert into bookings (user_id, session_id, status, payment_status, amount) values ($1, $2, 'confirmed', 'paid', 20) returning id`, [f3.id, plainS])).id;
  await q(`update bookings set status = 'cancelled', cancel_refund_mode = 'refund', cancelled_by = $2 where id = $1`, [b, VENDOR]);
  eq((await one(`select count(*)::int n from make_up_tokens where user_id = $1`, [f3.id])).n, 2, 'tokens');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
