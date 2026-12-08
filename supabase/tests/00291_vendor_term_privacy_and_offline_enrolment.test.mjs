/**
 * Behaviour tests for 00291_vendor_term_privacy_and_offline_enrolment.sql, on PGlite (nothing touches a
 * real database).
 *
 *   node supabase/tests/00291_vendor_term_privacy_and_offline_enrolment.test.mjs
 *
 * The 00288 test setup, plus the provider's terms (00044) and the booking checks (00281) as they run on a
 * booking. A family the vendor adds as paid outside BabyBrain accepts and answers nothing; a parent
 * enrolling themselves still must. Parent emails are not returned to the vendor.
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


// The provider's terms and the booking checks, under their live triggers.
await db.exec(`
  alter table public.providers add column if not exists status text default 'active';
  alter table public.activities add column if not exists bookings_paused boolean default false,
    add column if not exists booking_cutoff_minutes int, add column if not exists info_request_enabled boolean default false;
  alter table public.activity_sessions add column if not exists booking_cutoff_minutes int, add column if not exists bookings_paused boolean default false;
  create table if not exists public.provider_policies (id uuid primary key default gen_random_uuid(), provider_id uuid, activity_id uuid,
    title text, required boolean default true, active boolean default true, sort_order int default 0, created_at timestamptz default now());
`);
await db.exec(`create or replace function public.session_required_policies(p_session_id uuid) returns setof public.provider_policies language sql stable as $$
  select pp.* from public.activity_sessions s join public.activities a on a.id = s.activity_id
  join public.provider_policies pp on pp.provider_id = a.provider_id and (pp.activity_id is null or pp.activity_id = a.id)
  where s.id = p_session_id and pp.active $$;`);
await db.exec(fn('00044_qa_round_6.sql', 'enforce_booking_policies'));
await db.exec(`drop trigger if exists booking_policy_gate on public.bookings;
  create trigger booking_policy_gate before insert on public.bookings for each row execute function public.enforce_booking_policies();`);
const insertDefaults = (n) => { const sql = file(n); const i = sql.toLowerCase().indexOf('create or replace function public.enforce_booking_insert_defaults'); const o = /\bas\s+(\$[a-z_]*\$)/i.exec(sql.slice(i)); const from = i + o.index + o[0].length; const close = sql.indexOf(o[1], from); return sql.slice(i, sql.indexOf(';', close + o[1].length) + 1); };
await db.exec(insertDefaults('00281_term_paused_date_and_one_withdrawal_notice.sql'));

let fams = 0;
const family = async () => {
  const id = `77777777-7777-7777-7777-${String(++fams).padStart(12, "0")}`;
  await q(`insert into parent_profiles (id, full_name, email) values ($1, 'Priya Shah', $2)`, [id, `p${fams}@example.com`]);
  const c = (await one(`insert into children (parent_id, name, date_of_birth) values ($1, 'Kid', '2022-01-01') returning id`, [id])).id;
  return { id, c };
};
const t = await term({ price: 10000 });
await asService();
await q(`insert into provider_policies (provider_id, activity_id, title) values ($1, $2, $3)`, [P, t.A, "T&C's"]);
await q(`update activities set info_request_enabled = true where id = $1`, [t.A]);

const f1 = await family();
await asUser(VENDOR);
await rejects("before 00291: paid outside is refused (booking question)",
  () => q(`select vendor_enrol_in_term($1::uuid[], $2, $3, true)`, [[t.S], f1.id, f1.c]), "extra information");
await asService();
await q(`update activities set info_request_enabled = false where id = $1`, [t.A]);
await asUser(VENDOR);
await rejects("before 00291: paid outside is refused for the provider's terms (the reported error)",
  () => q(`select vendor_enrol_in_term($1::uuid[], $2, $3, true)`, [[t.S], f1.id, f1.c]), "accept the provider's terms");
await asService();
await q(`update activities set info_request_enabled = true where id = $1`, [t.A]);

await ok("00291 applies", async () => { await db.exec(file("00291_vendor_term_privacy_and_offline_enrolment.sql")); });
await ok("00291 is idempotent (second run)", async () => { await db.exec(file("00291_vendor_term_privacy_and_offline_enrolment.sql")); });

await asUser(VENDOR);
await ok("paid outside: the family is enrolled without terms or an answer", async () => {
  eq((await one(`select vendor_enrol_in_term($1::uuid[], $2, $3, true) r`, [[t.S], f1.id, f1.c])).r, 'enrolled', 'result');
  const s = await q(`select status, payment_status, policies_accepted from bookings where child_id = $1`, [f1.c]);
  eq(s.length, 4, 'seats');
  if (!s.every((x) => x.status === 'confirmed' && x.payment_status === 'paid')) throw new Error(JSON.stringify(s));
  if (!s.every((x) => (x.policies_accepted ?? []).length === 0)) throw new Error('recorded as accepted');
});

const f2 = await family();
await asUser(f2.id);
await rejects("a parent enrolling themselves must still accept the provider's terms",
  () => q(`select * from enrol_in_term($1, $2, p_info => 'No allergies')`, [t.S, f2.c]), "accept the provider's terms");
const policy = (await one(`select id from provider_policies where activity_id = $1`, [t.A])).id;
await rejects("and must still answer the booking question",
  () => q(`select * from enrol_in_term($1, $2, p_policies => $3::uuid[])`, [t.S, f2.c, [policy]]), "extra information");
await ok("with both, the parent can enrol", async () => {
  await asUser(f2.id);
  await one(`select * from enrol_in_term($1, $2, p_policies => $3::uuid[], p_info => 'No allergies')`, [t.S, f2.c, [policy]]);
});
await ok("the bypass does not linger after the vendor's call", async () => {
  eq((await one(`select coalesce(current_setting('bb.vendor_enrolling', true), '') v`)).v, '', 'setting');
});

await asUser(VENDOR);
await ok("the term roster shows the parent's name, not their email", async () => {
  const r = await q(`select parent_name, parent_email from term_roster($1)`, [t.T]);
  if (r.length < 1) throw new Error('empty roster');
  if (!r.every((x) => x.parent_email === null && x.parent_name === 'Priya Shah')) throw new Error(JSON.stringify(r));
});
await ok("nor does the term waitlist", async () => {
  const f3 = await family();
  await asUser(VENDOR);
  await one(`select vendor_enrol_in_term($1::uuid[], $2, $3, false) r`, [[t.S], f3.id, f3.c]);
  const r = await q(`select parent_name, parent_email from term_waitlist_roster($1)`, [t.T]);
  if (r.length < 1) throw new Error('empty waitlist');
  if (!r.every((x) => x.parent_email === null)) throw new Error(JSON.stringify(r));
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
