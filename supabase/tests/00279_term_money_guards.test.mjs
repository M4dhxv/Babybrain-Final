/**
 * Behaviour tests for 00279_term_money_guards.sql, run against an in-process
 * Postgres (PGlite) — no database, no Docker, nothing touches production.
 *
 *   npm i --no-save @electric-sql/pglite
 *   node supabase/tests/00279_term_money_guards.test.mjs
 *
 * Same stand-in tables as the 00263 test (read from that file), the term
 * migrations up to 00278, the REAL cancel, reschedule, paid-seat, price and
 * compensation functions lifted from their migrations, then 00279. Checks the
 * four database holes found on 29 Nov: free seats on a term that costs money,
 * moving an ordinary booking onto a term date, cancelling round a term's
 * withdrawal rules, and credit for a seat that cost nothing.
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

// A term published before 00279 with a $0 full price: the backfill must price it.
const old = await term({ price: 0, single: 2500, offerTerm: false });

await ok('00279 applies', async () => { await db.exec(file('00279_term_money_guards.sql')); });
await ok('00279 is idempotent (second run)', async () => { await db.exec(file('00279_term_money_guards.sql')); });

// ---------------------------------------------------------------- 1. no free seats on a term that costs money
await ok('1: sessions already published at $0 are priced by the migration', () => allPriced(old.S));
const a = await term({ price: 0, single: 2500, offerTerm: false });
await ok('1: a $0 full price with paid singles still prices its sessions', () => allPriced(a.S));
await ok('1: a paid single there waits for payment, it is not confirmed', async () => { eq((await single(a.S)).status, 'pending', 'status'); });
const b = await term({ price: 0, single: 0, trial: 1300, offerTerm: false });
await ok('1: the same for a paid trial', async () => { eq((await single(b.S, 'trial')).status, 'pending', 'status'); });
const c = await term({ price: 0, single: 0, offerTerm: false });
await ok('1: a term where everything is free still confirms at once', async () => { eq((await single(c.S)).status, 'confirmed', 'status'); });
const d = await term({ price: 40000, single: 5000, dayPrices: { [dow]: 0 } });
await ok("1: the activity's weekday price never applies to a term session", async () => {
  const [s] = await sessions(d.S);
  eq(Number((await one(`select session_price($1) p`, [s.id])).p), Number(s.price), 'session_price');
});
await ok('1: an ordinary session still takes the weekday price', async () => {
  const id = (await one(`insert into activity_sessions (activity_id, starts_at, ends_at, price) values ($1, $2::date + time '12:00', $2::date + time '13:00', 20) returning id`, [d.A, start])).id;
  eq(Number((await one(`select session_price($1) p`, [id])).p), 0, 'session_price');
});

// ---------------------------------------------------------------- 2. free term later made paid
const e = await term({ price: 0, single: 0, offerTerm: false });
await ok('2: raising a price on a published term re-prices its sessions', async () => {
  await asUser(VENDOR);
  await q(`update term_slots set single_price_cents = 2500 where id = $1`, [e.S]);
  return allPriced(e.S);
});
await ok('2: and the next booking waits for payment', async () => { eq((await single(e.S)).status, 'pending', 'status'); });
const f = await term({ price: 0 });
await ok('2: raising the full-term price does the same', async () => {
  await asUser(VENDOR);
  await q(`update terms set price_cents = 10000 where id = $1`, [f.T]);
  eq((await enrol(f.S)).status, 'pending', 'status');
});
await ok('2: a vendor edit cannot clear a paid term session back to free', async () => {
  const [s] = await sessions(d.S);
  await asUser(VENDOR);
  await q(`update activity_sessions set price = null where id = $1`, [s.id]);
  await q(`update activity_sessions set price = 0 where id = $1`, [s.id]);
  return allPriced(d.S);
});

// ---------------------------------------------------------------- 3. no moving an ordinary booking onto a term date
const g = await term({ price: 10000 });
await asUser(VENDOR);
const ordinary = async (days) => (await one(`insert into activity_sessions (activity_id, starts_at, ends_at, capacity, price) values ($1, now() + make_interval(days => $2), now() + make_interval(days => $2, hours => 1), 6, 20) returning id`, [g.A, days])).id;
const [o1, o2] = [await ordinary(3), await ordinary(4)];
const k3 = await kid();
const moved = (await one(`insert into bookings (user_id, session_id, child_id) values ($1, $2, $3) returning id`, [PA, o1, k3])).id;
await asService();
await q(`update bookings set status = 'confirmed', payment_status = 'paid', amount = 20 where id = $1`, [moved]);
const [gs] = await sessions(g.S);
await asUser(PA);
await rejects('3: a parent cannot move an ordinary booking onto a term date', () => q(`select reschedule_booking($1, $2)`, [moved, gs.id]), 'part of a term');
await ok('3: moving between ordinary dates still works', async () => { await asUser(PA); await q(`select reschedule_booking($1, $2)`, [moved, o2]); });
await ok('3: the vendor can still move them onto a term date', async () => {
  await asUser(VENDOR);
  await q(`update bookings set session_id = $2 where id = $1`, [moved, gs.id]);
});

// ---------------------------------------------------------------- 5. the term's withdrawal rules can't be walked round
const h = await term({ price: 40000, withdraw: false });
const he = await enrol(h.S);
await pay(he.group_id, 100);
const hs = await seats(he.group_id);
await asUser(PA);
await rejects('5: "no withdrawals": one session cannot be cancelled', () => q(`select cancel_booking($1)`, [hs[0].id]), 'its own withdrawal rules');
// The update cancel_booking_group makes. The function itself is not called here: its min(session_id)
// has no uuid form in Postgres, so it raises before reaching any update.
await rejects('5: nor the whole booking at once', () =>
  q(`update bookings set status = 'cancelled', cancel_refund_mode = 'refund' where booking_group_id = $1 and user_id = auth.uid()`, [he.group_id]),
  'its own withdrawal rules');
await ok('5: nothing was cancelled or credited', async () => {
  eq((await seats(he.group_id)).filter((s) => s.status === 'confirmed').length, 4, 'confirmed');
  eq(await tokens(hs.map((s) => s.id)), 0, 'tokens');
});
await ok('5: the vendor can still cancel a session', async () => {
  await asUser(VENDOR);
  await q(`update bookings set status = 'cancelled', cancelled_by = $2 where id = $1`, [hs[0].id, VENDOR]);
});
const i = await term({ price: 40000, withdraw: true });
const ie = await enrol(i.S);
await pay(ie.group_id, 100);
await ok('5: withdrawing through the term still works', async () => {
  await asUser(PA);
  eq((await one(`select withdraw_from_term($1) n`, [ie.enrolment_id])).n, 4, 'cancelled');
});
const j = await term({ price: 40000 });
const je = await enrol(j.S);
await pay(je.group_id, 100);
await ok('5: a term with no rules of its own follows the activity, as before', async () => {
  const [s] = await seats(je.group_id);
  await asUser(PA);
  await q(`select cancel_booking($1)`, [s.id]);
  eq(await tokens([s.id]), 1, 'tokens');
});

// ---------------------------------------------------------------- a seat that cost nothing earns nothing back
// (needed with 1: a free enrolment on a paid-single term is now confirmed through checkout at $0)
const k = await term({ price: 0, single: 2500 });
const ke = await enrol(k.S);
await ok('free seat: a free enrolment goes through checkout', async () => { eq(ke.status, 'pending', 'status'); });
await pay(ke.group_id, 0);
await ok('free seat: cancelling it gives no make-up credit', async () => {
  const [s] = await seats(ke.group_id);
  await asUser(PA);
  await q(`select cancel_booking($1)`, [s.id]);
  eq((await one(`select status from bookings where id = $1`, [s.id])).status, 'cancelled', 'status');
  eq(await tokens([s.id]), 0, 'tokens');
});
await ok('free seat: the vendor can still cancel one without giving a reason', async () => {
  const [, s] = await seats(ke.group_id);
  await asUser(VENDOR);
  await q(`update bookings set status = 'cancelled', cancelled_by = $2 where id = $1`, [s.id, VENDOR]);
  eq(await tokens([s.id]), 0, 'tokens');
});
const l = await term({ price: 40000 });
const le = await enrol(l.S);
await pay(le.group_id, 0);
await asService();
const credit = (await one(`insert into term_credits (provider_id, user_id, amount_cents, remaining_cents, expires_at) values ($1, $2, 40000, 0, now() + interval '1 year') returning id`, [P, PA])).id;
await q(`insert into term_credit_holds (credit_id, group_id, amount_cents, status, expires_at) values ($1, $2, 40000, 'spent', now())`, [credit, le.group_id]);
await ok('free seat: one paid with term credit still earns credit back', async () => {
  const [s] = await seats(le.group_id);
  await asUser(VENDOR);
  await q(`update bookings set status = 'cancelled', cancelled_by = $2 where id = $1`, [s.id, VENDOR]);
  eq(await tokens([s.id]), 1, 'tokens');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
