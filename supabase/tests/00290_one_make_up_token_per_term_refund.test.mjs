/**
 * Behaviour tests for 00290_one_make_up_token_per_term_refund.sql, on PGlite (nothing touches a real
 * database).
 *
 *   node supabase/tests/00290_one_make_up_token_per_term_refund.test.mjs
 *
 * The 00289 test setup. A whole-term cancellation (two or more sessions of a place at once) gives one
 * make-up token and one notice; a single cancelled session keeps its own token and notice.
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

await db.exec(file("00289_term_parent_notices.sql"));
await db.exec(`alter table public.make_up_token_spends add column if not exists amount_cents int, add column if not exists returned_at timestamptz;
  alter table public.bookings add column if not exists updated_at timestamptz, add column if not exists paid_by_credit boolean not null default false;
  alter table public.make_up_tokens alter column created_at set default now();`).catch(() => {});
// 00008: bookings.updated_at follows every update.
await db.exec(`create or replace function public.test_touch_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
  drop trigger if exists set_updated_at on public.bookings;
  create trigger set_updated_at before update on public.bookings for each row execute function public.test_touch_updated_at();`);
await ok("00290 applies", async () => { await db.exec(file("00290_one_make_up_token_per_term_refund.sql")); });
await ok("00290 is idempotent (second run)", async () => { await db.exec(file("00290_one_make_up_token_per_term_refund.sql")); });


const count = async (type, user) => (await one(`select count(*)::int n from notifications where type = $1 and user_id = $2`, [type, user])).n;
const lots = async (user) => q(`select amount_cents, balance_cents, term_enrolment_id from make_up_tokens where user_id = $1 order by created_at`, [user]);
let fams = 0;
const family = async () => {
  const id = `66666666-6666-6666-6666-${String(++fams).padStart(12, "0")}`;
  await q(`insert into parent_profiles (id, full_name, email) values ($1, 'Fam', $2)`, [id, `g${fams}@example.com`]);
  const c = (await one(`insert into children (parent_id, name, date_of_birth) values ($1, 'Kid', '2022-01-01') returning id`, [id])).id;
  return { id, c };
};
const enrolPaid = async (t, f) => {
  await asUser(f.id);
  const e = await one(`select * from enrol_in_term($1, $2)`, [t.S, f.c]);
  await pay(e.group_id, 25);
  return e;
};

// ---- A parent withdraws from a term with NO withdrawal policy (Krish's case): the activity's rules
const t1 = await term({ price: 10000 });
await asService();
await q(`update activities set cancellation_refund_mode = 'refund', allow_cancellation = true, cancellation_cutoff_hours = 0 where id = $1`, [t1.A]);
const f1 = await family();
const e1 = await enrolPaid(t1, f1);
await asUser(f1.id);
await ok("the family withdraws (no policy): every session is cancelled", async () => { eq((await one(`select withdraw_from_term($1) n`, [e1.enrolment_id])).n, 4, 'sessions'); });
await ok("ONE make-up token for the whole term, worth the four sessions, marked as a whole-term token", async () => {
  const r = await lots(f1.id);
  eq(r.length, 1, 'tokens'); eq(r[0].amount_cents, 10000, 'amount'); eq(r[0].balance_cents, 10000, 'balance');
  eq(r[0].term_enrolment_id, e1.enrolment_id, 'marked');
});
await ok("no per-session notices", async () => {
  eq(await count('make_up_token_issued', f1.id), 0, 'token notices');
  eq((await one(`select count(*)::int n from notifications where type = 'booking_cancelled' and user_id = $1 and not (data ? 'term_name')`, [f1.id])).n, 0, 'per-session cancelled');
});
await ok("ONE 'You have withdrawn' notice (emailed) with the sessions and the credit", async () => {
  const r = await q(`select type, data->>'sessions' s, data->>'credit_cents' c, data->>'status' st from notifications where user_id = $1 and data ? 'term_name' and type <> 'term_enrolled'`, [f1.id]);
  eq(r.length, 1, 'summaries'); eq(r[0].type, 'term_withdrawn', 'type'); eq(r[0].s, '4', 'sessions'); eq(r[0].c, '10000', 'credit'); eq(r[0].st, 'credit_issued', 'status');
});

// ---- The vendor withdraws a family: one token, their own one summary (no second)
const t2 = await term({ price: 10000 });
const f2 = await family();
const e2 = await enrolPaid(t2, f2);
await asUser(VENDOR);
await one(`select vendor_withdraw_from_term($1, 'refund', null) n`, [e2.enrolment_id]);
await ok("vendor withdrawal: one whole-term token", async () => {
  const r = await lots(f2.id);
  eq(r.length, 1, 'tokens'); eq(r[0].amount_cents, 10000, 'amount'); eq(r[0].term_enrolment_id, e2.enrolment_id, 'marked');
});
await ok("vendor withdrawal: exactly one notice", async () => {
  eq((await one(`select count(*)::int n from notifications where user_id = $1 and type in ('class_cancelled','booking_cancelled','make_up_token_issued','make_up_token_returned')`, [f2.id])).n, 1, 'notices');
});

// ---- A policy withdrawal (credit): its own 'term_withdrawn' and nothing more
const t3 = await term({ price: 10000, withdraw: true });
const f3 = await family();
const e3 = await enrolPaid(t3, f3);
await asUser(f3.id);
await one(`select withdraw_from_term($1) n`, [e3.enrolment_id]);
await ok("policy withdrawal: only the 'term_withdrawn' notice", async () => {
  eq(await count('term_withdrawn', f3.id), 1, 'withdrawn');
  eq((await one(`select count(*)::int n from notifications where user_id = $1 and type in ('class_cancelled','booking_cancelled','make_up_token_issued','make_up_token_returned')`, [f3.id])).n, 0, 'others');
});

// ---- One session cancelled on its own: its own token and notice, as before
const t4 = await term({ price: 10000 });
const f4 = await family();
const e4 = await enrolPaid(t4, f4);
await asUser(VENDOR);
const seat = (await one(`select b.id from bookings b join activity_sessions s on s.id = b.session_id where b.term_enrolment_id = $1 order by s.starts_at limit 1`, [e4.enrolment_id])).id;
await q(`update bookings set status = 'cancelled', cancel_refund_mode = 'refund', cancelled_by = $2 where id = $1`, [seat, VENDOR]);
await ok("one cancelled session: a token for that session, not marked whole-term", async () => {
  const r = await lots(f4.id);
  eq(r.length, 1, 'tokens'); eq(r[0].amount_cents, 2500, 'amount'); eq(r[0].term_enrolment_id, null, 'marked');
});
await ok("one cancelled session: its own notices still go out, and no summary", async () => {
  eq(await count('class_cancelled', f4.id), 1, 'cancelled notice');
  eq((await one(`select count(*)::int n from notifications where user_id = $1 and data ? 'term_name' and type <> 'term_enrolled'`, [f4.id])).n, 0, 'summaries');
});
await ok("a second session cancelled later is again its own token", async () => {
  const seat2 = (await one(`select b.id from bookings b join activity_sessions s on s.id = b.session_id where b.term_enrolment_id = $1 and b.status <> 'cancelled' order by s.starts_at limit 1`, [e4.enrolment_id])).id;
  await q(`update bookings set status = 'cancelled', cancel_refund_mode = 'refund', cancelled_by = $2 where id = $1`, [seat2, VENDOR]);
  eq((await lots(f4.id)).length, 2, 'tokens');
});

// ---- A parent withdraws with ONE session left (the provider cancelled the others one by one):
//      still one term-level notice, and that session's credit is a whole-term token
const t5 = await term({ price: 10000 });
await asService();
await q(`update activities set cancellation_refund_mode = 'refund', allow_cancellation = true, cancellation_cutoff_hours = 0 where id = $1`, [t5.A]);
const f5 = await family();
const e5 = await enrolPaid(t5, f5);
await asUser(VENDOR);
for (const r of await q(`select b.id from bookings b join activity_sessions s on s.id = b.session_id where b.term_enrolment_id = $1 order by s.starts_at limit 3`, [e5.enrolment_id])) {
  await q(`update bookings set status = 'cancelled', cancel_refund_mode = 'refund', cancelled_by = $2 where id = $1`, [r.id, VENDOR]);
}
await ok("the provider's three single cancellations each told the family", async () => { eq(await count('class_cancelled', f5.id), 3, 'notices'); });
await asUser(f5.id);
await ok("one session left: the family withdraws it", async () => { eq((await one(`select withdraw_from_term($1) n`, [e5.enrolment_id])).n, 1, 'sessions'); });
await ok("one session left: ONE 'You have withdrawn' notice and no per-session one", async () => {
  eq(await count('term_withdrawn', f5.id), 1, 'withdrawn');
  eq(await count('class_cancelled', f5.id), 3, 'class_cancelled unchanged');
  eq(await count('make_up_token_issued', f5.id), 3, 'token notices: only the three single cancellations');
  eq((await one(`select count(*)::int n from notifications where user_id = $1 and type in ('booking_cancelled','make_up_token_returned')`, [f5.id])).n, 0, 'per-session');
});
await ok("one session left: its token is marked as the term's", async () => {
  eq((await one(`select count(*)::int n from make_up_tokens where user_id = $1 and term_enrolment_id is not null`, [f5.id])).n, 1, 'whole-term tokens');
});

// ---- A single session bought on its own (not a term place) keeps its notice and token
const t6 = await term({ price: 10000, single: 1500 });
const sb = await single(t6.S, 'single');
await asService();
await q(`update bookings set status = 'confirmed', payment_status = 'paid', amount = 15 where id = $1`, [sb.id]);
const sbUser = (await one(`select user_id from bookings where id = $1`, [sb.id])).user_id;
const before6 = (await one(`select count(*)::int n from notifications where user_id = $1 and type = 'class_cancelled'`, [sbUser])).n;
const tokBefore6 = (await one(`select count(*)::int n from make_up_tokens where origin_booking_id = $1`, [sb.id])).n;
await asUser(VENDOR);
await q(`update bookings set status = 'cancelled', cancel_refund_mode = 'refund', cancelled_by = $2 where id = $1`, [sb.id, VENDOR]);
await ok("a single session's cancellation keeps its own notice and token", async () => {
  eq((await one(`select count(*)::int n from notifications where user_id = $1 and type = 'class_cancelled'`, [sbUser])).n, before6 + 1, 'notice');
  eq((await one(`select count(*)::int n from make_up_tokens where origin_booking_id = $1`, [sb.id])).n, tokBefore6 + 1, 'token');
});

// ---- The vendor's list
await asUser(VENDOR);
await ok("the vendor's list marks the whole-term token and gives it no single date", async () => {
  const r = await one(`select origin_kind, origin_session_at, origin_term_name from provider_make_up_tokens($1, true) where parent_id = $2`, [P, f1.id]);
  eq(r.origin_kind, 'term_whole', 'kind'); eq(r.origin_session_at, null, 'date'); eq(r.origin_term_name, 'A' + String(acts - 5), 'term');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
