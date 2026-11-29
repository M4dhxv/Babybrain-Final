/**
 * A parent who retries a checkout that already holds make-up credit must not pay for that part twice.
 *
 * Runs the real /api/bookings/checkout handler against an in-process Postgres (PGlite) with the real
 * 00276 make-up credit SQL. Only Stripe, the signed-in user and the Supabase client are stand-ins, so
 * nothing touches a real database or takes a payment.
 *
 *   npm i --no-save @electric-sql/pglite
 *   node scripts/test-checkout-held-credit.mjs
 */
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

// ---- load the route's TypeScript, with the outside world swapped out --------------------------
const root = new URL('../', import.meta.url);
const stubs = {
  'next/server': `export const NextResponse = Response;`,
  '@/lib/stripe': `
    export const ONE_OFF_PAYMENT_METHODS = ['card'];
    export const getStripe = () => ({ checkout: { sessions: { create: async (p) => {
      globalThis.__stripe.push(p); return { url: 'https://stripe.test/pay' }; } } } });`,
  '@/lib/api-auth': `export const getAuthedContext = async () => ({ supabase: globalThis.__db, user: globalThis.__user });`,
  '@/lib/supabase/admin': `export const createAdminClient = () => globalThis.__db;`,
};

registerHooks({
  resolve(specifier, context, next) {
    if (specifier in stubs) return { url: `stub:${specifier}`, shortCircuit: true };
    let base = null;
    if (specifier.startsWith('@/')) base = new URL(specifier.slice(2), root);
    else if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts')) base = new URL(specifier, context.parentURL);
    if (base) {
      for (const suffix of ['.ts', '/index.ts', '']) {
        const url = new URL(base.href + suffix);
        if (url.pathname.endsWith('.ts') && existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith('stub:')) return { format: 'module', source: stubs[url.slice(5)], shortCircuit: true };
    if (url.endsWith('.ts')) {
      return { format: 'module', source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8')), shortCircuit: true };
    }
    return next(url, context);
  },
});

// ---- database ---------------------------------------------------------------------------------
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, root)), 'utf8').replace(/\r\n/g, '\n');
const pg = new PGlite();
await pg.exec(read('supabase/tests/00276_make_up_credit.test.mjs').match(/const stub = `([\s\S]*?)`;\n/)[1]);
await pg.exec(read('supabase/migrations/00276_make_up_credit.sql'));
// Columns the route reads that the 00276 test setup has no use for.
await pg.exec(`
  alter table public.providers add column stripe_account_id text, add column payouts_enabled boolean default false;
  alter table public.activities add column address text, add column allow_additional_people boolean default true;
  alter table public.activity_sessions add column ends_at timestamptz, add column location_id uuid,
    add column teacher_name text, add column studio text;
  alter table public.bookings add column booking_group_id uuid, add column waitlist_pay_invited boolean default false,
    add column checkout_started_at timestamptz, add column pending_since timestamptz, add column term_booking_kind text;
  alter table public.booking_addons add column addon_id uuid, add column kind text, add column name text,
    add column person_names text[], add column person_ages int[], add column age_min int, add column age_max int,
    add column paid_at timestamptz, add column stripe_payment_intent text;
  create table public.activity_addons (id uuid primary key default gen_random_uuid(), activity_id uuid, name text,
    price_cents int, max_per_booking int, min_age int, max_age int, active boolean default true);
`);

const q = async (sql, params) => (await pg.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];

/** Just enough of supabase-js for this route, over PGlite. */
let failHeldRead = false;
function from(table) {
  const where = [];
  const params = [];
  let op = 'select', cols = '*', payload = null, limit = null, single = false, order = '';
  const bind = (v) => `$${params.push(v)}`;
  const run = async () => {
    if (failHeldRead && op === 'select' && table === 'bookings' && cols.includes('credit_cents')) {
      return { data: null, error: { message: 'connection reset' } };
    }
    const filter = () => (where.length ? ` where ${where.map((w) => w()).join(' and ')}` : '');
    const columns = cols.replace(/,?\s*\w+\([^()]*(\([^()]*\))?[^()]*\)/g, '').trim() || '*';
    let sql;
    if (op === 'insert') {
      const rows = [].concat(payload);
      const keys = Object.keys(rows[0]);
      const values = rows.map((r) => `(${keys.map((k) => bind(r[k])).join(',')})`).join(',');
      sql = `insert into public.${table} (${keys.join(',')}) values ${values} returning ${columns}`;
    } else if (op === 'update') {
      const set = Object.entries(payload).map(([k, v]) => `${k} = ${bind(v)}`).join(', ');
      sql = `update public.${table} set ${set}${filter()} returning *`;
    } else if (op === 'delete') {
      sql = `delete from public.${table}${filter()}`;
    } else {
      const wanted = cols.includes('(') ? '*' : columns;
      sql = `select ${wanted} from public.${table}${filter()}${order}${limit ? ` limit ${limit}` : ''}`;
    }
    try {
      const rows = await q(sql, params);
      if (cols.includes('activities(')) {
        for (const r of rows) r.activities = await one('select * from public.activities where id = $1', [r.activity_id]);
      }
      return { data: single ? rows[0] ?? null : rows, error: null };
    } catch (e) {
      return { data: null, error: { message: e.message } };
    }
  };
  const api = {
    select(c) { cols = c; return api; },
    insert(p) { op = 'insert'; payload = p; return api; },
    update(p) { op = 'update'; payload = p; return api; },
    delete() { op = 'delete'; return api; },
    eq(c, v) { where.push(() => `${c} = ${bind(v)}`); return api; },
    neq(c, v) { where.push(() => `${c} <> ${bind(v)}`); return api; },
    in(c, v) { where.push(() => (v.length ? `${c} in (${v.map(bind).join(',')})` : 'false')); return api; },
    not(c) { where.push(() => `${c} is not null`); return api; },
    order(c) { order = ` order by ${c}`; return api; },
    limit(n) { limit = n; return api; },
    maybeSingle() { single = true; return api; },
    then(ok, bad) { return run().then(ok, bad); },
  };
  return api;
}
async function rpc(name, args) {
  const keys = Object.keys(args);
  const values = keys.map((k) => {
    const v = args[k];
    const isJson = v !== null && typeof v === 'object' && !(Array.isArray(v) && v.every((x) => typeof x === 'string'));
    return isJson ? JSON.stringify(v) : v;
  });
  try {
    const rows = await q(`select * from public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, values);
    const scalar = rows.length === 1 && Object.keys(rows[0]).length === 1 && name in rows[0];
    return { data: scalar ? rows[0][name] : rows, error: null };
  } catch (e) {
    return { data: null, error: { message: e.message } };
  }
}
globalThis.__db = { from, rpc };
globalThis.__stripe = [];

const { POST } = await import(pathToFileURL(fileURLToPath(new URL('app/api/bookings/checkout/route.ts', root))).href);

// ---- helpers ----------------------------------------------------------------------------------
/** A fresh vendor, parent and $20 class, a make-up balance, and `seats` pending seats in one group. */
async function scene({ balanceCents, seats = 1, price = 20 }) {
  const vendor = (await one(`insert into providers (business_name) values ('Little Fish') returning id`)).id;
  const parent = (await one(`insert into parent_profiles (full_name) values ('Parent') returning id`)).id;
  const activity = (await one(`insert into activities (provider_id, title, slug, price) values ($1,'Swim','swim',$2) returning id`, [vendor, price])).id;
  const session = (await one(`insert into activity_sessions (activity_id, starts_at, capacity) values ($1, now() + interval '3 days', 10) returning id`, [activity])).id;
  if (balanceCents > 0) {
    await q(`insert into make_up_tokens (provider_id, user_id, amount_cents, balance_cents, auto_issued) values ($1,$2,$3,$3,true)`, [vendor, parent, balanceCents]);
  }
  const group = (await one(`select gen_random_uuid() as id`)).id;
  for (let i = 0; i < seats; i++) {
    await q(`insert into bookings (user_id, session_id, booking_group_id) values ($1,$2,$3)`, [parent, session, group]);
  }
  globalThis.__user = { id: parent };
  return { vendor, parent, activity, session, group };
}
/** One press of Pay. Returns what the card is asked for (null when no Stripe checkout was made). */
async function pay(s, extra = {}) {
  const before = globalThis.__stripe.length;
  const res = await POST(new Request('https://app.test/api/bookings/checkout', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://app.test' },
    body: JSON.stringify({ group_id: s.group, ...extra }),
  }));
  const body = await res.json();
  const made = globalThis.__stripe.length > before ? globalThis.__stripe.at(-1) : null;
  return {
    status: res.status,
    body,
    card: made ? made.line_items.reduce((n, l) => n + l.price_data.unit_amount * l.quantity, 0) : null,
    metadataCredit: Number(made?.metadata.credit_cents ?? 0),
  };
}
const balance = async (s) => Number((await one(`select make_up_credit_balance($1,$2) as c`, [s.parent, s.vendor])).c);
const spent = async (s, status) => Number((await one(
  `select coalesce(sum(amount_cents),0) as c from make_up_token_spends where user_id = $1 and status = $2`, [s.parent, status])).c);
/** What the webhook does when the card payment succeeds. */
const settle = (s) => q(`update bookings set status = 'confirmed', payment_status = 'paid' where booking_group_id = $1`, [s.group]);

let passed = 0, failed = 0;
const eq = (a, b, what) => { if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`); };
async function test(name, run) {
  try { await run(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name}  -> ${e.message}`); }
}

// ---- the bug ----------------------------------------------------------------------------------
await test('retry after the hold used up the balance: card pays only the rest, credit counted once', async () => {
  const s = await scene({ balanceCents: 1500 });
  const first = await pay(s, { use_credit: true });
  eq(first.card, 500, 'first attempt card');
  eq(await balance(s), 0, 'balance while on Stripe');
  // Back, then Pay again: the balance reads 0, so the app no longer sends use_credit.
  const again = await pay(s);
  await settle(s);
  eq(again.card + (await spent(s, 'applied')), 2000, 'card + credit taken for a $20 class');
  eq(again.card, 500, 'retry card');
  eq(again.metadataCredit, 1500, 'retry metadata credit_cents');
});

await test('retry of a two-seat party without use_credit keeps the held credit', async () => {
  const s = await scene({ balanceCents: 2500, seats: 2 });
  eq((await pay(s, { use_credit: true })).card, 1500, 'first attempt card');
  eq((await pay(s)).card, 1500, 'retry card');
  eq(await spent(s, 'held'), 2500, 'held, not taken twice');
});

await test('held credit covers the whole price: confirmed with no card', async () => {
  const s = await scene({ balanceCents: 1500 });
  await pay(s, { use_credit: true });
  await q(`update activities set price = 15 where id = $1`, [s.activity]);
  const again = await pay(s);
  eq(again.card, null, 'no Stripe checkout');
  eq(again.body.credit_only, true, 'credit_only');
  eq((await one(`select status from bookings where booking_group_id = $1`, [s.group])).status, 'confirmed', 'seat');
});

await test('retry that would leave under 50c on the card keeps 50c and hands the difference back', async () => {
  const s = await scene({ balanceCents: 1980 });
  const addon = (await one(`insert into activity_addons (activity_id, name, price_cents) values ($1,'Adult',1000) returning id`, [s.activity])).id;
  eq((await pay(s, { use_credit: true, addons: [{ addon_id: addon, quantity: 1 }] })).card, 1020, 'first attempt card');
  // Retry without the extra person: the seat alone is $20 and $19.80 of it is already held.
  const again = await pay(s);
  eq(again.status, 200, 'status');
  eq(again.card, 50, 'retry card');
  eq(again.metadataCredit, 1950, 'retry metadata credit_cents');
  eq(await spent(s, 'held'), 1950, 'held on the seat');
});

await test('cannot read what is held: no checkout rather than a full charge', async () => {
  const s = await scene({ balanceCents: 1500 });
  await pay(s, { use_credit: true });
  failHeldRead = true;
  try {
    const again = await pay(s);
    eq(again.card, null, 'no Stripe checkout');
    eq(again.status, 503, 'status');
  } finally { failHeldRead = false; }
});

// ---- unchanged behaviour ----------------------------------------------------------------------
await test('box not ticked and nothing held: full price, balance untouched', async () => {
  const s = await scene({ balanceCents: 1500 });
  eq((await pay(s)).card, 2000, 'card');
  eq(await balance(s), 1500, 'balance');
});

await test('retry that still sends use_credit does not reserve twice', async () => {
  const s = await scene({ balanceCents: 1500 });
  await pay(s, { use_credit: true });
  eq((await pay(s, { use_credit: true })).card, 500, 'retry card');
  eq(await spent(s, 'held'), 1500, 'held once');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
