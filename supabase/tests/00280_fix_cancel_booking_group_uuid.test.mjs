/**
 * Behaviour tests for 00280_fix_cancel_booking_group_uuid.sql, run against an in-process Postgres
 * (PGlite): no database, no Docker, nothing touches production.
 *
 *   npm i --no-save @electric-sql/pglite
 *   node supabase/tests/00280_fix_cancel_booking_group_uuid.test.mjs
 *
 * Focus: cancelling a whole party works, and every refusal 00188 had still raises and cancels nothing.
 */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = (n) => readFileSync(fileURLToPath(new URL(`../migrations/${n}`, import.meta.url)), 'utf8');
const db = new PGlite();

const stub = `
create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create table public.activities (id uuid primary key default gen_random_uuid(), allow_cancellation boolean not null default true,
  cancellation_cutoff_hours int not null default 24, cancellation_refund_mode text, wix_service_type text);
create table public.activity_sessions (id uuid primary key default gen_random_uuid(), activity_id uuid references public.activities(id),
  starts_at timestamptz not null, allow_cancellation boolean, cancellation_cutoff_hours int, cancellation_refund_mode text);
create table public.bookings (id uuid primary key default gen_random_uuid(), booking_group_id uuid, user_id uuid,
  session_id uuid references public.activity_sessions(id), status text not null default 'confirmed', cancel_refund_mode text);
`;

let pass = 0, fail = 0;
const results = [];
async function ok(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); pass++; }
  catch (e) { results.push(`FAIL  ${name}  -> ${e.message}`); fail++; }
}
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const all = async (sql, params) => (await db.query(sql, params)).rows;
const assert = (c, m) => { if (!c) throw new Error(m); };
const uid = async () => (await one(`select gen_random_uuid() id`)).id;
const signIn = (id) => db.query(`select set_config('test.uid', $1, false)`, [id ?? '']);

await db.exec(stub);
await db.exec(file('00188_block_cancel_event_course.sql'));
await db.exec(`grant execute on function public.cancel_booking_group(uuid) to authenticated;
revoke execute on function public.cancel_booking_group(uuid) from public;`);
const acl = async () => (await one(`select proacl::text a from pg_proc where proname = 'cancel_booking_group'`)).a;
const aclBefore = await acl();

const mum = await uid(), other = await uid();

/** A party of `statuses.length` seats on one new session. */
async function party({ activity = {}, session = {}, hours = 72, statuses = ['confirmed', 'confirmed', 'confirmed'], user = mum } = {}) {
  const a = (await one(
    `insert into activities (allow_cancellation, cancellation_cutoff_hours, cancellation_refund_mode, wix_service_type)
     values ($1, $2, $3, $4) returning id`,
    [activity.allow ?? true, activity.cutoff ?? 24, activity.mode ?? null, activity.type ?? null])).id;
  const s = (await one(
    `insert into activity_sessions (activity_id, starts_at, allow_cancellation, cancellation_cutoff_hours, cancellation_refund_mode)
     values ($1, now() + make_interval(hours => $2), $3, $4, $5) returning id`,
    [a, hours, session.allow ?? null, session.cutoff ?? null, session.mode ?? null])).id;
  const group = await uid();
  for (const status of statuses) {
    await db.query(`insert into bookings (booking_group_id, user_id, session_id, status) values ($1, $2, $3, $4)`, [group, user, s, status]);
  }
  return group;
}
const seats = (group) => all(`select status, cancel_refund_mode mode from bookings where booking_group_id = $1`, [group]);
const cancel = (group) => db.query(`select cancel_booking_group($1)`, [group]);
async function refused(group, match) {
  const before = JSON.stringify(await seats(group));
  try { await cancel(group); }
  catch (e) {
    assert(String(e.message).includes(match), `wrong error: ${e.message}`);
    assert(JSON.stringify(await seats(group)) === before, 'seats changed despite the refusal');
    return;
  }
  throw new Error('did not raise');
}

await signIn(mum);

await ok('before 00280: a party cancel fails on min(uuid)', async () => {
  await refused(await party(), 'function min(uuid) does not exist');
});

await db.exec(file('00280_fix_cancel_booking_group_uuid.sql'));

await ok('grants are unchanged', async () => {
  assert((await acl()) === aclBefore, `${aclBefore} -> ${await acl()}`);
});
await ok('a whole party is cancelled, refund mode defaulting to refund', async () => {
  const g = await party();
  await cancel(g);
  const rows = await seats(g);
  assert(rows.length === 3 && rows.every((r) => r.status === 'cancelled' && r.mode === 'refund'), JSON.stringify(rows));
});
await ok('pending and waitlisted seats are cancelled too; finished seats are left alone', async () => {
  const g = await party({ statuses: ['confirmed', 'pending', 'waitlisted', 'completed'] });
  await cancel(g);
  const s = (await seats(g)).map((r) => r.status).sort().join();
  assert(s === 'cancelled,cancelled,cancelled,completed', s);
});
await ok("the activity's refund mode is stamped, and the session's overrides it", async () => {
  const a = await party({ activity: { mode: 'credit' } });
  await cancel(a);
  assert((await seats(a)).every((r) => r.mode === 'credit'), 'activity mode');
  const b = await party({ activity: { mode: 'credit' }, session: { mode: 'none' } });
  await cancel(b);
  assert((await seats(b)).every((r) => r.mode === 'none'), 'session mode');
});
await ok('a session override can allow what the activity refuses', async () => {
  const g = await party({ activity: { allow: false }, session: { allow: true } });
  await cancel(g);
  assert((await seats(g)).every((r) => r.status === 'cancelled'), 'not cancelled');
});

await ok('refused: signed out', async () => {
  const g = await party();
  await signIn(null);
  try { await refused(g, 'Not authenticated'); } finally { await signIn(mum); }
});
await ok("refused: another parent's party", async () => {
  await refused(await party({ user: other }), 'can no longer be cancelled');
});
await ok('refused: nothing live left in the party', async () => {
  await refused(await party({ statuses: ['cancelled', 'cancelled'] }), 'can no longer be cancelled');
});
await ok('refused: ticketed event', async () => {
  await refused(await party({ activity: { type: 'EVENT' } }), 'ticketed event');
});
await ok('refused: course', async () => {
  await refused(await party({ activity: { type: 'COURSE' } }), 'This is a course');
});
await ok('refused: cancellations not allowed, by activity or by session', async () => {
  await refused(await party({ activity: { allow: false } }), 'does not allow cancellations');
  await refused(await party({ session: { allow: false } }), 'does not allow cancellations');
});
await ok('refused: inside the cutoff, by activity or by session', async () => {
  await refused(await party({ hours: 12 }), 'cancellation window');
  await refused(await party({ session: { cutoff: 96 } }), 'cancellation window');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
