/**
 * Which migrations does each database have? Read-only.
 *
 *   node scripts/check-migrations.mjs                 # production and test side by side
 *   node scripts/check-migrations.mjs --only test     # one database
 *   node scripts/check-migrations.mjs --from 00256    # start the list later (default 00245)
 *   node scripts/check-migrations.mjs --list          # no database: show what would be probed
 *   node scripts/check-migrations.mjs --sql           # print the same check as ONE read-only SELECT to
 *                                                     # paste into the Supabase SQL editor (either project)
 *   node scripts/check-migrations.mjs --dir <path>    # also read migration files from this folder
 *
 * Databases (from the env files the other db scripts use):
 *   production  SUPABASE_DB_URL        in .env.local
 *   test        TEST_SUPABASE_DB_URL   in .env.test.local
 *
 * Migration files are read from supabase/migrations here AND from every git worktree of this repo,
 * so a migration that only exists on an unmerged branch (or in another session's worktree) is
 * listed too. Files with the same name are the same file.
 *
 * For each migration and database it reports one of:
 *   recorded   a row in supabase_migrations.schema_migrations (what `supabase db push` checks)
 *   by hand    no row, but every object the file creates is there (applied in the SQL editor)
 *   partial    some of its objects are there, some are not (half-applied: look closely)
 *   missing    no row and none of its objects
 *   unknown    no row, and the file creates nothing this script can look for (it only replaces
 *              functions that already existed), so "applied or not" cannot be told from the schema
 *
 * Objects looked for: tables, added columns, indexes, triggers, and functions that this file is the
 * first to create. Nothing is written: every query runs in a read-only transaction. Passwords are
 * never printed.
 */
import postgres from 'postgres';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDbUrl } from './lib/db-url.mjs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const optAll = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));

const FROM = opt('--from', '00245');
const ONLY = opt('--only', null);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------- 1. the migration files, from this checkout and every worktree ---------- */
function worktreeDirs() {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
    return [...out.matchAll(/^worktree (.+)$/gm)].map((m) => path.join(m[1], 'supabase', 'migrations'));
  } catch {
    return [];
  }
}
const dirs = [path.join(ROOT, 'supabase', 'migrations'), ...worktreeDirs(), ...optAll('--dir').map((d) => path.resolve(d))];
const files = new Map(); // name -> { text, dirs[] }
for (const d of dirs) {
  if (!existsSync(d)) continue;
  for (const f of readdirSync(d)) {
    if (!/^\d{5}_.+\.sql$/.test(f)) continue;
    const text = readFileSync(path.join(d, f), 'utf8').replace(/\r\n/g, '\n');
    const prev = files.get(f);
    if (!prev) files.set(f, { text, dirs: [d] });
    else {
      prev.dirs.push(d);
      if (prev.text !== text) prev.differs = true; // same name, different content somewhere
    }
  }
}
const names = [...files.keys()].sort();

/* ---------- 2. what each file creates ---------- */
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*--.*$/gm, '');
const definedBefore = new Set(); // function names an earlier file already created
const probes = new Map(); // name -> { tables, columns, indexes, triggers, functions, redefined }
for (const f of names) {
  const t = strip(files.get(f).text);
  const lc = t.toLowerCase();
  const tables = [...new Set([...lc.matchAll(/create table (?:if not exists )?public\.(\w+)/g)].map((m) => m[1]))];
  const columns = [];
  for (const m of lc.matchAll(/alter table (?:if exists )?(?:only )?public\.(\w+)([\s\S]*?);/g)) {
    for (const c of m[2].matchAll(/add column (?:if not exists )?(\w+)/g)) columns.push(`${m[1]}.${c[1]}`);
  }
  const indexes = [...new Set([...lc.matchAll(/create (?:unique )?index (?:if not exists )?(\w+)/g)].map((m) => m[1]))];
  const triggers = [...new Set([...lc.matchAll(/create (?:or replace )?trigger (\w+)[\s\S]*?\bon (?:public\.)?(\w+)/g)].map((m) => `${m[2]}.${m[1]}`))];
  const fnAll = [...new Set([...lc.matchAll(/create (?:or replace )?function public\.(\w+)/g)].map((m) => m[1]))];
  const functions = fnAll.filter((n) => !definedBefore.has(n));
  const redefined = fnAll.filter((n) => definedBefore.has(n));
  fnAll.forEach((n) => definedBefore.add(n));
  // Dropped later in the same file (a function recreated with a new signature) still counts as created.
  probes.set(f, { tables, columns: [...new Set(columns)], indexes, triggers, functions, redefined });
}
// Files that only replace functions that already existed leave no new object to look for. For those,
// the text the new version of the function contains and the old one did not is looked for instead.
const FINGERPRINTS = {
  '00299': [{ fns: ['matching_activities'], contains: 'as bookable_ok' }],
  '00265': [{ fns: ['upcoming_activity_sessions', 'matching_activities', 'search_activities'], contains: 'starts_at > now() + make_interval(mins => coalesce(s.booking_cutoff_minutes, a.booking_cutoff_minutes, 15))' }],
  '00267': [{ fns: ['vendor_reschedule_booking'], contains: 'booking_group_id = v_bk.booking_group_id and session_id = v_bk.session_id' }],
};
const fingerprintFns = [...new Set(Object.values(FINGERPRINTS).flat().flatMap((x) => x.fns))];
const probeCount = (p, f) => p.tables.length + p.columns.length + p.indexes.length + p.triggers.length + p.functions.length + (FINGERPRINTS[f.slice(0, 5)]?.length ?? 0);

const shown = names.filter((f) => f.slice(0, 5) >= FROM);

if (flag('--list')) {
  for (const f of shown) {
    const p = probes.get(f);
    const x = files.get(f);
    console.log(`${f}  (${x.dirs.length} checkout${x.dirs.length > 1 ? 's' : ''}${x.differs ? ', DIFFERENT CONTENT between checkouts' : ''})`);
    console.log(`   probes: ${probeCount(p, f)}  tables=${p.tables.length} columns=${p.columns.length} indexes=${p.indexes.length} triggers=${p.triggers.length} functions=${p.functions.length}  (only redefines ${p.redefined.length} existing functions)`);
  }
  process.exit(0);
}

/* ---------- 2b. the same check as one SELECT for the SQL editor ---------- */
if (flag('--sql')) {
  const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
  const rows = [];
  for (const f of shown) {
    const p = probes.get(f);
    const v = f.slice(0, 5);
    for (const n of p.tables) rows.push([v, 'table', n, '']);
    for (const n of p.columns) rows.push([v, 'column', n, '']);
    for (const n of p.indexes) rows.push([v, 'index', n, '']);
    for (const n of p.triggers) rows.push([v, 'trigger', n, '']);
    for (const n of p.functions) rows.push([v, 'function', n, '']);
    for (const x of FINGERPRINTS[v] ?? []) rows.push([v, 'text', x.fns.join(','), x.contains]);
  }
  const migs = shown.map((f) => `(${q(f.slice(0, 5))}, ${q(f.slice(6).replace(/\.sql$/, ''))})`);
  console.log(`-- Which migrations (${shown[0]?.slice(0, 5)} onwards) does THIS Supabase project have? Read-only: one SELECT.
-- Run it in the SQL editor of the production project, then of the test project.
-- recorded = it has a row in supabase_migrations.schema_migrations (what \`supabase db push\` checks)
-- by hand  = no row, but everything the file creates is there (applied in the SQL editor)
-- PARTIAL  = some of it is there (half-applied); MISSING = none of it; unknown = nothing to look for
-- Generated by: node scripts/check-migrations.mjs --sql
with migs(version, name) as (values
  ${migs.join(',\n  ')}
),
checks(version, kind, name, extra) as (values
  ${rows.map((r) => `(${r.map(q).join(', ')})`).join(',\n  ')}
),
probed as (
  select c.version, c.kind, c.name,
    case c.kind
      when 'table' then exists (select 1 from information_schema.tables t where t.table_schema = 'public' and t.table_name = c.name)
      when 'column' then exists (select 1 from information_schema.columns k where k.table_schema = 'public' and k.table_name || '.' || k.column_name = c.name)
      when 'index' then exists (select 1 from pg_indexes i where i.schemaname = 'public' and i.indexname = c.name)
      when 'trigger' then exists (
        select 1 from pg_trigger g join pg_class r on r.oid = g.tgrelid join pg_namespace n on n.oid = r.relnamespace
        where n.nspname = 'public' and not g.tgisinternal and r.relname || '.' || g.tgname = c.name)
      when 'function' then exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = c.name)
      when 'text' then exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = any (string_to_array(c.name, ',')) and position(c.extra in p.prosrc) > 0)
    end as found
  from checks c
),
summary as (
  select version, count(*) as total, count(*) filter (where found) as found,
         string_agg(kind || ' ' || name, ', ' order by kind, name) filter (where not found) as missing
  from probed group by version
)
select m.version, m.name,
  exists (select 1 from supabase_migrations.schema_migrations r where r.version = m.version) as recorded,
  coalesce(s.found, 0) || '/' || coalesce(s.total, 0) as objects,
  case
    when exists (select 1 from supabase_migrations.schema_migrations r where r.version = m.version) then 'recorded'
    when s.total is null then 'unknown'
    when s.found = s.total then 'by hand'
    when s.found = 0 then 'MISSING'
    else 'PARTIAL'
  end as status,
  left(s.missing, 200) as missing_objects
from migs m left join summary s using (version)
order by m.version;`);
  process.exit(0);
}

/* ---------- 3. ask a database ---------- */
async function inspect(label, envFile, envVar) {
  const out = { label, error: null, ref: null, recorded: new Set(), has: null };
  const envPath = path.join(ROOT, envFile);
  if (!existsSync(envPath)) { out.error = `${envFile} not found`; return out; }
  process.loadEnvFile(envPath);
  const url = process.env[envVar];
  if (!url) { out.error = `${envVar} is not set in ${envFile}`; return out; }
  let sql;
  try {
    const p = parseDbUrl(url);
    out.ref = p.username.includes('.') ? p.username.split('.')[1] : p.host;
    sql = postgres({ ...p, prepare: false, ssl: process.env.CHECK_MIGRATIONS_NO_SSL ? false : 'require', max: 1, connect_timeout: 15 });
    await sql.begin('read only', async (tx) => {
      const rec = await tx`select version from supabase_migrations.schema_migrations`;
      out.recorded = new Set(rec.map((r) => String(r.version)));
      const tables = new Set((await tx`select table_name n from information_schema.tables where table_schema = 'public'`).map((r) => r.n));
      const columns = new Set((await tx`select table_name || '.' || column_name n from information_schema.columns where table_schema = 'public'`).map((r) => r.n));
      const indexes = new Set((await tx`select indexname n from pg_indexes where schemaname = 'public'`).map((r) => r.n));
      const triggers = new Set((await tx`select c.relname || '.' || t.tgname n from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace ns on ns.oid = c.relnamespace where ns.nspname = 'public' and not t.tgisinternal`).map((r) => r.n));
      const functions = new Set((await tx`select distinct p.proname n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public'`).map((r) => r.n));
      const bodies = await tx`select p.proname n, p.prosrc src from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname = any(${fingerprintFns}::text[])`;
      out.has = { tables, columns, indexes, triggers, functions, bodies: new Map() };
      for (const b of bodies) out.has.bodies.set(b.n, [...(out.has.bodies.get(b.n) ?? []), b.src]);
    });
  } catch (e) {
    out.error = `${e.code ? e.code + ' ' : ''}${String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '<url>')}`.slice(0, 200);
  } finally {
    if (sql) await sql.end({ timeout: 3 }).catch(() => {});
  }
  return out;
}

function verdict(db, f) {
  if (db.error) return { sym: '  ?  ', word: 'no access', missing: [] };
  const version = f.slice(0, 5);
  if (db.recorded.has(version)) return { sym: ' yes ', word: 'recorded', missing: [] };
  const p = probes.get(f);
  const total = probeCount(p, f);
  if (total === 0) return { sym: ' ??? ', word: 'unknown', missing: [] };
  const checks = [
    ...p.tables.map((n) => ['table ' + n, db.has.tables.has(n)]),
    ...p.columns.map((n) => ['column ' + n, db.has.columns.has(n)]),
    ...p.indexes.map((n) => ['index ' + n, db.has.indexes.has(n)]),
    ...p.triggers.map((n) => ['trigger ' + n, db.has.triggers.has(n)]),
    ...p.functions.map((n) => ['function ' + n, db.has.functions.has(n)]),
    ...(FINGERPRINTS[version] ?? []).map((x) => ['new text in ' + x.fns[0], x.fns.some((n) => (db.has.bodies.get(n) ?? []).some((src) => src.includes(x.contains)))]),
  ];
  const got = checks.filter((c) => c[1]).length;
  const missing = checks.filter((c) => !c[1]).map((c) => c[0]);
  if (got === total) return { sym: ' hand', word: 'by hand', missing: [] };
  if (got === 0) return { sym: ' NO  ', word: 'missing', missing };
  return { sym: ' PART', word: 'partial', missing };
}

const targets = [
  ['prod', '.env.local', 'SUPABASE_DB_URL'],
  ['test', '.env.test.local', 'TEST_SUPABASE_DB_URL'],
].filter(([l]) => !ONLY || ONLY === l);

const dbs = [];
for (const [l, e, v] of targets) dbs.push(await inspect(l, e, v));

console.log('');
for (const d of dbs) console.log(`${d.label.padEnd(5)} ${d.error ? 'COULD NOT READ: ' + d.error : 'project ' + d.ref + ', ' + d.recorded.size + ' migrations recorded'}`);
console.log('');
console.log(`${'migration'.padEnd(62)}${dbs.map((d) => d.label.padEnd(8)).join('')}`);
const result = new Map();
for (const f of shown) {
  const row = dbs.map((d) => verdict(d, f));
  result.set(f, row);
  const note = files.get(f).differs ? '  <- file differs between checkouts' : '';
  console.log(`${f.slice(0, 60).padEnd(62)}${row.map((r) => r.sym.padEnd(8)).join('')}${note}`);
}
console.log('\n yes = recorded   hand = objects present, not recorded   PART = half-applied   NO = missing   ??? = cannot tell from schema   ? = no access');

console.log('');
for (let i = 0; i < dbs.length; i++) {
  const d = dbs[i];
  if (d.error) continue;
  const todo = shown.filter((f) => ['missing', 'partial'].includes(result.get(f)[i].word));
  const unrecordedButThere = shown.filter((f) => result.get(f)[i].word === 'by hand');
  const unknown = shown.filter((f) => result.get(f)[i].word === 'unknown');
  console.log(`${d.label.toUpperCase()} still needs:   ${todo.length ? todo.map((f) => f.slice(0, 5)).join(', ') : 'nothing found missing'}`);
  for (const f of todo.filter((f) => result.get(f)[i].word === 'partial')) {
    console.log(`   ${f.slice(0, 5)} is only partly there; missing: ${result.get(f)[i].missing.slice(0, 5).join(', ')}${result.get(f)[i].missing.length > 5 ? ' …' : ''}`);
  }
  if (unrecordedButThere.length) console.log(`   applied by hand (no history row, so db push would try them again): ${unrecordedButThere.map((f) => f.slice(0, 5)).join(', ')}`);
  if (unknown.length) console.log(`   cannot be told from the schema and not recorded: ${unknown.map((f) => f.slice(0, 5)).join(', ')}`);
  console.log('');
}
const stray = shown.filter((f) => !existsSync(path.join(ROOT, 'supabase', 'migrations', f)));
if (stray.length) console.log(`Not in this checkout's supabase/migrations (so \`supabase db push\` from here will not see them): ${stray.map((f) => f.slice(0, 5)).join(', ')}`);
process.exit(dbs.some((d) => d.error) ? 1 : 0);
