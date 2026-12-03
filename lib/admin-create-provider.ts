import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Create a directory vendor by hand, from /admin.
 *
 * Mirrors what `scripts/data/import-vendors.mjs` does for a crawled vendor and what
 * `scripts/accounts/add-vendor-by-hand.sql` did from the SQL editor, but as one call the
 * founder can make from the panel: the provider, its venues, and its classes.
 *
 * Two things are done for you because forgetting either has caused real bugs:
 *
 *  · **Coordinates.** A venue with no lat/lng gets no pin on Explore, which is
 *    what left multi-venue businesses showing a single pin for months. Every
 *    location (and the provider's own address) is geocoded through OneMap —
 *    postal code first since it's authoritative, then the address, then the
 *    venue name. `region` is derived from those by DB trigger, so the area
 *    filter starts working immediately too.
 *  · **is_auto_listed = false.** The weekly refresh only rewrites auto-listed
 *    vendors, so a hand-curated listing is never overwritten by the crawler.
 */

export const VENDOR_CATEGORIES = [
  'baby-toddler-classes',
  'playspaces',
  'camps-holiday',
  'community-events',
  'mum-bub-exercise',
  'other',
] as const;
export type VendorCategory = (typeof VENDOR_CATEGORIES)[number];

export type NewLocation = {
  name: string;
  address?: string | null;
  postal_code?: string | null;
};

export type NewSession = {
  /** Local Singapore wall-clock, "YYYY-MM-DDTHH:mm" as an <input type=datetime-local> gives it. */
  starts_at: string;
  duration_mins?: number | null;
  capacity?: number | null;
  teacher_name?: string | null;
  studio?: string | null;
};

export type NewActivity = {
  title: string;
  category_slug: string;
  description?: string | null;
  age_min_months?: number | null;
  age_max_months?: number | null;
  price?: number | null;
  is_published?: boolean;
  image_urls?: string[];
  external_booking_url?: string | null;
  requires_medical_disclosure?: boolean;
  /** A private session at the customer's own home rather than a fixed venue
   *  — see migration 00175/00176. Matches every Explore area filter (or
   *  narrows to only these when "Custom location" is picked), and shows
   *  custom_location_label (or a generic "Custom") instead of a region. */
  is_custom_location?: boolean;
  custom_location_label?: string | null;
  sessions?: NewSession[];
};

export type NewProvider = {
  business_name: string;
  slug?: string | null;
  description?: string | null;
  vendor_category: VendorCategory;
  contact_email?: string | null;
  contact_phone?: string | null;
  whatsapp?: string | null;
  website?: string | null;
  address?: string | null;
  postal_code?: string | null;
  booking_url?: string | null;
  logo_url?: string | null;
  cover_image_url?: string | null;
  uen?: string | null;
  social?: { instagram?: string | null; facebook?: string | null; tiktok?: string | null };
  locations?: NewLocation[];
  activities?: NewActivity[];
  /** Admin acknowledges BabyBrain will settle this vendor's paid bookings
   *  manually (no Stripe transfer) until payouts are connected — required to
   *  publish a BabyBrain-checkout class here, since a brand-new provider
   *  never has payouts_enabled yet. Not needed for a class that links out via
   *  external_booking_url — no BabyBrain charge is ever taken for those. */
  overridePayoutGate?: boolean;
};

/**
 * A datetime-local value carries no zone, and every session in this catalogue
 * is Singapore time. Appending +08:00 keeps a 10:00 class at 10:00 rather than
 * shifting by whatever zone the server happens to run in.
 */
export function sgToUtcIso(local: string): string {
  const s = local.trim();
  if (!s) throw new Error('A session needs a date and time.');
  const hasZone = /[zZ]|[+-]\d{2}:\d{2}$/.test(s);
  // "2026-09-01T10:00" -> "2026-09-01T10:00:00+08:00"
  const withSeconds = /T\d{2}:\d{2}$/.test(s) ? `${s}:00` : s;
  const d = new Date(hasZone ? s : `${withSeconds}+08:00`);
  if (Number.isNaN(d.getTime())) throw new Error(`"${local}" isn't a valid date and time.`);
  return d.toISOString();
}

export type CreateResult = {
  // `slug` is nullable on the table (a trigger fills it when absent), but we
  // always pass one, so it is never actually null here.
  provider: { id: string; slug: string | null; business_name: string; region: string | null };
  locations: number;
  activities: number;
  geocoded: number;
  warnings: string[];
};

export const slugify = (s: string) =>
  (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 60);

/** BabyBrain lists activities for children up to 11. */
const MAX_AGE_MONTHS = 132;

type Coords = { lat: number; lng: number } | null;

/**
 * OneMap (data.gov.sg), no API key. Returns null rather than throwing — a
 * vendor that can't be placed is still worth creating, and the warning tells
 * the founder to add a postal code.
 */
async function oneMapSearch(term: string): Promise<Coords> {
  if (!term?.trim()) return null;
  const url =
    'https://www.onemap.gov.sg/api/common/elastic/search' +
    `?searchVal=${encodeURIComponent(term.trim())}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
    const hit = res?.results?.[0];
    if (!hit?.LATITUDE || !hit?.LONGITUDE) return null;
    const lat = Number(hit.LATITUDE);
    const lng = Number(hit.LONGITUDE);
    // Reject anything outside Singapore — OneMap will happily match a
    // same-named street elsewhere and drop a pin in the sea.
    if (!(lat > 1.15 && lat < 1.48 && lng > 103.5 && lng < 104.15)) return null;
    return { lat, lng };
  } catch {
    return null;
  }
}

/** Postal code is authoritative; fall back to the address, then the name. */
export async function geocode(parts: (string | null | undefined)[]): Promise<Coords> {
  for (const p of parts) {
    if (!p?.trim()) continue;
    const hit = await oneMapSearch(p);
    if (hit) return hit;
  }
  return null;
}

export async function createProviderWithCatalogue(input: NewProvider): Promise<CreateResult> {
  const db = createAdminClient();
  const warnings: string[] = [];

  const business_name = input.business_name?.trim();
  if (!business_name) throw new Error('Business name is required.');

  const slug = slugify(input.slug?.trim() || business_name);
  if (!slug) throw new Error('Could not build a slug from that business name.');

  // Fail before writing anything rather than surfacing a raw unique-violation.
  const { data: clash } = await db.from('providers').select('id').eq('slug', slug).maybeSingle();
  if (clash) throw new Error(`A vendor with the slug "${slug}" already exists.`);

  const cats = await db.from('activity_categories').select('id, slug');
  if (cats.error) throw new Error(`Could not read categories: ${cats.error.message}`);
  const catId = Object.fromEntries((cats.data ?? []).map((c) => [c.slug, c.id]));

  const activities = (input.activities ?? []).filter((a) => a.title?.trim());
  for (const a of activities) {
    if (!catId[a.category_slug]) throw new Error(`Unknown category "${a.category_slug}".`);
  }

  // Gate: a brand-new provider has no Stripe account yet, so it can never
  // have payouts_enabled at create time. A class that publishes straight into
  // BabyBrain's own checkout (no external_booking_url, and the vendor has no
  // website/booking_url fallback either) needs an explicit override —
  // otherwise a paid booking would have nowhere of the vendor's own to land.
  if (!input.overridePayoutGate) {
    const bookingUrlFallback = input.booking_url?.trim() || input.website?.trim() || null;
    const needsGate = activities.find(
      (a) => (a.is_published ?? true) && !(a.external_booking_url?.trim() || bookingUrlFallback)
    );
    if (needsGate) {
      throw new Error(
        `"${needsGate.title}" would publish straight into BabyBrain checkout, but this vendor has no Stripe ` +
        `payouts set up yet. Add an external booking link, leave it unpublished, or tick "Publish anyway" to ` +
        `have BabyBrain settle it manually until they connect Stripe.`
      );
    }
  }

  const providerCoords = await geocode([input.postal_code, input.address, business_name]);
  if (!providerCoords) {
    warnings.push('Could not place the main address — add a postal code so it appears on the map.');
  }

  const { data: created, error: pErr } = await db
    .from('providers')
    .insert({
      business_name,
      slug,
      // `undefined` rather than null on the optional text columns: the Insert
      // types treat an omitted field as "take the column default", which is
      // what an empty form field means here.
      // `''`, never undefined: providers.description is NOT NULL DEFAULT ''.
      // PostgREST only falls back to a column default when the key is absent
      // from EVERY row of an insert; send undefined and it writes an explicit
      // NULL instead, which the constraint rejects.
      description: input.description?.trim() || '',
      vendor_category: input.vendor_category,
      contact_email: input.contact_email?.trim() || null,
      contact_phone: input.contact_phone?.trim() || null,
      whatsapp: input.whatsapp?.trim() || null,
      website: input.website?.trim() || null,
      address: input.address?.trim() || null,
      postal_code: input.postal_code?.trim() || null,
      latitude: providerCoords?.lat ?? null,
      longitude: providerCoords?.lng ?? null,
      logo_url: input.logo_url?.trim() || null,
      cover_image_url: input.cover_image_url?.trim() || null,
      uen: input.uen?.trim() || null,
      social: {
        instagram: input.social?.instagram?.trim() || null,
        facebook: input.social?.facebook?.trim() || null,
        tiktok: input.social?.tiktok?.trim() || null,
      },
      source_url: input.website?.trim() || null,
      is_claimed: false,
      is_auto_listed: false,
      verification_status: 'unverified',
      status: 'active',
      synced_at: new Date().toISOString(),
      // Persisted, not a one-shot: the vendor's own portal has to let them
      // publish too (migration 00200).
      allow_manual_payouts: Boolean(input.overridePayoutGate),
    })
    .select('id, slug, business_name, region')
    .single();

  if (pErr || !created) throw new Error(`Could not create the vendor: ${pErr?.message ?? 'unknown error'}`);

  /* From here on the provider row exists. Anything that fails below leaves a
     half-built vendor, which is worse than none — so undo and report. The
     FKs cascade, so removing the provider takes its children with it. */
  const undo = async (message: string): Promise<never> => {
    await db.from('providers').delete().eq('id', created.id);
    throw new Error(message);
  };

  let geocoded = providerCoords ? 1 : 0;

  const locations = (input.locations ?? []).filter((l) => l.name?.trim() || l.address?.trim());
  if (locations.length) {
    const rows = [];
    for (const [i, l] of locations.entries()) {
      const coords = await geocode([l.postal_code, l.address, l.name]);
      if (coords) geocoded += 1;
      else warnings.push(`Venue "${l.name || l.address}" could not be placed — no pin until it has a postal code.`);
      rows.push({
        provider_id: created.id,
        name: l.name?.trim() || business_name,
        address: l.address?.trim() || null,
        postal_code: l.postal_code?.trim() || null,
        latitude: coords?.lat ?? null,
        longitude: coords?.lng ?? null,
        is_primary: i === 0,
      });
    }
    const { error } = await db.from('provider_locations').insert(rows);
    if (error) await undo(`Vendor rolled back — its venues failed: ${error.message}`);
  } else if (input.address?.trim()) {
    // A vendor with an address but no explicit venue still needs one row, or it
    // contributes nothing to the map.
    const { error } = await db.from('provider_locations').insert({
      provider_id: created.id,
      name: business_name,
      address: input.address.trim(),
      postal_code: input.postal_code?.trim() || null,
      latitude: providerCoords?.lat ?? null,
      longitude: providerCoords?.lng ?? null,
      is_primary: true,
    });
    if (error) await undo(`Vendor rolled back — its venue failed: ${error.message}`);
  }

  if (activities.length) {
    const bookingUrl = input.booking_url?.trim() || input.website?.trim() || null;
    const rows = activities.map((a, i) => {
      const min = Math.max(0, Number.isFinite(a.age_min_months as number) ? (a.age_min_months as number) : 0);
      const max = Math.min(
        MAX_AGE_MONTHS,
        Number.isFinite(a.age_max_months as number) ? (a.age_max_months as number) : MAX_AGE_MONTHS
      );
      return {
        slug: `${slug}-${slugify(a.title) || 'class'}-${i}`.slice(0, 70),
        title: a.title.trim().slice(0, 120),
        // Same NOT NULL DEFAULT '' story as the provider above, and this one
        // is a BULK insert, where PostgREST normalises the key set across all
        // rows — so one class without a description made the whole create fail
        // with a raw Postgres error and roll the vendor back. Description is
        // optional in the form, so blank has to be a legal value.
        description: a.description?.trim() || input.description?.trim() || '',
        category_id: catId[a.category_slug],
        provider_id: created.id,
        provider_name: business_name,
        vendor_category: input.vendor_category,
        // The check constraint requires min <= max; a form that says 24–12
        // should be a clear message, not a database error.
        age_min_months: Math.min(min, max),
        age_max_months: Math.max(min, max),
        price: a.price ?? null,
        address: input.address?.trim() || null,
        postal_code: input.postal_code?.trim() || null,
        image_urls: (a.image_urls ?? []).map((u) => u.trim()).filter(Boolean),
        image_source: (a.image_urls ?? []).some((u) => u.trim()) ? ('custom' as const) : ('profile' as const),
        is_published: a.is_published ?? true,
        requires_medical_disclosure: a.requires_medical_disclosure ?? false,
        is_custom_location: a.is_custom_location ?? false,
        custom_location_label: a.is_custom_location ? (a.custom_location_label?.trim() || null) : null,
        // A per-class link wins over the vendor-wide one; with neither, the
        // class books through BabyBrain rather than linking out.
        external_booking_url: a.external_booking_url?.trim() || bookingUrl,
      };
    });
    const { data: created2, error } = await db.from('activities').insert(rows).select('id, slug');
    if (error) await undo(`Vendor rolled back — its classes failed: ${error.message}`);

    /* Sessions. Without at least one a class shows "Schedule TBC" and can't be
       booked — which is the state most of the catalogue is in, so the form
       offers them at creation time. */
    const byActivitySlug = Object.fromEntries((created2 ?? []).map((r) => [r.slug, r.id]));
    const sessionRows: Record<string, unknown>[] = [];
    for (const [i, a] of activities.entries()) {
      const actId = byActivitySlug[rows[i].slug];
      if (!actId) continue;
      for (const s of a.sessions ?? []) {
        if (!s.starts_at?.trim()) continue;
        let startsIso: string;
        try { startsIso = sgToUtcIso(s.starts_at); }
        catch (e) { await undo(`Vendor rolled back — ${(e as Error).message}`); return undefined as never; }
        const mins = Number.isFinite(s.duration_mins as number) && (s.duration_mins as number) > 0
          ? (s.duration_mins as number) : 60;
        sessionRows.push({
          activity_id: actId,
          starts_at: startsIso,
          ends_at: new Date(new Date(startsIso).getTime() + mins * 60_000).toISOString(),
          capacity: s.capacity ?? null,
          teacher_name: s.teacher_name?.trim() || null,
          studio: s.studio?.trim() || null,
        });
      }
    }
    if (sessionRows.length) {
      const { error: sErr } = await db.from('activity_sessions').insert(sessionRows as never);
      if (sErr) await undo(`Vendor rolled back — its sessions failed: ${sErr.message}`);
    }
  }

  // Re-read so the caller sees the region the trigger derived.
  const { data: fresh } = await db
    .from('providers')
    .select('id, slug, business_name, region')
    .eq('id', created.id)
    .single();

  return {
    provider: fresh ?? { ...created, region: null },
    locations: locations.length || (input.address?.trim() ? 1 : 0),
    activities: activities.length,
    geocoded,
    warnings,
  };
}
