/**
 * Behaviour tests for 00297_trial_session_own_price.sql, on PGlite loaded with the live schema
 * (scripts/lib/prod-schema-pglite.mjs: catalog reads only, nothing written to a real database).
 *
 *   node supabase/tests/00297_trial_session_own_price.test.mjs           # with 00296 and 00297
 *   node supabase/tests/00297_trial_session_own_price.test.mjs before    # without 00297: shows the bug
 *
 * Run from the repo root (reads SUPABASE_DB_URL from .env.local for the schema; BB_ENV_FILE from a worktree).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prodSchemaDb } from '../../scripts/lib/prod-schema-pglite.mjs';

const mig = (n) => readFileSync(fileURLToPath(new URL(`../migrations/${n}`, import.meta.url)), 'utf8');
const before = process.argv[2] === 'before';
const { db } = await prodSchemaDb();
await db.exec(mig('00296_trial_reschedule.sql'));
if (!before) for (let i = 0; i < 2; i++) await db.exec(mig('00297_trial_session_own_price.sql')); // idempotent

let pass = 0, fail = 0;
const as = (uid, role = 'authenticated') => db.query(`select set_config('test.uid',$1,false), set_config('test.role',$2,false)`, [uid ?? '', role]);
const q = async (sql, p) => (await db.query(sql, p)).rows;
const svc = async (sql, p) => { await as('', 'service_role'); return q(sql, p); };
async function ok(name, fn) { try { const v = await fn(); console.log('PASS', name, v ?? ''); pass++; } catch (e) { console.log('FAIL', name, '->', e.message); fail++; } }
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); return JSON.stringify(a); };

const V = '11111111-1111-1111-1111-111111111111', P = '22222222-2222-2222-2222-222222222222';
const kid = (n) => `44444444-4444-4444-4444-44444444440${n}`;
await as('', 'service_role');
await db.exec(`
insert into auth.users (id, email) values ('${V}','v@x.test'), ('${P}','p@x.test');
insert into public.parent_profiles (id, email, full_name) values ('${P}','p@x.test','Pat Parent');
insert into public.children (id, parent_id, name, date_of_birth) values ('${kid(1)}','${P}','A','2024-01-01'), ('${kid(2)}','${P}','B','2024-01-01');`);
const PR = (await q(`insert into public.providers (business_name, owner_id, status) values ('Test Co','${V}','active') returning id`))[0].id;
// $30 normally, $40 on Saturday.
const A = (await q(`insert into public.activities (slug, title, category_id, provider_id, price, day_prices, is_published) values ('a','a',1,$1,30,'{"6":40}',true) returning id`, [PR]))[0].id;
// The first Saturday and Monday at least 3 days away, 10 am Singapore.
const day = async (dow) => (await q(`select (d + time '10:00') at time zone 'Asia/Singapore' as at from generate_series((now() at time zone 'Asia/Singapore')::date + 3, (now() at time zone 'Asia/Singapore')::date + 9, '1 day') g(d) where extract(dow from d) = $1`, [dow]))[0].at;
const SAT = await day(6), MON = await day(1);
const ses = async (at, price, trial) => (await svc(`insert into public.activity_sessions (activity_id, starts_at, ends_at, capacity, price, is_trial) values ($1,$2::timestamptz,$2::timestamptz + interval '45 min',8,$3,$4) returning id`, [A, at, price, trial]))[0].id;
/** [what checkout charges, what the parent's pages list] - they must always agree. */
const price = async (id) => {
  const charged = (await svc(`select public.session_price($1)::float p`, [id]))[0].p;
  await as(P);
  const listed = (await q(`select price::float p from public.upcoming_activity_sessions($1, 40) where id=$2`, [A, id]))[0].p;
  return [charged, listed];
};

const freeSat = await ses(SAT, 0, true), paidSat = await ses(SAT, 15, true), blankSat = await ses(SAT, null, true);
const freeMon = await ses(MON, 0, true);
const ordSat = await ses(SAT, null, false), ownSat = await ses(SAT, 25, false), ordMon = await ses(MON, null, false), ownMon = await ses(MON, 25, false);

await ok(before ? 'BEFORE: a $0 trial on Saturday costs the Saturday price' : 'a $0 trial on Saturday is free', async () => eq(await price(freeSat), before ? [40, 40] : [0, 0]));
await ok(before ? 'BEFORE: a $15 trial on Saturday costs the Saturday price' : 'a $15 trial on Saturday costs $15', async () => eq(await price(paidSat), before ? [40, 40] : [15, 15]));
if (!before) await ok('a trial with no price of its own costs the activity\'s normal price', async () => eq(await price(blankSat), [30, 30]));
await ok('a $0 trial on a day with no day price is free', async () => eq(await price(freeMon), [0, 0]));
await ok('ordinary Saturday session: the Saturday price', async () => eq(await price(ordSat), [40, 40]));
await ok('ordinary Saturday session with its own price: still the Saturday price', async () => eq(await price(ownSat), [40, 40]));
await ok('ordinary Monday session: the activity\'s price', async () => eq(await price(ordMon), [30, 30]));
await ok('ordinary Monday session with its own price: that price', async () => eq(await price(ownMon), [25, 25]));
if (!before) {
  let b;
  await ok('booking the $0 Saturday trial is settled at once, with nothing to pay', async () => {
    await as(P);
    const r = (await q(`select * from public.book_party($1,$2,'{}','{}',null,null)`, [freeSat, kid(1)]))[0];
    b = (await svc(`select id, status from public.bookings where booking_group_id=$1 or id=$1`, [r.group_id]))[0];
    return eq(b.status, 'confirmed');
  });
  await ok('it can move to the free Monday trial (same price), 00296', async () => {
    await as(P);
    await q(`select public.reschedule_booking($1,$2)`, [b.id, freeMon]);
    return eq((await svc(`select session_id from public.bookings where id=$1`, [b.id]))[0].session_id === freeMon, true);
  });
  await ok('booking the $15 Saturday trial still waits for payment', async () => {
    await as(P);
    const r = (await q(`select * from public.book_party($1,$2,'{}','{}',null,null)`, [paidSat, kid(2)]))[0];
    return eq((await svc(`select status from public.bookings where booking_group_id=$1 or id=$1`, [r.group_id]))[0].status, 'pending');
  });
  await ok('logged-out visitors can still list sessions', async () => eq((await q(`select has_function_privilege('anon','public.upcoming_activity_sessions(uuid,integer)','execute') a`))[0].a, true));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
