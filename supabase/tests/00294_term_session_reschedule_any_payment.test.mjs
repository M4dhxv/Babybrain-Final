/**
 * Behaviour tests for 00294_term_session_reschedule_any_payment.sql, on PGlite (nothing touches a real database).
 *
 *   node supabase/tests/00294_term_session_reschedule_any_payment.test.mjs
 *
 * A parent may move one session of a term to another date of the same term however it was paid for:
 * single (card) as 00293, package (pack credit) to a group that takes credits, makeup (make-up balance) to
 * a date at the same session price. Whole-term and trial seats, other terms and ordinary dates stay
 * refused; the vendor and the service role can still move anything. term_slot_offer (00275) and
 * session_price (00279) come from their migrations as written.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const file = (n) => read(`../migrations/${n}`);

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
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

await db.exec(`
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('test.role', true), ''), 'authenticated') $$;
create table public.provider_members (user_id uuid, provider_id uuid, role text default 'owner');
create function public.user_manage_provider_ids() returns setof uuid language sql stable as $$
  select provider_id from public.provider_members where user_id = auth.uid() and role in ('owner','manager') $$;
create table public.activities (id uuid primary key default gen_random_uuid(), provider_id uuid, price numeric, day_prices jsonb);
create table public.terms (
  id uuid primary key default gen_random_uuid(), activity_id uuid, status text default 'published',
  allow_singles boolean default true, single_price_cents int default 3000,
  allow_trial boolean default false, trial_price_cents int default 0, allow_packages boolean default true);
create table public.term_slots (
  id uuid primary key default gen_random_uuid(), term_id uuid references public.terms(id),
  offer_term boolean default true, offer_single boolean, offer_trial boolean, offer_package boolean,
  single_price_cents int, trial_price_cents int);
create table public.activity_sessions (
  id uuid primary key default gen_random_uuid(), activity_id uuid, term_slot_id uuid, price numeric,
  starts_at timestamptz default now() + interval '7 days', status text);
create table public.bookings (
  id uuid primary key default gen_random_uuid(), user_id uuid, session_id uuid,
  term_booking_kind text, status text default 'confirmed');
-- session_price only calls this for non-term sessions; a stub is enough here.
create function public.effective_session_price(numeric, numeric, numeric, jsonb, timestamptz) returns numeric
  language sql stable as $$ select coalesce($1, $3) $$;
`);
const t263 = file('00263_term_withdraw_reschedule_leave.sql');
const trig = t263.slice(t263.indexOf('drop trigger if exists term_booking_move_guard'), t263.indexOf('execute function public.term_booking_move_guard();') + 'execute function public.term_booking_move_guard();'.length);

await ok('00275 term_slot_offer + 00279 session_price + 00293 guard + trigger apply', async () => {
  await db.exec(fn('00275_term_group_offers.sql', 'term_slot_offer'));
  await db.exec(fn('00279_term_money_guards.sql', 'session_price'));
  await db.exec(file('00293_term_single_session_reschedule.sql'));
  await db.exec(trig);
});
await ok('00294 applies', async () => { await db.exec(file('00294_term_session_reschedule_any_payment.sql')); });
await ok('00294 is idempotent (second run)', async () => { await db.exec(file('00294_term_session_reschedule_any_payment.sql')); });

const P = '00000000-0000-0000-0000-0000000000a1';
const VENDOR = '00000000-0000-0000-0000-0000000000b1';
const PARENT = '00000000-0000-0000-0000-0000000000c1';
await db.query(`insert into provider_members (user_id, provider_id) values ($1, $2)`, [VENDOR, P]);
const A = (await one(`insert into activities (provider_id, price) values ($1, 30) returning id`, [P])).id;
const T = (await one(`insert into terms (activity_id) values ($1) returning id`, [A])).id;
const T2 = (await one(`insert into terms (activity_id) values ($1) returning id`, [A])).id;
const slot = async (term, extra = {}) =>
  (await one(`insert into term_slots (term_id, offer_single, offer_package, single_price_cents) values ($1, $2, $3, $4) returning id`,
    [term, extra.offerSingle ?? null, extra.offerPackage ?? null, extra.price ?? null])).id;
const S1 = await slot(T);                          // the parent's group
const S2 = await slot(T);                          // another group of the same term, same price
const S3 = await slot(T, { offerSingle: false });  // same term, no singles (still takes credits)
const S4 = await slot(T, { price: 4500 });         // same term, dearer singles
const S6 = await slot(T, { offerPackage: false }); // same term, no pack credits
const S5 = await slot(T2);                         // another term
const ses = async (slotId, price = null) =>
  (await one(`insert into activity_sessions (activity_id, term_slot_id, price) values ($1, $2, $3) returning id`, [A, slotId, price])).id;
const D1 = await ses(S1), D1b = await ses(S1), D2 = await ses(S2), D3 = await ses(S3), D4 = await ses(S4);
const D5 = await ses(S5), D6 = await ses(S6), DP = await ses(S2, 45);
const ORD = await ses(null);
const book = async (sessionId, kind) => (await one(`insert into bookings (user_id, session_id, term_booking_kind) values ($1, $2, $3) returning id`, [PARENT, sessionId, kind])).id;
const move = (id, to) => db.query(`update bookings set session_id = $1 where id = $2`, [to, id]);

await asUser(PARENT);

// single: unchanged from 00293
const single = await book(D1, 'single');
await ok('a single moves to another date of its own group', async () => { await move(single, D1b); });
await ok('a single moves to another group of the same term at the same price', async () => { await move(single, D2); });
await rejects('a single: not to a group that does not sell singles', () => move(single, D3), "doesn't sell single sessions");
await rejects('a single: not to a group with a different single price', () => move(single, D4), 'priced differently');
await rejects('a single: not to another term', () => move(single, D5), 'same term');

// package: pack credit
const pack = await book(D1, 'package');
await ok('a pack-credit session moves to another date of its own group', async () => { await move(pack, D1b); });
await ok('a pack-credit session moves to a group with no singles (it takes credits)', async () => { await move(pack, D3); });
await ok('a pack-credit session moves to a group with a different single price', async () => { await move(pack, D4); });
await rejects('a pack-credit session: not to a group that takes no credits', () => move(pack, D6), "doesn't take package credits");
await rejects('a pack-credit session: not to another term', () => move(pack, D5), 'same term');
await rejects('a pack-credit session: not to an ordinary date', () => move(pack, ORD), 'same term');

// makeup: paid from make-up balance
const mk = await book(D1, 'makeup');
await ok('a make-up session moves to another date of the same term at the same price', async () => { await move(mk, D2); });
await ok('a make-up session moves to a group with no singles at the same price', async () => { await move(mk, D3); });
await rejects('a make-up session: not to a date with a different session price', () => move(mk, DP), 'priced differently');
await rejects('a make-up session: not to another term', () => move(mk, D5), 'same term');

await db.query(`update terms set status = 'draft' where id = $1`, [T]);
await rejects('not once the term is no longer published', () => move(pack, D1), 'not open for booking');
await db.query(`update terms set status = 'published' where id = $1`, [T]);
await db.query(`update activity_sessions set status = 'cancelled' where id = $1`, [D1b]);
await rejects('not onto a cancelled date', () => move(mk, D1b), 'not open for booking');

for (const kind of ['term', 'trial']) {
  const id = await book(D1, kind);
  await rejects(`a ${kind} seat still can't be moved online`, () => move(id, D2), "can't be moved online");
}

await asUser(VENDOR);
const whole = (await one(`select id from bookings where term_booking_kind = 'term'`)).id;
await ok('the vendor can still move a whole-term seat', async () => { await move(whole, D5); });
await asUser(null, 'service_role');
await ok('the service role can still move anything', async () => { await move(pack, D5); });

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
