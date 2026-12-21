/**
 * A PGlite database with the live schema of the `public` schema: tables, constraints, unique indexes,
 * functions and triggers, but no data. For migration tests that need the real functions and triggers
 * (booking gates, make-up credit, notices) rather than hand-made stand-ins.
 *
 *   import { prodSchemaDb } from '../../scripts/lib/prod-schema-pglite.mjs';
 *   const { db, skipped } = await prodSchemaDb();            // reads the database in SUPABASE_DB_URL
 *   const { db } = await prodSchemaDb({ envFile: '.env.test.local', urlVar: 'TEST_SUPABASE_DB_URL' });
 *
 * BB_ENV_FILE names another env file (e.g. from a worktree: BB_ENV_FILE=../../../.env.local).
 * The database is only READ (catalog queries). The snapshot is cached in the OS temp folder for an hour.
 * auth.uid() and auth.role() read the settings test.uid and test.role; net.http_post and the vault are
 * stubs. pg_trgm's C functions can't load in PGlite and are skipped (`skipped` counts what didn't load).
 */
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { PGlite } from '@electric-sql/pglite';
import { parseDbUrl } from './db-url.mjs';

async function snapshot(url) {
  const sql = postgres(parseDbUrl(url), { max: 1, prepare: false });
  try {
    const cols = await sql`
      select c.relname, a.attname, format_type(a.atttypid, a.atttypmod) typ, a.attnotnull nn,
             pg_get_expr(d.adbin, d.adrelid) def, a.attgenerated gen
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
      where n.nspname = 'public' and c.relkind in ('r', 'p') order by c.relname, a.attnum`;
    const byTable = {};
    for (const r of cols) (byTable[r.relname] ||= []).push(r);
    const seqs = await sql`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'S'`;
    const tables = [
      ...seqs.map((s) => `create sequence public.${s.relname};`),
      ...Object.entries(byTable).map(([t, cs]) => `create table public.${t} (${cs.map((c) =>
        `"${c.attname}" ${c.typ}${c.gen === 's' ? ` generated always as (${c.def}) stored` : c.def ? ` default ${c.def}` : ''}${c.nn ? ' not null' : ''}`).join(', ')});`),
    ];
    const cons = await sql`
      select c.relname, co.conname, pg_get_constraintdef(co.oid) def
      from pg_constraint co join pg_class c on c.oid = co.conrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and co.contype in ('p', 'u', 'c') order by co.contype desc`;
    const idx = await sql`
      select pg_get_indexdef(i.indexrelid) def
      from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and i.indisunique and not i.indisprimary
        and not exists (select 1 from pg_constraint co where co.conindid = i.indexrelid)`;
    const fns = await sql`select pg_get_functiondef(p.oid) def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`;
    const trg = await sql`select pg_get_triggerdef(t.oid) def from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and not t.tgisinternal`;
    const authUsers = await sql`select a.attname, format_type(a.atttypid, a.atttypmod) typ from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'auth' and c.relname = 'users' and a.attnum > 0 and not a.attisdropped`;
    return {
      tables,
      constraints: [...cons.map((c) => `alter table public.${c.relname} add constraint "${c.conname}" ${c.def};`), ...idx.map((i) => `${i.def};`)],
      functions: fns.map((f) => `${f.def};`),
      triggers: trg.map((t) => `${t.def};`),
      authUsers,
    };
  } finally {
    await sql.end();
  }
}

export async function prodSchemaDb({ envFile = process.env.BB_ENV_FILE ?? '.env.local', urlVar = 'SUPABASE_DB_URL', maxAgeMs = 3600_000 } = {}) {
  const dir = join(tmpdir(), 'babybrain-schema-snapshot');
  mkdirSync(dir, { recursive: true });
  const cache = join(dir, `${urlVar}.json`);
  let snap;
  if (existsSync(cache) && Date.now() - statSync(cache).mtimeMs < maxAgeMs) {
    snap = JSON.parse(readFileSync(cache, 'utf8'));
  } else {
    process.loadEnvFile(envFile);
    if (!process.env[urlVar]) throw new Error(`${urlVar} is not set in ${envFile}`);
    snap = await snapshot(process.env[urlVar]);
    writeFileSync(cache, JSON.stringify(snap));
  }

  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema net; create schema vault; create schema extensions;
    create table vault.decrypted_secrets (name text, decrypted_secret text);
    create table auth.users (${snap.authUsers.map((c) => `"${c.attname}" ${c.typ}`).join(', ')});
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('test.role', true), ''), 'authenticated') $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    create function auth.email() returns text language sql stable as $$ select null::text $$;
    create function net.http_post(url text default null, body jsonb default null, params jsonb default null, headers jsonb default null, timeout_milliseconds int default null)
      returns bigint language sql as $$ select 1::bigint $$;
    set check_function_bodies = off;
  `);
  const skipped = { tables: 0, functions: 0, constraints: 0, triggers: 0 };
  for (const kind of ['tables', 'functions', 'constraints', 'triggers']) {
    for (const stmt of snap[kind]) {
      try { await db.exec(stmt); } catch { skipped[kind]++; }
    }
  }
  await db.exec('set check_function_bodies = on;');
  return { db, skipped };
}
