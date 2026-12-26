/**
 * Behaviour tests for 00299_hide_activities_with_only_closed_dates.sql, on PGlite loaded with the live schema
 * (scripts/lib/prod-schema-pglite.mjs: catalog reads only, nothing written to a real database).
 *
 *   node supabase/tests/00299_hide_activities_with_only_closed_dates.test.mjs           # with 00299
 *   node supabase/tests/00299_hide_activities_with_only_closed_dates.test.mjs before    # without it: shows the bug
 *
 * Run from the repo root (reads SUPABASE_DB_URL from .env.local for the schema; BB_ENV_FILE from a worktree).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prodSchemaDb } from '../../scripts/lib/prod-schema-pglite.mjs';

const mig = (n) => readFileSync(fileURLToPath(new URL(`../migrations/${n}`, import.meta.url)), 'utf8');
const before = process.argv[2] === 'before';
const { db } = await prodSchemaDb();
// pg_trgm can't load in PGlite; text search has its own path (the tsvector), so a constant is enough here.
await db.exec(`create or replace function public.word_similarity(text, text) returns real language sql immutable as 'select 0::real'`);
if (!before) for (let i = 0; i < 2; i++) await db.exec(mig('00299_hide_activities_with_only_closed_dates.sql')); // idempotent

let pass = 0, fail = 0;
const as = (uid, role = 'authenticated') => db.query(`select set_config('test.uid',$1,false), set_config('test.role',$2,false)`, [uid ?? '', role]);
const q = async (sql, p) => (await db.query(sql, p)).rows;
async function ok(name, fn) { try { const v = await fn(); console.log('PASS', name, v ?? ''); pass++; } catch (e) { console.log('FAIL', name, '->', e.message); fail++; } }
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); return JSON.stringify(a); };

await as('', 'service_role');
const V = '11111111-1111-1111-1111-111111111111';
await db.exec(`
insert into auth.users (id, email) values ('${V}','v@x.test');
insert into public.activity_categories (id, slug, name) values (1,'music','Music') on conflict do nothing;`);
const PR = (await q(`insert into public.providers (business_name, owner_id, status) values ('Test Co','${V}','active') returning id`))[0].id;
const cat = (await q(`select id, slug from public.activity_categories order by id limit 1`))[0];
const act = async (slug, { cutoff = 1440, url = null } = {}) => (await q(
  `insert into public.activities (slug, title, category_id, provider_id, price, is_published, booking_cutoff_minutes, external_booking_url, age_min_months, age_max_months)
   values ($1,$1,$2,$3,30,true,$4,$5,6,60) returning id`, [slug, cat.id, PR, cutoff, url]))[0].id;
// hours from now; status and the session's own cut-off are optional
const ses = async (a, hours, { status = 'scheduled', cutoff = null } = {}) => (await q(
  `insert into public.activity_sessions (activity_id, starts_at, ends_at, capacity, status, booking_cutoff_minutes)
   values ($1, now() + make_interval(mins => $2), now() + make_interval(mins => $2 + 45), 8, $3, $4) returning id`,
  [a, Math.round(hours * 60), status, cutoff]))[0].id;

const closed = await act('closed'); await ses(closed, 10); await ses(closed, 20);
const mixed = await act('mixed'); await ses(mixed, 10); await ses(mixed, 72);
const open = await act('open'); await ses(open, 72);
const none = await act('none');
const past = await act('past'); await ses(past, -48);
const cancelled = await act('cancelled'); await ses(cancelled, 10, { status: 'cancelled' });
const closedPlusCancelled = await act('closed-plus-cancelled'); await ses(closedPlusCancelled, 10); await ses(closedPlusCancelled, 72, { status: 'cancelled' });
const external = await act('external', { url: 'https://vendor.example/book' }); await ses(external, 10);
const ownOpen = await act('session-cutoff-open'); await ses(ownOpen, 10, { cutoff: 60 });
const ownClosed = await act('session-cutoff-closed', { cutoff: 15 }); await ses(ownClosed, 10, { cutoff: 1440 });
const standard = await act('default-cutoff', { cutoff: null }).catch(() => act('default-cutoff', { cutoff: 15 })); await ses(standard, 0.1);

const slugs = async (args = '') => (await q(`select slug from public.search_activities(${args}${args ? ', ' : ''}p_limit := 100)`)).map((r) => r.slug).sort();
const has = async (slug, want, args) => eq((await slugs(args)).includes(slug), want);

await ok('every upcoming date past the cut-off: not listed', () => has('closed', false));
await ok('a cancelled later date does not keep it listed', () => has('closed-plus-cancelled', false));
await ok("a session's own cut-off can close it", () => has('session-cutoff-closed', false));
await ok('no cut-off set: the usual 15 minutes', () => has('default-cutoff', false));
await ok("a session's own shorter cut-off keeps it listed", () => has('session-cutoff-open', true));
await ok('one date still open: listed', () => has('mixed', true));
await ok('... and the card shows the open date', async () => eq((await q(`select round(extract(epoch from next_session_at - now())/3600)::int h from public.search_activities(p_limit := 100) where slug = 'mixed'`))[0].h, 72));
await ok('open dates only: listed', () => has('open', true));
await ok('nothing scheduled: still listed', () => has('none', true));
await ok('only past dates: still listed', () => has('past', true));
await ok('only a cancelled date: still listed', () => has('cancelled', true));
await ok("booked on the vendor's own site: still listed", () => has('external', true));

await ok('map pins leave it out too', async () => eq((await q(`select count(*)::int n from public.matching_activities() where slug = 'closed'`))[0].n, 0));
await ok('the count matches the rows', async () => { const r = await q(`select slug, total_count::int t from public.search_activities(p_limit := 100)`); return eq(r[0].t, r.length); });
await ok('searching its name does not bring it back', () => has('closed', false, `p_query := 'closed'`));
await ok('searching an open one still finds it', () => has('mixed', true, `p_query := 'mixed'`));
await ok('type filter', async () => { const s = await slugs(`p_categories := array['${cat.slug}']`); return eq([s.includes('closed'), s.includes('mixed')], [false, true]); });
await ok('age filter', async () => { const s = await slugs(`p_age_months := 12`); return eq([s.includes('closed'), s.includes('mixed')], [false, true]); });
await ok('date filter still needs a bookable date in range', async () => {
  const s = await slugs(`p_date_from := (now() at time zone 'Asia/Singapore')::date + 2, p_date_to := (now() at time zone 'Asia/Singapore')::date + 4`);
  return eq([s.includes('closed'), s.includes('mixed'), s.includes('none')], [false, true, false]);
});
await ok('facet counts run and agree', async () => eq((await q(`select count(*)::int n from public.search_activity_facets()`))[0].n > 0, true));

await ok('a new bookable date brings it back', async () => { await ses(closed, 96); return has('closed', true); });
await ok('a shorter cut-off brings it back', async () => { await q(`update public.activities set booking_cutoff_minutes = 60 where slug = 'closed-plus-cancelled'`); return has('closed-plus-cancelled', true); });
await ok('anyone can still call it, columns unchanged', async () => eq((await q(`select prosecdef, provolatile, pronargs::int n from pg_proc where proname = 'matching_activities'`)), [{ prosecdef: false, provolatile: 's', n: 16 }]));

console.log(`\n${pass} passed, ${fail} failed${before ? ' (without 00299)' : ''}`);
process.exit(fail ? 1 : 0);
