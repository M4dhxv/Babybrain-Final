/**
 * Behaviour tests for 00283_edit_published_term.sql, on PGlite (nothing touches a real database).
 *
 *   node supabase/tests/00283_edit_published_term.test.mjs
 *
 * A small schema of its own, plus the REAL per-session change notice (00209 + 00126's trigger) and
 * the REAL published-slot guard (00264). Checks that a published term's venue and days can change,
 * that only upcoming sessions move, that each family gets one notice rather than one per session,
 * and that the number of sessions, other vendors and drafts are refused.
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
const asUser = async (uid) => db.query(`select set_config('test.uid', $1, false)`, [uid ?? '']);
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

const VENDOR = '00000000-0000-0000-0000-0000000000a1';
const OTHER = '00000000-0000-0000-0000-0000000000a2';
const PROV = '00000000-0000-0000-0000-0000000000b1';
const ACT = '00000000-0000-0000-0000-0000000000c1';
const LOC1 = '00000000-0000-0000-0000-0000000000d1';
const LOC2 = '00000000-0000-0000-0000-0000000000d2';
const LOC_OTHER = '00000000-0000-0000-0000-0000000000d3';
const TERM = '00000000-0000-0000-0000-0000000000e1';
const DRAFT = '00000000-0000-0000-0000-0000000000e2';
const SLOT = '00000000-0000-0000-0000-0000000000f1';
const DSLOT = '00000000-0000-0000-0000-0000000000f2';
const PA = '00000000-0000-0000-0000-000000000101';
const PB = '00000000-0000-0000-0000-000000000102';

await db.exec(`
  create role anon; create role authenticated;
  create table public.provider_members (user_id uuid, provider_id uuid);
  create function public.user_provider_ids() returns setof uuid language sql stable as $$
    select provider_id from public.provider_members where user_id = nullif(current_setting('test.uid', true), '')::uuid
  $$;
  create table public.provider_locations (id uuid primary key, provider_id uuid, name text, address text);
  create table public.activities (id uuid primary key, provider_id uuid, title text, address text, location_id uuid);
  create table public.terms (id uuid primary key, provider_id uuid, activity_id uuid, name text, status text);
  create table public.term_slots (id uuid primary key, term_id uuid, group_id uuid, location_id uuid, pattern jsonb, session_count int);
  create table public.activity_sessions (
    id uuid primary key default gen_random_uuid(), activity_id uuid, starts_at timestamptz, ends_at timestamptz,
    location_id uuid, term_slot_id uuid, term_session_no int, status text default 'scheduled');
  create table public.bookings (id uuid primary key default gen_random_uuid(), session_id uuid, user_id uuid, status text);
  create table public.notifications (id serial primary key, user_id uuid, type text, title text, body text, data jsonb);
`);
await db.exec(fn('00209_change_notification_details.sql', 'change_when'));
await db.exec(fn('00209_change_notification_details.sql', 'change_venue'));
await db.exec(fn('00209_change_notification_details.sql', 'notify_session_rescheduled'));
await db.exec(`create trigger on_session_rescheduled after update of starts_at, location_id on public.activity_sessions
  for each row execute function public.notify_session_rescheduled();`);
await db.exec(fn('00264_term_slot_groups.sql', 'guard_term_slot_update'));
await db.exec(`create trigger term_slot_guard before update on public.term_slots
  for each row execute function public.guard_term_slot_update();`);
await db.exec(file('00283_edit_published_term.sql'));

// A Saturday-or-whatever weekly term that started 15 days ago (Singapore): sessions on days
// -15, -8, -1 have happened; +6, +13, +20 are upcoming.
const { start, dow } = await one(`
  select to_char(d, 'YYYY-MM-DD') as start, extract(dow from d)::int as dow
  from (select ((now() at time zone 'Asia/Singapore')::date - 15) as d) x`);
const pattern = { days: [dow], time: '09:00', duration: 45, start, weeks: 6, count: null, skip: [], perDay: false, dayTimes: {} };

async function seed() {
  await db.exec(`
    truncate public.provider_members, public.provider_locations, public.activities, public.terms, public.term_slots,
      public.activity_sessions, public.bookings, public.notifications;
    insert into public.provider_members values ('${VENDOR}', '${PROV}'), ('${OTHER}', '00000000-0000-0000-0000-0000000000b2');
    insert into public.provider_locations values
      ('${LOC1}', '${PROV}', 'Studio One', '1 Main St'), ('${LOC2}', '${PROV}', 'Studio Two', '2 High St'),
      ('${LOC_OTHER}', '00000000-0000-0000-0000-0000000000b2', 'Not yours', '9 Far Rd');
    insert into public.activities values ('${ACT}', '${PROV}', 'Baby Swim', null, '${LOC1}');
    insert into public.terms values ('${TERM}', '${PROV}', '${ACT}', 'Term 1', 'published'), ('${DRAFT}', '${PROV}', '${ACT}', 'Draft', 'draft');
  `);
  await q(`insert into public.term_slots values ($1, $2, null, $3, $4, 6), ($5, $6, null, $3, $4, 0)`,
    [SLOT, TERM, LOC1, JSON.stringify(pattern), DSLOT, DRAFT]);
  await q(`
    insert into public.activity_sessions (activity_id, starts_at, ends_at, location_id, term_slot_id, term_session_no)
    select $1, ((($2::date + 7 * i) + time '09:00') at time zone 'Asia/Singapore'),
           ((($2::date + 7 * i) + time '09:00') at time zone 'Asia/Singapore') + interval '45 minutes',
           $3, $4, i + 1
    from generate_series(0, 5) i`, [ACT, start, LOC1, SLOT]);
  // Parent A has the whole term; parent B one upcoming single; a cancelled booking is ignored.
  await q(`insert into public.bookings (session_id, user_id, status) select id, $1, 'confirmed' from public.activity_sessions`, [PA]);
  await q(`insert into public.bookings (session_id, user_id, status)
           select id, $1, 'confirmed' from public.activity_sessions where starts_at > now() order by starts_at desc limit 1`, [PB]);
  await q(`insert into public.bookings (session_id, user_id, status)
           select id, gen_random_uuid(), 'cancelled' from public.activity_sessions where starts_at > now() limit 1`);
}
const edit = (slots, term = TERM) => db.query(`select public.edit_published_term($1, $2::jsonb) as n`, [term, JSON.stringify(slots)]);
const sessions = () => q(`select starts_at, ends_at, location_id from public.activity_sessions order by term_session_no`);

// ---------------------------------------------------------------------------
await seed();
await asUser(VENDOR);
await ok('venue only: upcoming sessions move venue, times and past sessions stay', async () => {
  const before = await sessions();
  const n = (await edit([{ id: SLOT, pattern, location_id: LOC2 }])).rows[0].n;
  eq(n, 3, 'sessions changed');
  const after = await sessions();
  for (let i = 0; i < 6; i++) {
    eq(after[i].starts_at.getTime(), before[i].starts_at.getTime(), `session ${i + 1} time`);
    eq(after[i].location_id, i < 3 ? LOC1 : LOC2, `session ${i + 1} venue`);
  }
  eq((await one(`select location_id from public.term_slots where id = $1`, [SLOT])).location_id, LOC2, 'slot venue');
});
await ok('venue only: one notice per family, none per session', async () => {
  const rows = await q(`select user_id, type, title, data from public.notifications order by user_id`);
  eq(rows.length, 2, 'notices');
  eq(rows[0].user_id, PA, 'first recipient');
  eq(rows[1].user_id, PB, 'second recipient');
  eq(rows[0].type, 'session_rescheduled', 'type');
  eq(rows[0].title, 'Term details changed', 'title');
  const ch = rows[0].data.changes;
  eq(ch.length, 1, 'changes listed');
  eq(ch[0].label, 'Venue', 'label');
  eq(ch[0].old, 'Studio One, 1 Main St', 'old venue');
  eq(ch[0].new, 'Studio Two, 2 High St', 'new venue');
  eq(rows[0].data.activity_name, 'Baby Swim · Term 1', 'activity name');
  eq(rows[0].data.address, 'Studio Two, 2 High St', 'address');
  return JSON.stringify(ch);
});

await seed();
await asUser(VENDOR);
const newDow = (dow + 2) % 7;
const moved = { ...pattern, days: [newDow], time: '10:00', duration: 60 };
await ok('new days and time: the 3 upcoming sessions move onto the next 3 new dates', async () => {
  const before = await sessions();
  await edit([{ id: SLOT, pattern: moved, location_id: LOC1 }]);
  const after = await sessions();
  for (let i = 0; i < 3; i++) eq(after[i].starts_at.getTime(), before[i].starts_at.getTime(), `past session ${i + 1}`);
  const want = await q(`
    select ((($1::date + d) + time '10:00') at time zone 'Asia/Singapore') as ts
    from unnest(array[16, 23, 30]) d order by d`, [start]);
  for (let i = 0; i < 3; i++) {
    eq(after[i + 3].starts_at.getTime(), want[i].ts.getTime(), `upcoming session ${i + 1} start`);
    eq(after[i + 3].ends_at.getTime() - after[i + 3].starts_at.getTime(), 60 * 60000, `upcoming session ${i + 1} length`);
  }
  eq((await one(`select count(*)::int as n from public.activity_sessions`)).n, 6, 'no session added');
});
await ok('new days: stored by session count so the date list matches (2 past + 3 upcoming)', async () => {
  const p = (await one(`select pattern from public.term_slots where id = $1`, [SLOT])).pattern;
  eq(p.count, 5, 'count');
  eq(p.days[0], newDow, 'days');
});
await ok('new days: one notice per family with days, length and dates', async () => {
  const rows = await q(`select user_id, data from public.notifications order by user_id`);
  eq(rows.length, 2, 'notices');
  const labels = rows[0].data.changes.map((c) => c.label).sort().join(',');
  eq(labels, 'Days and time,Length,Upcoming sessions', 'labels');
  const dt = rows[0].data.changes.find((c) => c.label === 'Days and time');
  if (!/9:00 AM$/.test(dt.old) || !/10:00 AM$/.test(dt.new)) throw new Error(`label ${JSON.stringify(dt)}`);
  return JSON.stringify(rows[0].data.changes);
});

await seed();
await asUser(VENDOR);
await rejects('changing the number of weeks is refused', () => edit([{ id: SLOT, pattern: { ...pattern, weeks: 8 }, location_id: LOC1 }]), 'keeps its number of sessions');
await rejects('changing to a session count is refused', () => edit([{ id: SLOT, pattern: { ...pattern, count: 8 }, location_id: LOC1 }]), 'keeps its number of sessions');
await rejects('another vendor’s venue is refused', () => edit([{ id: SLOT, pattern, location_id: LOC_OTHER }]), 'not one of yours');
await rejects('a draft term is refused', () => edit([{ id: DSLOT, pattern, location_id: LOC2 }], DRAFT), 'Only a published term');
await rejects('a slot from another term is refused', () => edit([{ id: DSLOT, pattern, location_id: LOC2 }]), 'not part of this term');
await asUser(OTHER);
await rejects('another provider is refused', () => edit([{ id: SLOT, pattern, location_id: LOC2 }]), 'not authorized');
await asUser(VENDOR);
await ok('nothing changed: nothing moves and nobody is told', async () => {
  eq((await edit([{ id: SLOT, pattern, location_id: LOC1 }])).rows[0].n, 0, 'moved');
  eq((await one(`select count(*)::int as n from public.notifications`)).n, 0, 'notices');
});
await rejects('a direct pattern change on a published slot is still refused', () =>
  q(`update public.term_slots set pattern = $1 where id = $2`, [JSON.stringify(moved), SLOT]), 'fixed');
await ok('moving one session on its own still sends the usual per-session notice', async () => {
  await q(`update public.activity_sessions set starts_at = starts_at + interval '1 hour'
           where id = (select id from public.activity_sessions where starts_at > now() order by starts_at limit 1)`);
  const rows = await q(`select title from public.notifications`);
  eq(rows.length, 1, 'notices');
  eq(rows[0].title, 'Class details changed', 'title');
});
await ok('term_pattern_label reads per-day times', async () => {
  const l = (await one(`select public.term_pattern_label($1::jsonb) as l`, [JSON.stringify({
    days: [3, 1], time: '16:00', perDay: true, dayTimes: { 1: { time: '16:00' }, 3: { time: '17:30' } },
  })])).l;
  eq(l, 'Mon 4:00 PM, Wed 5:30 PM', 'label');
  const s = (await one(`select public.term_pattern_label($1::jsonb) as l`, [JSON.stringify({ days: [0, 6], time: '09:00' })])).l;
  eq(s, 'Sat & Sun, 9:00 AM', 'same-time label');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
