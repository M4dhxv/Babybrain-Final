#!/usr/bin/env node
/**
 * Backfill coordinates for provider *locations* using OneMap (data.gov.sg).
 *
 *   node scripts/data/geocode-locations-onemap.mjs           # dry run
 *   node scripts/data/geocode-locations-onemap.mjs --live    # write
 *
 * geocode-onemap.mjs only fills in `providers.latitude/longitude`, i.e. one pin
 * per business. Multi-venue operators keep their venues in
 * `provider_locations`, and the Explore map draws a pin per venue — so an
 * ungeocoded row there is a venue missing from the map even when the business
 * itself is pinned. That is the "Kindermusik has permanent locations west, east
 * and north so this should show up" report.
 *
 * Postal code is tried first (exact in Singapore), then the free-text address.
 *
 * OneMap's Search API needs a token since Dec 2026 (it answers 401 without
 * one, which is what left every venue saved from 2 Dec on without a pin). Set
 * ONEMAP_EMAIL + ONEMAP_PASSWORD (or a pasted ONEMAP_TOKEN) in .env.local.
 *
 *   --since=2026-12-01   only venues created on or after that date
 *
 * With --live it also copies the new coordinates onto the activities held at
 * each venue (activities.latitude/longitude are denormalised from the venue)
 * and gives a provider with no pin of its own its primary venue's.
 */
import postgres from 'postgres';
import { parseDbUrl } from '../lib/db-url.mjs';

process.loadEnvFile('.env.local');
const LIVE = process.argv.includes('--live');
const SINCE = process.argv.find((a) => a.startsWith('--since='))?.slice(8) ?? null;
const sql = postgres({ ...parseDbUrl(process.env.SUPABASE_DB_URL), ...{ prepare: false } });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getToken() {
  if (process.env.ONEMAP_EMAIL && process.env.ONEMAP_PASSWORD) {
    const r = await fetch('https://www.onemap.gov.sg/api/auth/post/getToken', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: process.env.ONEMAP_EMAIL.trim(), password: process.env.ONEMAP_PASSWORD }),
    });
    if (!r.ok) throw new Error(`OneMap getToken HTTP ${r.status}`);
    const j = await r.json();
    if (!j.access_token) throw new Error('OneMap getToken returned no access_token');
    return j.access_token;
  }
  if (process.env.ONEMAP_TOKEN) return process.env.ONEMAP_TOKEN.trim();
  throw new Error('Set ONEMAP_EMAIL + ONEMAP_PASSWORD (or ONEMAP_TOKEN) in .env.local: OneMap search needs a token.');
}
const TOKEN = await getToken();

async function onemap(query) {
  const url =
    'https://www.onemap.gov.sg/api/common/elastic/search' +
    `?searchVal=${encodeURIComponent(query)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
  // OneMap throttles aggressively; on the first pass a third of the failures
  // were 429s rather than genuine misses, so back off and retry.
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await fetch(url, { headers: { Authorization: TOKEN } });
    if (r.status === 429) {
      await sleep(1500 * attempt);
      continue;
    }
    if (!r.ok) throw new Error(`OneMap ${r.status}`);
    const j = await r.json();
    const hit = (j.results || [])[0];
    if (!hit?.LATITUDE || !hit?.LONGITUDE) return null;
    return { lat: Number(hit.LATITUDE), lng: Number(hit.LONGITUDE), matched: hit.ADDRESS || query };
  }
  throw new Error('OneMap 429 after retries');
}

/** "Various venues", "Location in Singapore" and friends can't be geocoded. */
const UNGEOCODABLE = /various|multiple|several|across singapore|location in singapore|islandwide|your home|customers/i;

const rows = await sql`
  select l.id, l.name, l.address, l.postal_code, p.business_name
    from provider_locations l
    join providers p on p.id = l.provider_id
   where (l.latitude is null or l.longitude is null)
     and (${SINCE}::date is null or l.created_at >= ${SINCE}::date)
   order by p.business_name, l.name`;

console.log(`${rows.length} location(s) without coordinates\n`);

let fixed = 0, skipped = 0, failed = 0;
const updates = [];

for (const row of rows) {
  const label = `${row.business_name} — ${row.name || '(unnamed)'}`;
  const candidates = [
    row.postal_code && /^\d{6}$/.test(row.postal_code) ? row.postal_code : null,
    row.address && !UNGEOCODABLE.test(row.address) ? row.address : null,
    // A venue name like "Trehaus @ Funan Mall" is often findable on its own.
    row.name && !UNGEOCODABLE.test(row.name) ? `${row.name} Singapore` : null,
  ].filter(Boolean);

  if (!candidates.length) {
    console.log(`  – ${label}: nothing geocodable`);
    skipped++;
    continue;
  }

  let hit = null;
  for (const c of candidates) {
    try {
      hit = await onemap(c);
    } catch (e) {
      console.log(`  ! ${label}: ${e.message}`);
    }
    if (hit) break;
    await sleep(200);
  }

  if (!hit) {
    console.log(`  ✗ ${label}: no match`);
    failed++;
  } else {
    console.log(`  ✓ ${label} -> ${hit.lat.toFixed(5)}, ${hit.lng.toFixed(5)}  (${hit.matched.slice(0, 44)})`);
    updates.push({ id: row.id, ...hit });
    fixed++;
  }
  await sleep(220); // stay well under OneMap's rate limit
}

if (LIVE && updates.length) {
  for (const u of updates) {
    await sql`update provider_locations
                 set latitude = ${u.lat}, longitude = ${u.lng},
                     region = coalesce(region, public.sg_region(null, ${u.lat}, ${u.lng}))
               where id = ${u.id}`;
  }
  // The activities held at these venues carry a copy of the venue's coordinates
  // (distance sort and radius filter read it). The provider_locations_sync_
  // activities_trg trigger normally copies them on the update above, so this
  // usually finds nothing to do; it stays as a safety net.
  const ids = updates.map((u) => u.id);
  const acts = await sql`
    update activities a
       set latitude = l.latitude, longitude = l.longitude
      from provider_locations l
     where a.location_id = l.id
       and l.id = any(${ids})
       and (a.latitude is null or a.longitude is null)
    returning a.id`;
  // A provider with no pin of its own can borrow a venue's: its primary one
  // when that is placed, else its first placed one (deterministically).
  await sql`
    update providers p
       set (latitude, longitude, region) = (
             select l.latitude, l.longitude, coalesce(p.region, l.region)
               from provider_locations l
              where l.provider_id = p.id and l.latitude is not null and l.longitude is not null
              order by l.is_primary desc, l.created_at
              limit 1)
     where p.latitude is null
       and exists (select 1 from provider_locations l
                    where l.provider_id = p.id and l.latitude is not null and l.longitude is not null)`;
  console.log(`\nWrote ${updates.length} location(s) and ${acts.length} activity pin(s), and backfilled provider pins from them.`);
} else {
  console.log(`\nDRY RUN — nothing written. Re-run with --live.`);
}

console.log(`geocoded ${fixed} · skipped ${skipped} · failed ${failed}`);
await sql.end();
