/**
 * Server-only Wix Bookings API client. Never import client-side — every call
 * carries a bearer token. Ported from scripts/wix/wix_bookings_test.py's
 * Bookings v2 flow (services → resources → availability → create booking).
 *
 * Wix Bookings treats APPOINTMENT services and CLASS/COURSE services as two
 * separate systems with different endpoints and booking payloads:
 *   - APPOINTMENT: 1:1 slots via /_api/service-availability/v2/time-slots,
 *     booked against a specific staff resource.
 *   - CLASS/COURSE: group sessions with real capacity, via
 *     /bookings/v2/calendar/sessions/query, booked against a schedule +
 *     event id (no resource). The time-slots endpoint rejects these
 *     outright ("Only appointment services are supported").
 * `activities.wix_service_type` tells the API routes which path to use.
 *
 * Each business connects its own Wix account (Settings -> Integrate your
 * Business), stored in provider_wix_credentials — so every function here
 * takes a {@link WixCredentials} explicitly rather than reading a single
 * global env var. Use {@link getProviderWixCredentials} to resolve a
 * provider's stored credentials.
 */

const WIX_API_BASE = 'https://www.wixapis.com';

/** The app's ceiling for how far ahead Wix availability is ever looked up.
 *  Book-time re-validation must search at least as far as the widest window
 *  any picker can display, or a slot a parent can see becomes one they can't
 *  book: /api/wix/slots deliberately forces a 60-day window for COURSE
 *  services (a holiday camp's single occurrence routinely sits 40-50 days
 *  out), so re-validating over the old 7-day default found nothing and
 *  rejected every such booking with "no longer available". */
export const WIX_AVAILABILITY_WINDOW_DAYS = 60;

export interface WixCredentials {
  accessToken: string;
  siteId: string;
}

/** Thrown by {@link wixFetch} on a non-2xx response, carrying the raw HTTP
 *  status and body so callers (e.g. the connect-credentials route) can tell
 *  "wrong site ID" apart from "bad/revoked key" instead of one generic
 *  failure message. */
export class WixApiError extends Error {
  constructor(public status: number, public path: string, public body: string) {
    super(`Wix API ${path} failed (${status}): ${body}`);
    this.name = 'WixApiError';
  }
}

function wixHeaders(creds: WixCredentials): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${creds.accessToken}`,
    'wix-site-id': creds.siteId,
  };
}

async function wixFetchOnce<T>(creds: WixCredentials, path: string, body: unknown, method: 'POST' | 'GET' = 'POST'): Promise<T> {
  // Bound every call so one hung Wix endpoint can't burn the whole function
  // budget and leave the client with a bare "Failed to fetch" when the
  // platform kills the process. Surfaces as a WixApiError the callers already
  // handle (status 504 — not a 428/403/404, so it's reported, not swallowed).
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  let res: Response;
  try {
    res = await fetch(`${WIX_API_BASE}${path}`, {
      method,
      headers: wixHeaders(creds),
      body: method === 'GET' ? undefined : JSON.stringify(body),
      signal: abort.signal,
    });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    throw new WixApiError(
      timedOut ? 504 : 0,
      path,
      timedOut ? 'Wix did not respond within 20s' : e instanceof Error ? e.message : 'network error',
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new WixApiError(res.status, path, text);
  }
  return res.json() as Promise<T>;
}

// A 429 is the one failure mode worth a retry here: it means Wix itself is
// momentarily rate-limiting this site's key, not that the request is bad or
// Wix is down. Exactly one retry after a short fixed delay — not a general
// 5xx/timeout retry, since those already cost the full 20s abort window per
// attempt above, and a caller like /api/wix/slots already chains 2-3 of
// these calls inside one 60s route budget; a broader retry policy there
// risks the route missing its deadline instead of failing fast.
async function wixFetch<T>(creds: WixCredentials, path: string, body: unknown, method: 'POST' | 'GET' = 'POST'): Promise<T> {
  try {
    return await wixFetchOnce<T>(creds, path, body, method);
  } catch (e) {
    if (e instanceof WixApiError && e.status === 429) {
      await new Promise((r) => setTimeout(r, 400));
      return wixFetchOnce<T>(creds, path, body, method);
    }
    throw e;
  }
}

/** Turn a WixApiError into a message a vendor can actually act on, instead
 *  of one generic "check the key and site ID" for every failure mode.
 *  Crucially, a transient Wix/network failure (rate limit, 5xx, our own
 *  timeout, a dropped connection) is NOT the vendor's credentials being
 *  wrong — telling them to re-check a key that's fine just sends them in
 *  circles, so those get a "try again" message instead. */
export function describeWixApiError(e: unknown): string {
  if (!(e instanceof WixApiError)) {
    return 'Could not reach Wix to verify these credentials — please try again in a moment.';
  }
  // 0 = network error / malformed request, 429 = rate limited, 5xx +
  // our synthetic 504 = Wix is down or slow. None of these mean the key or
  // site ID is wrong.
  if (e.status === 0 || e.status === 429 || e.status >= 500) {
    return 'Couldn’t reach Wix just now — this is on Wix’s side, not your credentials. Wait a minute and try connecting again.';
  }
  if (e.status === 404 && /meta-site .* not found/i.test(e.body)) {
    return "This Site ID doesn't match the account this API key belongs to — " +
      'make sure both are copied from the same Wix site (if you manage more than one).';
  }
  // 404 (not the meta-site variant above) / 428 from the Bookings endpoint
  // means Wix Bookings isn't reachable on this site — usually the app isn't
  // installed — not that the key or Site ID is wrong.
  if (e.status === 404 || e.status === 428) {
    return 'Wix couldn’t complete this request — make sure the Wix Bookings app is installed on this site, then try connecting again.';
  }
  if (e.status === 401 || e.status === 403) {
    // 403 is what Wix returns for a well-formed Site ID this key has no
    // rights on — confirmed live by pairing a valid key with another
    // account's real site — as well as for a revoked/under-scoped key. Once
    // normalizeWixSiteId has run and the route has rejected anything that
    // isn't a UUID, the mismatch is much the likelier of the two, so the
    // message leads with it instead of blaming a key that is fine.
    return 'Wix rejected this connection. The most common cause is an API key and Site ID that belong to two different Wix sites — check both were copied from the same site. Otherwise the key may have been revoked, or wasn’t generated with “All site permissions”.';
  }
  return `Wix rejected these credentials (${e.status}) — check the key and site ID.`;
}

/** Characters that survive a copy/paste without being visible on screen:
 *  zero-width space/non-joiner/joiner, the word joiner, a BOM, a soft
 *  hyphen. Wix's dashboard and most docs pages emit at least one of them,
 *  and a single one makes an otherwise-perfect Site ID fail a shape check
 *  (or an API key build an invalid HTTP header) for a reason the vendor
 *  cannot possibly see. Confirmed live: a Site ID with one U+200B in it
 *  looks identical and is rejected. */
const INVISIBLE_CHARS = /[\u200b-\u200d\u2060\ufeff\u00ad]/g;
/** Hyphen lookalikes a word processor or chat client substitutes for "-". */
const DASH_LOOKALIKES = /[\u2010-\u2015\u2212]/g;

/** A Wix Site ID is a UUID. Vendors routinely paste the whole dashboard URL
 *  ("wix.com/dashboard/<id>/home"), leave a trailing slash, or add a stray
 *  space — all of which Wix answers with a 403 that reads as "your key is
 *  bad". Pull the UUID out so those inputs just work. */
export function normalizeWixSiteId(raw: string): string {
  const cleaned = raw.replace(INVISIBLE_CHARS, '').replace(DASH_LOOKALIKES, '-');
  const m = cleaned.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return (m ? m[0] : cleaned.trim()).toLowerCase();
}

/** Whether a (already normalized) Site ID is the UUID Wix actually issues.
 *  Anything else — a site *name*, a slug, half a URL — is worth rejecting
 *  before we spend a Wix round trip on it, because Wix answers those with
 *  the same 403 it uses for a bad key and the vendor ends up re-generating
 *  a key that was never the problem. */
export function isWixSiteId(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** A Wix API key is one unbroken token. A wrapped copy/paste can slip in
 *  newlines or spaces — which make an invalid HTTP header, surfaced as a
 *  cryptic network error — and vendors sometimes paste a leading "Bearer ".
 *  Strip all of that; the key never legitimately contains whitespace. */
export function normalizeWixApiKey(raw: string): string {
  return raw.replace(INVISIBLE_CHARS, '').replace(/^\s*bearer\s+/i, '').replace(/\s+/g, '');
}

/** Safe-to-display form of an API key: mostly masked, last 10 characters
 *  visible — computed once at save time so the default status view never
 *  needs the real key. */
export function maskWixApiKey(key: string): string {
  const tail = key.slice(-10);
  const hidden = Math.max(key.length - tail.length, 4);
  return '•'.repeat(hidden) + tail;
}

/** A provider's stored Wix credentials, or null if they haven't connected
 *  one yet. Always go through the service-role admin client — this table
 *  has no RLS policies at all, so an RLS-scoped client always gets nothing. */
export async function getProviderWixCredentials(
  admin: { from: (table: string) => any },
  providerId: string
): Promise<WixCredentials | null> {
  const { data } = await admin
    .from('provider_wix_credentials')
    .select('wix_api_key, wix_site_id')
    .eq('provider_id', providerId)
    .maybeSingle();
  if (!data) return null;
  return { accessToken: data.wix_api_key, siteId: data.wix_site_id };
}

export interface WixService {
  id: string;
  name: string;
  type: string;
  description?: string;
  // Where the service is offered. Unlike WixLocation (from the separate
  // Locations query, which has a name), this nested shape only carries an
  // id/type/address — services-to-activities sync cross-references it
  // against fetchWixLocations() by id to get the name.
  locations?: { id: string; type: string; calculatedAddress?: { formattedAddress?: string; postalCode?: string } }[];
  payment?: {
    rateType?: string; // FIXED | CUSTOM | VARIED | NO_FEE | SUBSCRIPTION
    fixed?: { price?: { value?: string; currency?: string } };
    // A per-variant rate (e.g. a camp priced 99-459 by week/add-ons, or a
    // class priced differently by weekday). `defaultPrice` is a base value
    // that a variant can override and that no booking necessarily pays;
    // `minPrice`/`maxPrice` bound what the variants actually cost. Wix's own
    // booking widget shows "From <minPrice>", so that's the honest
    // single-number stand-in — see wixServicePrice.
    varied?: {
      defaultPrice?: { value?: string; currency?: string };
      minPrice?: { value?: string; currency?: string };
      maxPrice?: { value?: string; currency?: string };
    };
  };
  defaultCapacity?: number;
  // Present on CLASS/COURSE services — the run's overall bounds straight
  // from Wix. Used for a COURSE's "Runs …" span, since the calendar query
  // only returns future occurrences (see fetchWixCourseSpan).
  schedule?: { id?: string; firstSessionStart?: string; lastSessionEnd?: string };
  // Wix's Media object — same mainMedia/coverMedia/items shape used across
  // its APIs (Stores, Bookings, ...). A service normally has at most a
  // handful of photos; only the cover shot is worth pulling in here.
  media?: {
    mainMedia?: { image?: { url?: string } };
    coverMedia?: { image?: { url?: string } };
    items?: { image?: { url?: string } }[];
  };
  // The staff/resource ids actually assigned to *this* service. An
  // APPOINTMENT booking must name a resource that's on the service — booking
  // one that merely exists on the account (Wix has other bookable staff)
  // fails with SLOT_NOT_AVAILABLE, so sync must not just grab the first
  // bookable resource it finds. See the resource pick in syncWixServicesToActivities.
  staffMemberIds?: string[];
}

/** The service's price in the service's own currency, or:
 *  - `0` for a NO_FEE service (parent-facing pages render 0 as "Free")
 *  - the "from" price for a VARIED service: `minPrice` when Wix gives one
 *    (what its own booking widget shows, and what the cheapest bookable
 *    variant actually costs), falling back to `defaultPrice`. `defaultPrice`
 *    alone is wrong here — it's a base value a variant can override, so a
 *    class priced ₹35 every weekday but left with a ₹30 default showed ₹30
 *    to parents while every real booking was ₹35.
 *  - `null` when Wix has no number to give at all — CUSTOM (a free-text
 *    rate like "Contact us"), SUBSCRIPTION, or a missing/malformed
 *    `payment` block. Callers should leave whatever price is already on
 *    the activity alone in this case rather than clobbering a
 *    vendor-entered value with nothing. */
export function wixServicePrice(service: WixService): number | null {
  const rateType = service.payment?.rateType;
  if (rateType === 'NO_FEE') return 0;
  if (rateType === 'FIXED') {
    const value = Number(service.payment?.fixed?.price?.value);
    return Number.isFinite(value) ? value : null;
  }
  if (rateType === 'VARIED') {
    const varied = service.payment?.varied;
    const min = Number(varied?.minPrice?.value);
    if (Number.isFinite(min)) return min;
    const fallback = Number(varied?.defaultPrice?.value);
    return Number.isFinite(fallback) ? fallback : null;
  }
  return null;
}

/** The service's default booking capacity, or `null` when Wix doesn't
 *  return one (an appointment service, or a class/course that's never had
 *  it set) — callers should leave whatever capacity is already on the
 *  activity alone in this case, same reasoning as {@link wixServicePrice}. */
export function wixServiceCapacity(service: WixService): number | null {
  const value = service.defaultCapacity;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Bookings' `image.url` isn't actually a URL — it's either the bare Wix
 *  Media filename (`d93c31_...~mv2.jpg`, as returned here) or, elsewhere in
 *  Wix's APIs, a `wix:image://v1/<that same filename>/...` URI. Either way
 *  the real, publicly-loadable photo lives at
 *  `static.wixstatic.com/media/<filename>` — already-absolute http(s) URLs
 *  are passed through untouched in case some account ever returns one. */
function resolveWixMediaUrl(raw: string): string {
  if (/^https?:\/\//i.test(raw)) return raw;
  const filename = raw.replace(/^wix:image:\/\/v1\//i, '').split('/')[0].split('#')[0];
  return `https://static.wixstatic.com/media/${filename}`;
}

/** The service's cover photo, or `null` when Wix has none — mainMedia first
 *  (the photo a vendor picked as the cover), falling back to coverMedia then
 *  the first gallery item, since not every account's response populates all
 *  three the same way. */
export function wixServiceImageUrl(service: WixService): string | null {
  const url =
    service.media?.mainMedia?.image?.url ??
    service.media?.coverMedia?.image?.url ??
    service.media?.items?.find((i) => i.image?.url)?.image?.url;
  const trimmed = url?.trim();
  return trimmed ? resolveWixMediaUrl(trimmed) : null;
}

export interface WixResource {
  id: string;
  name: string;
  bookable: boolean;
}

export interface WixTimeSlot {
  scheduleId?: string;
  serviceId: string;
  localStartDate: string;
  localEndDate: string;
  bookable: boolean;
  // `id` is the business location's own id and is NOT optional in practice
  // for booking: a site with more than one business location rejects every
  // create-booking call that sends a bare `locationType` with
  // SLOT_NOT_AVAILABLE, because Wix can't tell which location's slot is
  // meant. See createWixBooking.
  location?: { id?: string; name?: string; formattedAddress?: string; locationType?: string };
  // Which staff/resources are free for this exact slot. Only populated when
  // the request passes `resourceIds` (see fetchWixAvailability) — Wix leaves
  // it empty otherwise, even when a resource is in fact available. This is
  // the authoritative "who can I book this against", far better than a
  // service-level guess, because it accounts for that resource's own
  // calendar at this specific time.
  availableResources?: { resourceTypeId?: string; resources?: { id: string; name?: string }[] }[];
  // The IANA zone localStartDate/localEndDate are wall-clock time IN — see
  // the comment on fetchWixAvailability. Kept alongside the raw values
  // (rather than converting them in place) because those raw strings are
  // also the exact payload Wix's own create-booking call expects back
  // verbatim; only a caller that needs a true UTC instant (to store or
  // display) should touch this.
  timeZone?: string;
}

/** Turns a naive "wall-clock in some IANA zone" string (no offset — e.g. Wix's
 *  `localStartDate`) into the true UTC instant it represents, via the
 *  standard round-trip-through-Intl trick (no date library needed): read the
 *  string's digits as if they were already UTC, ask Intl what that instant
 *  reads as printed in `timeZone`, and the gap between the two is the zone's
 *  offset at that moment (DST-safe) — subtract it to land on the real UTC
 *  instant. `timeZone` is normally the response's own `timeZone` field, so
 *  this works for whatever zone a given Wix site is actually configured
 *  with, not just Singapore. */
export function wixLocalToUtcIso(naiveLocal: string, timeZone: string): string {
  if (timeZone === 'UTC') return `${naiveLocal}Z`;
  const assumedUtc = new Date(`${naiveLocal}Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(assumedUtc).map((p) => [p.type, p.value])
  );
  // Midnight prints as "24" in this locale/format — Date.UTC expects 0.
  const hour = parts.hour === '24' ? 0 : Number(parts.hour);
  const readAsUtc = Date.UTC(+parts.year, Number(parts.month) - 1, +parts.day, hour, +parts.minute, +parts.second);
  const offsetMs = readAsUtc - assumedUtc.getTime();
  return new Date(assumedUtc.getTime() - offsetMs).toISOString();
}

/** Every active service on the vendor's Wix Bookings account.
 *
 * This single page used to be capped at 50 with no loop. Its result feeds
 * `syncWixServicesToActivities`'s orphan detection, which force-unpublishes
 * any already-linked activity whose wix_service_id isn't in the fetched set
 * — so a vendor with 51+ services had every service past the first page
 * silently unpublished on every sync, despite being fully live on Wix. Same
 * offset-paging shape as fetchWixEvents. */
export async function fetchWixServices(creds: WixCredentials): Promise<WixService[]> {
  const PAGE_SIZE = 50;
  // 10 pages of headroom, matching fetchWixEvents' own safety cap.
  const MAX_SERVICES = PAGE_SIZE * 10;

  const services: WixService[] = [];
  for (let offset = 0; offset < MAX_SERVICES; offset += PAGE_SIZE) {
    const data = await wixFetch<{ services?: WixService[] }>(creds, '/bookings/v2/services/query', {
      query: { paging: { limit: PAGE_SIZE, offset } },
    });
    const page = data.services ?? [];
    services.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return services;
}

/** A COURSE service's whole-run bounds (first session start, last session
 *  end) from Wix's own schedule. `fetchWixClassSessions` only returns
 *  *future* occurrences, so a course viewed or booked mid-run would
 *  otherwise report a span that starts at "next remaining session" instead
 *  of when the course actually began. Best-effort: returns nulls if Wix has
 *  no schedule dates or the lookup fails, and every caller falls back to the
 *  visible occurrences. */
export async function fetchWixCourseSpan(
  creds: WixCredentials,
  serviceId: string
): Promise<{ start: string | null; end: string | null }> {
  const data = await wixFetch<{ services?: WixService[] }>(creds, '/bookings/v2/services/query', {
    query: { filter: { id: serviceId }, paging: { limit: 1 } },
  });
  const svc = (data.services ?? []).find((s) => s.id === serviceId) ?? (data.services ?? [])[0];
  return {
    start: svc?.schedule?.firstSessionStart ?? null,
    end: svc?.schedule?.lastSessionEnd ?? null,
  };
}

/** Every staff/resource on the vendor's Wix Bookings account. Same
 * unpaginated-single-call gap as fetchWixServices had — lower impact here
 * since a missing resource only falls back to bookableResources[0] rather
 * than unpublishing anything, but a vendor with many staff could still have
 * services resolve to the wrong bookable resource. */
export async function fetchWixResources(creds: WixCredentials): Promise<WixResource[]> {
  const PAGE_SIZE = 50;
  const MAX_RESOURCES = PAGE_SIZE * 10;

  const resources: WixResource[] = [];
  for (let offset = 0; offset < MAX_RESOURCES; offset += PAGE_SIZE) {
    const data = await wixFetch<{ resources?: WixResource[] }>(creds, '/bookings/v2/resources/query', {
      query: { paging: { limit: PAGE_SIZE, offset } },
    });
    const page = data.resources ?? [];
    resources.push(...page);
    if (page.length < PAGE_SIZE) break;
  }
  return resources;
}

/** Every time slot for an APPOINTMENT service over the next `days` days,
 *  bookable or not. Callers that only want to offer a slot for booking
 *  (the parent picker, the re-validation in app/api/wix/bookings) must
 *  filter on `.bookable` themselves — kept unfiltered here so the vendor
 *  calendar can also show already-booked/blocked slots.
 *
 *  `localStartDate`/`localEndDate` are naive wall-clock strings with no UTC
 *  offset — confirmed empirically that they're in the *site's own configured
 *  business timezone* (the response's own `timeZone` field, e.g.
 *  "Asia/Kolkata" for a vendor who set their Wix site up from India),
 *  regardless of the `timezone` request param below: passing `'UTC'` there
 *  does not make Wix return UTC-normalized values — a real Wix site
 *  returned "11:00:00" for an 11:00 AM Kolkata slot either way. Sent anyway
 *  in case some accounts do honor it; every caller must treat the response's
 *  `timeZone` field, not this param, as ground truth (see
 *  {@link wixLocalToUtcIso}). Only correct for storage/display when
 *  converted through that — the raw strings are still exactly what Wix's
 *  own create-booking call expects back, so they're deliberately left
 *  untouched here rather than pre-converted. */
export async function fetchWixAvailability(
  creds: WixCredentials,
  serviceId: string,
  days = 7,
  resourceIds?: (string | null | undefined)[]
): Promise<WixTimeSlot[]> {
  const now = new Date();
  const to = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const localDate = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, '');
  const ids = (resourceIds ?? []).filter((id): id is string => !!id);

  const data = await wixFetch<{ timeSlots?: WixTimeSlot[]; timeZone?: string }>(creds, '/_api/service-availability/v2/time-slots', {
    serviceId,
    fromLocalDate: localDate(now),
    toLocalDate: localDate(to),
    timezone: 'UTC',
    // Without this, every slot comes back with `availableResources: []` —
    // not because no resource is free, but because Wix only resolves them
    // when asked. Passing the resource we intend to book against turns each
    // slot's `availableResources` into a real per-slot answer for that
    // staff member, which is what makes {@link wixSlotResourceId} reliable.
    ...(ids.length > 0 ? { resourceIds: ids } : {}),
  });
  const timeZone = data.timeZone ?? 'UTC';
  return (data.timeSlots ?? []).map((s) => ({ ...s, timeZone }));
}

/** The staff/resource Wix itself says is free for this exact slot, preferred
 *  over any service-level default — see WixTimeSlot.availableResources.
 *  Null when the caller didn't request resources (or none is free), in which
 *  case the caller should fall back to the activity's stored resource id. */
export function wixSlotResourceId(slot: WixTimeSlot): string | null {
  for (const group of slot.availableResources ?? []) {
    const first = group.resources?.[0]?.id;
    if (first) return first;
  }
  return null;
}

/** A staff member (a Wix Bookings "resource") taking a session. `id` is the
 *  same resource id {@link fetchWixResources} returns and that an
 *  APPOINTMENT booking is made against. */
export interface WixStaffMember {
  id: string;
  name: string;
}

/** The staff Wix says are free for this APPOINTMENT slot — the same
 *  `availableResources` the booking itself is made against, so the name a
 *  parent is shown and the person the appointment lands on can't disagree.
 *  Empty unless the availability request passed `resourceIds` (see
 *  {@link fetchWixAvailability}). */
export function wixSlotStaff(slot: WixTimeSlot): WixStaffMember[] {
  const out: WixStaffMember[] = [];
  for (const group of slot.availableResources ?? []) {
    for (const r of group.resources ?? []) {
      if (r.id && r.name && !out.some((s) => s.id === r.id)) out.push({ id: r.id, name: r.name });
    }
  }
  return out;
}

/** One display string for whoever is taking a session — "Madhav", or
 *  "Madhav & Anita" when a class is co-taught. Null when Wix names nobody,
 *  which every caller must treat as "leave whatever is stored alone" rather
 *  than as an instruction to blank it (same convention as
 *  {@link wixServicePrice}).
 *
 *  `knownStaffIds`, when given, restricts the result to ids Wix actually
 *  lists as bookable resources on the account. A session's
 *  `affectedSchedules` is "every calendar this booking blocks", which is the
 *  assigned staff in practice but is not *defined* as staff-only — filtering
 *  against the real resource list is what stops a non-staff calendar ever
 *  being shown to a parent as their child's teacher. */
export function formatWixStaffNames(
  staff: WixStaffMember[],
  knownStaffIds?: Set<string>
): string | null {
  const names = staff
    .filter((s) => !knownStaffIds || knownStaffIds.has(s.id))
    .map((s) => s.name.trim())
    .filter(Boolean);
  const unique = [...new Set(names)];
  if (unique.length === 0) return null;
  // Two is already unusual; beyond that a roster reads better than a list.
  if (unique.length > 2) return `${unique[0]} +${unique.length - 1} more`;
  return unique.join(' & ');
}

/**
 * Collapses Wix's rolling appointment grid into complete, non-overlapping
 * slots.
 *
 * Wix generates APPOINTMENT time slots on the site's *split interval*, not on
 * the service's duration — a 45-minute service on a 30-minute split returns
 * 10:00-10:45, 10:30-11:15, 11:00-11:45, ... Each is individually bookable,
 * but they're alternative start times for the same staff member, not separate
 * appointments: on a real day with 11 openings the API returns 84 slots for
 * the week, ~90% of which overlap a neighbour.
 *
 * Showing that raw list is what breaks booking. A parent picks 10:30, someone
 * else takes 10:00, and Wix doesn't merely mark 10:30 unbookable — it drops
 * every conflicting slot from the response and re-anchors the rest of the day
 * off the end of the new booking (10:45, 11:15, ...). The picked slot's key
 * no longer exists in availability at all, so re-validation at booking time
 * fails with "that slot is no longer available" for a slot the parent was
 * looking at seconds earlier. The vendor's Schedule calendar has the mirror
 * problem: 84 overlapping activity_sessions rows for a day that holds 11
 * appointments.
 *
 * The fix is to offer one canonical grid instead of every possible start
 * time: walk the day in chronological order and keep a slot only when it
 * starts at or after the end of the last one kept. `bookable` is deliberately
 * NOT considered here — the grid has to be the same set for the vendor
 * calendar (which shows booked and blocked slots too) as for the parent
 * picker (which filters this result down to bookable). Anchoring on only the
 * bookable ones would give the two views different, disagreeing grids.
 *
 * Slots are grouped per (day, location) before selection so an unrelated
 * second location can't shift the grid for the first.
 */
export function selectNonOverlappingSlots(slots: WixTimeSlot[]): WixTimeSlot[] {
  const groups = new Map<string, WixTimeSlot[]>();
  for (const slot of slots) {
    const key = `${slot.location?.id ?? ''}|${slot.localStartDate.slice(0, 10)}`;
    const group = groups.get(key);
    if (group) group.push(slot);
    else groups.set(key, [slot]);
  }

  const kept: WixTimeSlot[] = [];
  for (const group of groups.values()) {
    // Earliest start first, and among equal starts the shortest slot — a
    // service with several durations offers 10:00-10:30 and 10:00-11:00 for
    // the same opening, and taking the shorter leaves room for more.
    group.sort(
      (a, b) => a.localStartDate.localeCompare(b.localStartDate) || a.localEndDate.localeCompare(b.localEndDate)
    );
    let lastEnd = '';
    for (const slot of group) {
      if (slot.localStartDate < lastEnd) continue;
      kept.push(slot);
      lastEnd = slot.localEndDate;
    }
  }
  return kept.sort((a, b) => a.localStartDate.localeCompare(b.localStartDate));
}

export interface WixClassSession {
  id: string;
  scheduleId: string;
  eventId: string;
  serviceId: string;
  start: string; // ISO timestamp
  end: string; // ISO timestamp
  capacity: number;
  remainingCapacity: number;
  /** Who is actually taking this occurrence — see {@link WixStaffMember}. */
  staff: WixStaffMember[];
}

export interface WixClassSessionList {
  sessions: WixClassSession[];
  /** True only when Wix reported no further page after the last one we read.
   *  A caller may treat a session's ABSENCE from `sessions` as meaningful only
   *  when this is true — a truncated read makes every unread session look
   *  missing. */
  complete: boolean;
}

/** Upper bound on pages read per call (100 sessions each): a runaway cursor
 *  must not loop forever, and hitting it is reported as `complete: false`. */
const WIX_SESSION_MAX_PAGES = 20;

/** Every CONFIRMED occurrence for a CLASS/COURSE service over the next `days`
 *  days, plus whether Wix's whole calendar was read.
 *
 *  The query is account-wide (each session carries `scheduleOwnerId` = the
 *  service id, filtered client-side below), so a busy account can span several
 *  pages. It used to send `paging: { limit: 100 }`, which this endpoint ignores
 *  (confirmed live: limit 5 still returned all 11) — so only Wix's default
 *  first page was ever read, and anything past it looked like it had vanished.
 *  `cursorPaging` is the mechanism the endpoint actually honours. */
export async function fetchWixClassSessionList(creds: WixCredentials, serviceId: string, days = 7): Promise<WixClassSessionList> {
  const now = new Date();
  const to = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const fromDate = now.toISOString();
  const toDate = to.toISOString();

  interface RawSession {
    id: string;
    scheduleId: string;
    scheduleOwnerId: string;
    eventId: string;
    status: string;
    capacity: number;
    remainingCapacity: number;
    start: { timestamp: string };
    end: { timestamp: string };
    // Every other calendar this occurrence blocks out. For a CLASS/COURSE
    // that's the staff assigned to teach it — confirmed live: a Kathak class
    // comes back with `scheduleOwnerId` = the instructor's resource id and
    // `scheduleOwnerName` = "Madhav". It is the ONLY place the sessions query
    // names the person taking the session; the top-level `scheduleOwnerName`
    // is the *service's* name ("Kathak Classes"), not a staff member's.
    affectedSchedules?: { scheduleOwnerId?: string; scheduleOwnerName?: string }[];
  }
  const raw: RawSession[] = [];
  let cursor: string | undefined;
  let complete = false;
  for (let page = 0; page < WIX_SESSION_MAX_PAGES; page++) {
    const data = await wixFetch<{
      sessions?: RawSession[];
      pagingMetadata?: { hasNext?: boolean; cursors?: { next?: string } };
    }>(creds, '/bookings/v2/calendar/sessions/query', {
      query: { cursorPaging: cursor ? { limit: 100, cursor } : { limit: 100 } },
      fromDate,
      toDate,
    });
    raw.push(...(data.sessions ?? []));
    const next = data.pagingMetadata?.cursors?.next;
    if (!data.pagingMetadata?.hasNext) { complete = true; break; }
    if (!next) break; // Wix says more exist but gave no way to reach them
    cursor = next;
  }
  const sessions = raw
    .filter((s) => s.scheduleOwnerId === serviceId && s.status === 'CONFIRMED')
    .map((s) => ({
      id: s.id,
      scheduleId: s.scheduleId,
      eventId: s.eventId,
      serviceId: s.scheduleOwnerId,
      start: s.start.timestamp,
      end: s.end.timestamp,
      capacity: s.capacity,
      remainingCapacity: s.remainingCapacity,
      staff: (s.affectedSchedules ?? [])
        .filter((a): a is { scheduleOwnerId: string; scheduleOwnerName: string } =>
          !!a.scheduleOwnerId && !!a.scheduleOwnerName)
        .map((a) => ({ id: a.scheduleOwnerId, name: a.scheduleOwnerName })),
    }));
  return { sessions, complete };
}

/** Every occurrence for a CLASS/COURSE service over the next `days` days,
 *  full or not — callers that only want bookable ones must filter on
 *  `.remainingCapacity > 0` themselves. */
export async function fetchWixClassSessions(creds: WixCredentials, serviceId: string, days = 7): Promise<WixClassSession[]> {
  return (await fetchWixClassSessionList(creds, serviceId, days)).sessions;
}

export type WixSessionLiveness = 'active' | 'cancelled' | 'unknown';

/** Asks Wix directly about ONE calendar session, by id — the definitive answer
 *  to "did the vendor cancel this?", which a session merely being absent from
 *  a list is not (a truncated page, a transient error and a real cancellation
 *  all look identical there).
 *
 *   - 'cancelled': Wix has no such session (404) or reports it CANCELLED.
 *   - 'active':    Wix reports it CONFIRMED.
 *   - 'unknown':   anything else — a timeout, a 5xx, a 4xx that isn't a plain
 *                  "not found", an unfamiliar status. The caller must treat it
 *                  as "don't act", never as cancelled. */
export async function fetchWixSessionLiveness(creds: WixCredentials, sessionId: string): Promise<WixSessionLiveness> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    const res = await fetch(`${WIX_API_BASE}/bookings/v2/calendar/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      headers: wixHeaders(creds),
      signal: abort.signal,
    });
    if (res.status === 404) return 'cancelled';
    if (!res.ok) return 'unknown';
    const body = (await res.json().catch(() => null)) as { session?: { status?: string } } | null;
    const status = body?.session?.status;
    if (status === 'CONFIRMED') return 'active';
    if (status === 'CANCELLED' || status === 'CANCELED') return 'cancelled';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

/** Stable id for a slot/session, used both as `activity_sessions.wix_slot_key`
 *  and (prefixed with "wix:") as the frontend's session id. Re-fetching
 *  availability and matching on this key is how a booking attempt is
 *  re-validated against Wix without trusting client-supplied slot data.
 *
 *  `loc` (an appointment slot's `location.id`) is load-bearing, not just
 *  descriptive: a vendor with more than one business location offering the
 *  same appointment service gets one time-slot entry per location for the
 *  exact same wall-clock start/end (confirmed live — "Playspace 2" with two
 *  locations returned two 9:00-10:00 entries, one per location). Without
 *  `loc` here, both encoded to the identical key, and upserting both into
 *  activity_sessions in the same batch failed outright — Postgres refuses
 *  "ON CONFLICT DO UPDATE... cannot affect row a second time" — which
 *  silently killed the *entire* sync for that activity, not just the
 *  colliding rows: it never had a single session, for any location, ever.
 *  Also fixes a quieter version of the same bug in resolveWixSlot below,
 *  which matched a booking attempt on start/end alone and could resolve to
 *  *whichever* location's slot happened to come first in the list — a
 *  parent picking the Tanglin Road slot could have been booked at Ridley
 *  Park instead. */
export type WixSlotKey =
  | { kind: 'appointment'; s: string; e: string; loc: string }
  | { kind: 'class'; sessionId: string };

export function encodeWixSlotKey(payload: WixSlotKey): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

export function decodeWixSlotKey(key: string): WixSlotKey {
  return JSON.parse(Buffer.from(key, 'base64url').toString('utf8'));
}

/** `activity_sessions.wix_slot_key` for a COURSE enrolment's local anchor
 *  row. A Wix course is booked as one whole programme (not per occurrence),
 *  so every enrolment shares a single local session row spanning the full
 *  run — keyed once per Wix schedule. Deliberately a plain `wixcourse:`
 *  string, not an encoded {@link WixSlotKey}: nothing decodes it, it only
 *  needs to be stable for dedup and `LIKE 'wixcourse:%'`-filterable so the
 *  vendor Schedule calendar and the stale-slot reconciler can skip it. */
export function courseAnchorSlotKey(scheduleId: string): string {
  return `wixcourse:${scheduleId}`;
}

export interface WixLocation {
  id: string;
  name: string;
  address: string | null;
  postalCode: string | null;
  isDefault: boolean;
}

/** The vendor's actual business address(es) on Wix — distinct from
 *  `WixTimeSlot.location`/`LOCATION_TYPE_MAP` below, which is where a given
 *  *slot* happens (business/custom/customer). Used by Settings -> Locations'
 *  "Fetch from Wix" so a vendor doesn't have to retype an address already on
 *  file with Wix. Only BUSINESS-type locations are returned — CUSTOM (a
 *  one-off address set by the business) and CUSTOMER (the client's own
 *  address, appointment services only) aren't a reusable "location" here. */
export async function fetchWixLocations(creds: WixCredentials): Promise<WixLocation[]> {
  interface RawLocation {
    id: string;
    type: string;
    business?: {
      id: string;
      name: string;
      default: boolean;
      address?: { formattedAddress?: string; postalCode?: string };
    };
  }
  const data = await wixFetch<{ businessLocations?: { locations?: RawLocation[] } }>(
    creds,
    '/bookings/v2/services/locations/query',
    { filter: {} }
  );
  return (data.businessLocations?.locations ?? [])
    .filter((l): l is RawLocation & { business: NonNullable<RawLocation['business']> } => l.type === 'BUSINESS' && !!l.business)
    .map((l) => ({
      id: l.business.id,
      name: l.business.name,
      address: l.business.address?.formattedAddress ?? null,
      postalCode: l.business.address?.postalCode ?? null,
      isDefault: l.business.default,
    }));
}

const LOCATION_TYPE_MAP: Record<string, string> = {
  BUSINESS: 'OWNER_BUSINESS',
  CUSTOM: 'OWNER_CUSTOM',
};

export interface WixContactDetails {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

export interface WixBooking {
  id: string;
  status: string;
  revision?: string;
}

/** `flowControlSettings.skipBusinessConfirmation` on create does NOT confirm
 *  a booking — it only skips requiring the business's manual approval. Every
 *  booking still lands in status CREATED, which Wix's own docs say "doesn't
 *  yet appear in the business calendar." A separate Confirm Booking call
 *  (using the revision returned from create) is what actually flips it to
 *  CONFIRMED — the status that shows up in the Wix dashboard and decrements
 *  the session's remaining capacity. Confirmed empirically: without this
 *  call, bookings were created successfully in Wix (visible via the
 *  bookings/query API) but never appeared on the merchant's calendar. */
async function confirmWixBooking(creds: WixCredentials, booking: WixBooking): Promise<WixBooking> {
  const data = await wixFetch<{ booking?: WixBooking }>(
    creds,
    `/_api/bookings-service/v2/bookings/${booking.id}/confirm`,
    { revision: booking.revision }
  );
  return data.booking ?? booking;
}

/**
 * Books one APPOINTMENT slot.
 *
 * Three details here are each individually sufficient to make Wix reject the
 * call with a 428 SLOT_NOT_AVAILABLE — a response that says nothing about
 * which of them is wrong, so all three are load-bearing:
 *
 *  1. `location.id`. Sending only `locationType` works on a site with a
 *     single business location and fails on every site with two or more,
 *     because Wix can't tell which location's slot is meant and concludes
 *     there is no matching slot. The id comes from the slot itself, so it is
 *     always the location Wix offered that opening at.
 *  2. The resource must be one assigned to *this service* and free at *this
 *     time* — not merely a bookable resource somewhere on the account.
 *     `slot.availableResources` is Wix's own answer to that and wins over
 *     the caller's stored `resourceId` fallback.
 *  3. `startDate`/`endDate` stay the raw, offset-less `localStartDate`/
 *     `localEndDate` strings exactly as Wix returned them. Converting them
 *     to a real UTC instant, or attaching the site's own zone offset, both
 *     fail — Wix matches these against its grid as literal site-local
 *     wall-clock text. See fetchWixAvailability.
 */
export async function createWixBooking(
  creds: WixCredentials,
  slot: WixTimeSlot,
  resourceId: string,
  contact: WixContactDetails,
  totalParticipants = 1
): Promise<WixBooking> {
  const rawLocationType = slot.location?.locationType ?? 'BUSINESS';
  const mappedLocationType = LOCATION_TYPE_MAP[rawLocationType] ?? rawLocationType;
  const locationId = slot.location?.id;

  const data = await wixFetch<{ booking?: WixBooking }>(creds, '/_api/bookings-service/v2/bookings', {
    booking: {
      bookedEntity: {
        slot: {
          startDate: slot.localStartDate,
          endDate: slot.localEndDate,
          serviceId: slot.serviceId,
          scheduleId: slot.scheduleId,
          resource: { id: wixSlotResourceId(slot) ?? resourceId },
          location: {
            ...(locationId ? { id: locationId } : {}),
            locationType: mappedLocationType,
          },
        },
      },
      totalParticipants,
      contactDetails: contact,
    },
    flowControlSettings: { skipBusinessConfirmation: true },
  });
  if (!data.booking) throw new Error('Wix booking creation returned no booking');
  return confirmWixBooking(creds, data.booking);
}

/**
 * Books a CLASS occurrence or enrols in a COURSE. The two are NOT the same
 * call, and sending the wrong one is a hard 400 from Wix rather than a
 * silent mismatch:
 *
 *  - CLASS uses `bookedEntity.slot`, keyed on the occurrence's `eventId`, so
 *    a parent books exactly the one session they picked. (Using `schedule`
 *    here books the entire recurring series instead — e.g. every Tuesday for
 *    a month — which is why bookings once failed to line up with anything on
 *    the vendor's calendar day view.)
 *  - COURSE uses `bookedEntity.schedule`. A course is sold as a whole
 *    programme, not per-session, and Wix rejects the slot form outright with
 *    "Slot bookings are not allowed for course services". Its calendar
 *    query returns a course as a single entry spanning the full run
 *    (e.g. Oct 11 -> Oct 16), so enrolling in the schedule is also what the
 *    parent actually picked.
 *
 * `ignoreBookingWindow` is required for both: Wix returns
 * BOOKING_POLICY_VIOLATION on a plain request even when the service's
 * early/late-booking policies are disabled (confirmed empirically).
 */
export async function createWixClassBooking(
  creds: WixCredentials,
  session: WixClassSession,
  contact: WixContactDetails,
  totalParticipants = 1,
  isCourse = false
): Promise<WixBooking> {
  const bookedEntity = isCourse
    ? { schedule: { scheduleId: session.scheduleId }, serviceId: session.serviceId }
    : { slot: { eventId: session.eventId, scheduleId: session.scheduleId, serviceId: session.serviceId } };

  const data = await wixFetch<{ booking?: WixBooking }>(creds, '/_api/bookings-service/v2/bookings', {
    booking: {
      bookedEntity,
      totalParticipants,
      contactDetails: contact,
    },
    flowControlSettings: { skipBusinessConfirmation: true, ignoreBookingWindow: true },
  });
  if (!data.booking) throw new Error('Wix class booking creation returned no booking');
  return confirmWixBooking(creds, data.booking);
}

/** A booking's current `revision` — required by both {@link cancelWixBooking}
 *  and {@link rescheduleWixClassBooking} for optimistic concurrency (a stale
 *  revision is rejected). There's no "Get Booking" endpoint on Bookings
 *  Writer V2; Wix's own docs point at Bookings *Reader* V2's Query Extended
 *  Bookings filtered to one id instead. Always fetched fresh right before a
 *  cancel/reschedule call rather than reusing whatever `revision` a much
 *  earlier create/confirm response carried — anything that's touched the
 *  booking since (a manual edit on Wix, this same booking rescheduled once
 *  already) would make a cached one stale. Returns null if Wix has no
 *  record of this booking at all (already gone there, or a bad id) — the
 *  caller decides what that means for its own flow. */
export async function fetchWixBookingRevision(creds: WixCredentials, bookingId: string): Promise<string | null> {
  const data = await wixFetch<{ extendedBookings?: { booking?: WixBooking }[] }>(
    creds,
    '/_api/bookings-reader/v2/extended-bookings/query',
    { query: { filter: { id: bookingId } } }
  );
  return data.extendedBookings?.[0]?.booking?.revision ?? null;
}

/** Cancels a booking in Wix so its calendar/availability actually frees the
 *  slot back up. `cancel_booking`/`cancel_booking_group`
 *  (supabase/migrations/00099) only ever flip the LOCAL `bookings.status` —
 *  nothing in this codebase ever told Wix a cancellation happened, so a
 *  cancelled seat stayed "taken" there forever. Works the same for
 *  APPOINTMENT, CLASS and COURSE bookings — unlike reschedule, cancel takes
 *  no target slot, so there's nothing type-specific here.
 *
 *  `ignoreCancellationPolicy: true` because BabyBrain's own
 *  allow_cancellation/cancellation_cutoff_hours check has already run by the
 *  time this is called (same reasoning createWixClassBooking documents for
 *  `ignoreBookingWindow`) — a vendor's separately-configured Wix
 *  cancellation policy shouldn't be able to reject a cancellation BabyBrain
 *  already decided was allowed. */
export async function cancelWixBooking(creds: WixCredentials, bookingId: string, revision: string): Promise<void> {
  await wixFetch(creds, `/_api/bookings-service/v2/bookings/${bookingId}/cancel`, {
    revision,
    flowControlSettings: { ignoreCancellationPolicy: true },
  });
}

/** Reschedules a CLASS booking to a different occurrence of the same class,
 *  so Wix's own availability reflects the move instead of going stale —
 *  `reschedule_booking` (supabase/migrations/00091) only ever moved the
 *  LOCAL `bookings.session_id`. Per Wix's own docs, a class reschedule
 *  should specify *only* `slot.eventId`, not a full slot object, to avoid
 *  spurious unavailability errors.
 *
 *  `newEventId` is Wix's own `WixClassSession.eventId` for the target
 *  occurrence — NOT `activity_sessions.wix_slot_key` directly. That column
 *  holds `encodeWixSlotKey({kind:'class', sessionId})`, keyed on the
 *  session's `id`, which is a different Wix field from its `eventId`
 *  (see {@link fetchWixClassSessions}); the caller must decode the target
 *  session's `wix_slot_key`, re-fetch live class sessions the same way
 *  `resolveWixSlot` does for a new booking, and pass the matched session's
 *  `eventId` here — both to get the right id and to re-validate the
 *  occurrence is still live on Wix before moving a real booking onto it.
 *
 *  APPOINTMENT and COURSE bookings deliberately don't go through this:
 *  Wix doesn't support rescheduling a course booking at all, and an
 *  appointment's target isn't a fixed, pre-listed occurrence the way a
 *  class's is — it would need a real availability-slot resolution this
 *  function doesn't attempt. */
export async function rescheduleWixClassBooking(
  creds: WixCredentials,
  bookingId: string,
  revision: string,
  newEventId: string
): Promise<void> {
  await wixFetch(creds, `/_api/bookings-service/v2/bookings/${bookingId}/reschedule`, {
    slot: { eventId: newEventId },
    revision,
    flowControlSettings: { ignoreReschedulePolicy: true },
  });
}

export interface WixConfirmedBooking {
  id: string;
  start: string; // ISO timestamp
  end: string; // ISO timestamp
}

/** Real confirmed bookings against one APPOINTMENT service — the
 *  unambiguous "a customer actually holds this exact time" signal, unlike
 *  `WixTimeSlot.bookable`. Wix returns `bookable: false` for a slot for any
 *  reason it won't offer that slot to a *new* customer right now — a real
 *  booking, but also e.g. the service's own minimum-notice booking policy
 *  blocking same-day slots, or the resource simply being off work. Treating
 *  `!bookable` as "booked" (as the naive capacity math does) shows a vendor
 *  their own booking-window policy as a phantom customer booking. Used by
 *  /api/wix/slots to derive the vendor Schedule page's booked/Full count
 *  instead. Doesn't affect what a parent can actually book — that path
 *  filters on `bookable` directly, same as before. */
export async function fetchWixConfirmedAppointmentBookings(creds: WixCredentials, serviceId: string): Promise<WixConfirmedBooking[]> {
  interface RawBooking {
    id: string;
    status: string;
    startDate?: string;
    endDate?: string;
  }
  const data = await wixFetch<{ bookings?: RawBooking[] }>(creds, '/bookings/v2/bookings/query', {
    query: {
      filter: { 'bookedEntity.slot.serviceId': serviceId },
      paging: { limit: 100 },
    },
  });
  return (data.bookings ?? [])
    .filter((b) => b.status === 'CONFIRMED' && b.startDate && b.endDate)
    .map((b) => ({ id: b.id, start: b.startDate!, end: b.endDate! }));
}

/** Wix's own status (CONFIRMED | CANCELED | CANCELED_MANUALLY | ...) for
 *  specific booking ids. Only real UUIDs are queried: a class/course booking's
 *  `wix_booking_id` is a short reference code, which Wix rejects as an invalid
 *  filter for the whole call. An id Wix doesn't return is simply absent from
 *  the map — callers must treat that as "unknown", never as "cancelled". */
export async function fetchWixBookingStatuses(creds: WixCredentials, bookingIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(bookingIds)].filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
  for (let i = 0; i < ids.length; i += 100) {
    const data = await wixFetch<{ bookings?: { id: string; status: string }[] }>(creds, '/bookings/v2/bookings/query', {
      query: { filter: { id: { $in: ids.slice(i, i + 100) } }, paging: { limit: 100 } },
    });
    for (const b of data.bookings ?? []) out.set(b.id, b.status);
  }
  return out;
}

export interface WixSessionBookingAttendee {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  participants: number;
  startDate: string;
  endDate: string;
}

/** Confirmed bookings against one service, made directly on the vendor's own
 *  Wix site/dashboard rather than through BabyBrain — a customer BabyBrain's
 *  own `bookings` table has no record of, since a local row is only ever
 *  created by BabyBrain's own checkout flow (there's no webhook that ingests
 *  a native Wix booking). Used to fill in the vendor Bookings page for a
 *  session that shows a real Wix remaining-capacity drop but an empty local
 *  roster.
 *
 *  A CLASS/APPOINTMENT booking's `bookedEntity` carries `.slot.serviceId`; a
 *  COURSE enrolment's carries `.schedule.serviceId` instead (see
 *  createWixClassBooking's isCourse branch) — queried with both since the
 *  caller only knows the activity's `wix_service_type` well after this
 *  returns, if at all. */
export async function fetchWixSessionBookings(creds: WixCredentials, serviceId: string): Promise<WixSessionBookingAttendee[]> {
  interface RawBooking {
    id: string;
    status: string;
    totalParticipants?: number;
    startDate?: string;
    endDate?: string;
    contactDetails?: { firstName?: string; lastName?: string; email?: string; phone?: string };
  }
  const data = await wixFetch<{ bookings?: RawBooking[] }>(creds, '/bookings/v2/bookings/query', {
    query: {
      filter: {
        $or: [
          { 'bookedEntity.slot.serviceId': serviceId },
          { 'bookedEntity.schedule.serviceId': serviceId },
        ],
      },
      paging: { limit: 100 },
    },
  });
  return (data.bookings ?? [])
    .filter((b) => b.status === 'CONFIRMED')
    .map((b) => ({
      id: b.id,
      firstName: b.contactDetails?.firstName ?? '',
      lastName: b.contactDetails?.lastName ?? '',
      email: b.contactDetails?.email ?? '',
      phone: b.contactDetails?.phone ?? '',
      participants: b.totalParticipants ?? 1,
      startDate: b.startDate ?? '',
      endDate: b.endDate ?? '',
    }));
}

export interface WixBusyRange {
  start: string; // ISO timestamp
  end: string; // ISO timestamp
}

/** Every time range the vendor is already committed to somewhere in their
 *  Wix account, across all services — used to block a vendor from adding an
 *  independent (non-Wix) BabyBrain slot that clashes with something on Wix.
 *  Two sources, since Wix tracks them separately:
 *    - confirmed bookings (1:1 appointments or class bookings)
 *    - scheduled class/course sessions (a commitment even with 0 attendees)
 */
export async function fetchWixBusyRanges(creds: WixCredentials, days = 14): Promise<WixBusyRange[]> {
  const now = new Date();
  const to = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const iso = (d: Date) => d.toISOString();

  interface RawBooking {
    status: string;
    startDate?: string;
    endDate?: string;
  }
  interface RawSession {
    status: string;
    start: { timestamp: string };
    end: { timestamp: string };
  }

  const [bookingsData, sessionsData] = await Promise.all([
    wixFetch<{ bookings?: RawBooking[] }>(creds, '/bookings/v2/bookings/query', {
      query: {
        filter: { startDate: { $gte: iso(now) }, endDate: { $lte: iso(to) } },
        paging: { limit: 100 },
      },
    }),
    wixFetch<{ sessions?: RawSession[] }>(creds, '/bookings/v2/calendar/sessions/query', {
      query: { paging: { limit: 100 } },
      fromDate: iso(now),
      toDate: iso(to),
    }),
  ]);

  const bookingRanges = (bookingsData.bookings ?? [])
    .filter((b) => b.status !== 'CANCELLED' && b.startDate && b.endDate)
    .map((b) => ({ start: b.startDate!, end: b.endDate! }));

  const sessionRanges = (sessionsData.sessions ?? [])
    .filter((s) => s.status === 'CONFIRMED')
    .map((s) => ({ start: s.start.timestamp, end: s.end.timestamp }));

  return [...bookingRanges, ...sessionRanges];
}

export interface WixEvent {
  id: string;
  title: string;
  slug: string;
  status: string; // UPCOMING | STARTED | ENDED | CANCELED | DRAFT
  startDate: string; // ISO timestamp
  endDate: string; // ISO timestamp
  timeZoneId?: string;
  location: {
    name: string | null;
    type: string | null; // VENUE | ONLINE
    city: string | null;
    postalCode: string | null;
    formattedAddress: string | null;
    locationTbd: boolean;
  };
  mainImageUrl: string | null;
  description: string;
  /** Registration settings — null only if Wix omitted the block. */
  registration: WixEventRegistration | null;
  /** The registration form's inputs, as the event query returns them. */
  formInputs: WixEventFormInput[];
  /** Recurring events are separate events sharing one `seriesId`. */
  recurrence: { status: string | null; seriesId: string | null };
}

export interface WixEventRegistration {
  /** What registration is *now*: TICKETING | RSVP | EXTERNAL | NONE. */
  type: string | null;
  /** Fixed at creation: TICKETING | RSVP. */
  initialType: string | null;
  /** OPEN_TICKETS | OPEN_RSVP | CLOSED_AUTOMATICALLY | CLOSED_MANUALLY | SCHEDULED_RSVP | OPEN_EXTERNAL … */
  status: string | null;
  paused: boolean;
  disabled: boolean;
  /** VISITOR_OR_MEMBER | MEMBER (members-only events can't be booked by an API guest). */
  allowedGuestTypes: string | null;
  /** True when every ticket needs its own guest form. */
  guestsAssignedSeparately: boolean;
  reservationMinutes: number | null;
  ticketLimitPerOrder: number | null;
  soldOut: boolean;
  /** Tax Wix adds on top at checkout (INCLUDED needs nothing; ADDED / ADDED_AT_CHECKOUT changes the total). */
  taxType: string | null;
  taxRate: string | null;
  /** RSVP events: max guests, waitlist, window. */
  rsvp: { limit: number | null; waitlistEnabled: boolean; startDate: string | null; endDate: string | null; responseType: string | null } | null;
  /** EXTERNAL events: where registration actually happens. */
  externalUrl: string | null;
}

/** Wix Events & Tickets — a separate Wix app/API from Bookings (everything
 *  else in this file), with its own `SCOPE.DC-EVENTS.READ-EVENTS`
 *  permission on the API key and its own install requirement on the site.
 *  A vendor connected for Bookings only won't have either, so this throws
 *  the same {@link WixApiError} as everything else here on a 403/404 —
 *  callers that want to treat "no Events access" as empty rather than a
 *  hard failure should catch it themselves, same as {@link fetchWixLocations}
 *  is already handled at its call site in lib/wix/sync.ts.
 *
 * Status and the `days` date-range are both applied client-side, not via
 * the query's own `filter` — confirmed empirically against a real Events
 * site that Wix's date-range filter operators reject
 * `dateAndTimeSettings.startDate` ("invalid for field start of type
 * DateTime") despite that being the field name the API's own docs list as
 * filterable; sorting and unfiltered paging both work fine, so this fetches
 * the account's events (up to the 100-row page size) and narrows down
 * after the fact instead of fighting that filter's real syntax. Draft
 * events are excluded server-side (the query's `includeDrafts` defaults to
 * false); cancelled ones and anything outside `days` are excluded here. */
export async function fetchWixEvents(creds: WixCredentials, days = 90): Promise<WixEvent[]> {
  const now = new Date();
  const to = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  interface RawEvent {
    id: string;
    title: string;
    slug: string;
    status: string;
    dateAndTimeSettings?: { startDate?: string; endDate?: string; timeZoneId?: string; recurrenceStatus?: string; recurringEvents?: { categoryId?: string } };
    location?: {
      name?: string;
      type?: string;
      locationTbd?: boolean;
      address?: { city?: string; postalCode?: string; formattedAddress?: string };
    };
    mainImage?: { url?: string };
    shortDescription?: string;
    detailedDescription?: string;
    registration?: RawWixEventRegistration;
    form?: { controls?: RawFormControl[] };
  }

  const START_FIELD = 'dateAndTimeSettings.startDate';
  const PAGE_SIZE = 100;
  // 10 pages of headroom. A vendor with more than 1000 events inside the
  // window is well past anything this picker can usefully display, and an
  // unbounded loop against a paging bug is worse than a truncated list.
  const MAX_EVENTS = PAGE_SIZE * 10;

  const raw: RawEvent[] = [];
  for (let offset = 0; offset < MAX_EVENTS; offset += PAGE_SIZE) {
    const data = await wixFetch<{ events?: RawEvent[] }>(creds, '/events/v3/events/query', {
      query: {
        // The date window is applied server-side, not after the fact. Wix
        // sorts by start date ascending, so filtering a single page in our
        // own code meant a vendor with 100+ *past* events had their upcoming
        // ones pushed off that page entirely and detected as zero events —
        // a fresh integration would show an empty picker for an account that
        // clearly has published events.
        //
        // Both bounds cannot live in one object: Wix's filter parser rejects
        // `{ $gte, $lte }` on a DateTime field ("invalid for field start of
        // type DateTime") and needs them as separate $and clauses.
        filter: {
          $and: [
            { [START_FIELD]: { $gte: now.toISOString() } },
            { [START_FIELD]: { $lte: to.toISOString() } },
          ],
        },
        sort: [{ fieldName: START_FIELD, order: 'ASC' }],
        paging: { limit: PAGE_SIZE, offset },
      },
    });
    const page = data.events ?? [];
    raw.push(...page);
    // A short page is the last page.
    if (page.length < PAGE_SIZE) break;
  }

  return raw
    .filter((e) => e.status !== 'CANCELED')
    // The window is already enforced above; this only guards the non-null
    // assertions below against an event with no schedule set at all.
    .filter((e) => !!e.dateAndTimeSettings?.startDate && !!e.dateAndTimeSettings?.endDate)
    .map((e) => ({
      id: e.id,
      title: e.title,
      slug: e.slug,
      status: e.status,
      startDate: e.dateAndTimeSettings!.startDate!,
      endDate: e.dateAndTimeSettings!.endDate!,
      timeZoneId: e.dateAndTimeSettings?.timeZoneId,
      location: {
        name: e.location?.name ?? null,
        type: e.location?.type ?? null,
        city: e.location?.address?.city ?? null,
        postalCode: e.location?.address?.postalCode ?? null,
        formattedAddress: e.location?.address?.formattedAddress ?? null,
        locationTbd: e.location?.locationTbd ?? false,
      },
      mainImageUrl: e.mainImage?.url ?? null,
      description: e.detailedDescription?.trim() || e.shortDescription?.trim() || '',
      ...mapWixEventExtras(e),
    }));
}

interface RawWixEventRegistration {
  type?: string;
  initialType?: string;
  status?: string;
  registrationPaused?: boolean;
  registrationDisabled?: boolean;
  allowedGuestTypes?: string;
  tickets?: {
    guestsAssignedSeparately?: boolean;
    reservationDurationInMinutes?: number;
    ticketLimitPerOrder?: number;
    soldOut?: boolean;
    taxSettings?: { type?: string; rate?: string };
  };
  rsvp?: { limit?: number; waitlistEnabled?: boolean; startDate?: string; endDate?: string; responseType?: string };
  external?: { url?: string };
}

/** The registration / form / recurrence half of a raw Wix event, shared by the
 *  bulk query and the single-event GET so both describe an event identically. */
function mapWixEventExtras(e: {
  registration?: RawWixEventRegistration;
  form?: { controls?: RawFormControl[] };
  dateAndTimeSettings?: { recurrenceStatus?: string; recurringEvents?: { categoryId?: string } };
}): Pick<WixEvent, 'registration' | 'formInputs' | 'recurrence'> {
  const r = e.registration;
  return {
    registration: r
      ? {
          type: r.type ?? null,
          initialType: r.initialType ?? null,
          status: r.status ?? null,
          paused: !!r.registrationPaused,
          disabled: !!r.registrationDisabled,
          allowedGuestTypes: r.allowedGuestTypes ?? null,
          guestsAssignedSeparately: !!r.tickets?.guestsAssignedSeparately,
          reservationMinutes: r.tickets?.reservationDurationInMinutes ?? null,
          ticketLimitPerOrder: r.tickets?.ticketLimitPerOrder ?? null,
          soldOut: !!r.tickets?.soldOut,
          taxType: r.tickets?.taxSettings?.type ?? null,
          taxRate: r.tickets?.taxSettings?.rate ?? null,
          rsvp: r.rsvp
            ? {
                limit: r.rsvp.limit ?? null,
                waitlistEnabled: !!r.rsvp.waitlistEnabled,
                startDate: r.rsvp.startDate ?? null,
                endDate: r.rsvp.endDate ?? null,
                responseType: r.rsvp.responseType ?? null,
              }
            : null,
          externalUrl: r.external?.url ?? null,
        }
      : null,
    formInputs: parseWixFormControls(e.form?.controls),
    recurrence: {
      status: e.dateAndTimeSettings?.recurrenceStatus ?? null,
      seriesId: e.dateAndTimeSettings?.recurringEvents?.categoryId ?? null,
    },
  };
}

/** One event by id, with the registration and form blocks. `null` when Wix
 *  no longer has it (404) — a deleted event is not an error to callers. */
export async function fetchWixEvent(creds: WixCredentials, eventId: string): Promise<WixEvent | null> {
  interface RawEvent {
    id: string;
    title: string;
    slug: string;
    status: string;
    dateAndTimeSettings?: { startDate?: string; endDate?: string; timeZoneId?: string; recurrenceStatus?: string; recurringEvents?: { categoryId?: string } };
    location?: {
      name?: string;
      type?: string;
      locationTbd?: boolean;
      address?: { city?: string; postalCode?: string; formattedAddress?: string };
    };
    mainImage?: { url?: string };
    shortDescription?: string;
    detailedDescription?: string;
    registration?: RawWixEventRegistration;
    form?: { controls?: RawFormControl[] };
  }
  let data: { event?: RawEvent };
  try {
    data = await wixFetch<{ event?: RawEvent }>(
      creds,
      `/events/v3/events/${eventId}?fields=REGISTRATION&fields=FORM&fields=DETAILS`,
      undefined,
      'GET'
    );
  } catch (e) {
    if (e instanceof WixApiError && e.status === 404) return null;
    throw e;
  }
  const e = data.event;
  if (!e) return null;
  return {
    id: e.id,
    title: e.title,
    slug: e.slug,
    status: e.status,
    startDate: e.dateAndTimeSettings?.startDate ?? '',
    endDate: e.dateAndTimeSettings?.endDate ?? '',
    timeZoneId: e.dateAndTimeSettings?.timeZoneId,
    location: {
      name: e.location?.name ?? null,
      type: e.location?.type ?? null,
      city: e.location?.address?.city ?? null,
      postalCode: e.location?.address?.postalCode ?? null,
      formattedAddress: e.location?.address?.formattedAddress ?? null,
      locationTbd: e.location?.locationTbd ?? false,
    },
    mainImageUrl: e.mainImage?.url ?? null,
    description: e.detailedDescription?.trim() || e.shortDescription?.trim() || '',
    ...mapWixEventExtras(e),
  };
}

export interface WixTicketDefinition {
  id: string;
  eventId: string;
  name: string;
  free: boolean;
  /** Decimal string (e.g. "100.00"), null for free/guest-price tickets. */
  priceValue: string | null;
  /** ISO 4217 code as set on the *event's own* Wix site — not assumed to
   *  match the platform's default currency. Confirmed live: a vendor's
   *  event can be priced in a different currency than everything else. */
  currency: string | null;
  limitPerCheckout: number | null;
  hidden: boolean;
  saleStatus: string; // SALE_SCHEDULED | SALE_STARTED | SALE_ENDED
  saleStartDate: string | null;
  saleEndDate: string | null;
  /** null = unlimited total tickets for this definition. */
  initialLimit: number | null;
  /** null = unlimited. */
  unsoldCount: number | null;
  soldOut: boolean;
  /** STANDARD | DONATION — a donation ticket has no fixed price (the guest names it). */
  pricingType: string | null;
  /** The event has a seating plan: a reservation needs a chosen seat, which BabyBrain can't offer. */
  hasSeating: boolean;
  /** FEE_ADDED_AT_CHECKOUT means the real charge is higher than `priceValue`
   *  alone — see computeWixCheckoutTotal. The definition never carries the
   *  actual fee *rate*, only this type; the rate is only known once a real
   *  reservation is made. */
  feeType: string | null;
}

/** Ticket Definitions V3 — confirmed live that *querying* (not just writing)
 *  requires `SCOPE.DC-EVENTS.MANAGE-TICKET-DEF` on the API key; there is no
 *  separate read-only scope for ticket prices the way there is for events
 *  themselves (`READ-EVENTS`). `fields: ['SALES_DETAILS']` is required to
 *  get `unsoldCount`/`soldOut` at all — omitted, Wix leaves them out of the
 *  response entirely rather than returning nulls. */
export async function fetchWixTicketDefinitions(
  creds: WixCredentials,
  eventId: string,
  /** `seating: true` also reads each ticket's seating plan — only the pre-payment check needs that, so the
   *  periodic sync keeps its original, smaller request. */
  opts: { seating?: boolean } = {}
): Promise<WixTicketDefinition[]> {
  interface RawTicketDefinition {
    id: string;
    eventId: string;
    name: string;
    hidden?: boolean;
    limitPerCheckout?: number;
    initialLimit?: number;
    pricingMethod?: { fixedPrice?: { value: string; currency: string }; free?: boolean; pricingType?: string };
    salePeriod?: { startDate?: string; endDate?: string };
    saleStatus?: string;
    salesDetails?: { unsoldCount?: number | null; soldOut?: boolean };
    seatingDetails?: { places?: unknown[] };
    feeType?: string;
  }
  const data = await wixFetch<{ ticketDefinitions?: RawTicketDefinition[] }>(
    creds,
    '/events/v3/ticket-definitions/query',
    {
      query: { filter: { eventId }, paging: { limit: 100 } },
      fields: opts.seating ? ['SALES_DETAILS', 'SEATING_DETAILS'] : ['SALES_DETAILS'],
    }
  );
  return (data.ticketDefinitions ?? []).map((t) => ({
    id: t.id,
    eventId: t.eventId,
    name: t.name,
    free: t.pricingMethod?.free ?? false,
    priceValue: t.pricingMethod?.fixedPrice?.value ?? null,
    currency: t.pricingMethod?.fixedPrice?.currency ?? null,
    limitPerCheckout: t.limitPerCheckout ?? null,
    hidden: t.hidden ?? false,
    saleStatus: t.saleStatus ?? 'SALE_SCHEDULED',
    saleStartDate: t.salePeriod?.startDate ?? null,
    saleEndDate: t.salePeriod?.endDate ?? null,
    initialLimit: t.initialLimit ?? null,
    unsoldCount: t.salesDetails?.unsoldCount ?? null,
    soldOut: t.salesDetails?.soldOut ?? false,
    pricingType: t.pricingMethod?.pricingType ?? null,
    hasSeating: (t.seatingDetails?.places?.length ?? 0) > 0,
    feeType: t.feeType ?? null,
  }));
}

export interface WixTicketReservationLine {
  ticketDefinitionId: string;
  quantity: number;
  price: { value: string; currency: string };
  subTotal: { value: string; currency: string };
  /** Present only when the ticket type adds its fee at checkout rather than
   *  absorbing it into the price — see {@link computeWixCheckoutTotal}. */
  serviceFee: { type: string; rate: string } | null;
}

export interface WixTicketReservation {
  id: string;
  status: string; // PENDING | CONFIRMED | CANCELED | CANCELED_MANUALLY | EXPIRED
  expirationDate: string | null;
  lines: WixTicketReservationLine[];
}

/** Reserves tickets for up to ~20-30 minutes (event-configured — confirmed
 *  live as 20 on a real event; there is no fixed platform-wide constant).
 *  Reservation, not payment: the hold is released automatically if never
 *  checked out. See app/api/wix/events/checkout for why the real Stripe
 *  charge amount is computed from this response's line items rather than
 *  from the ticket definition's price alone. */
export async function createWixTicketReservation(
  creds: WixCredentials,
  ticketDefinitionId: string,
  quantity: number
): Promise<WixTicketReservation> {
  interface RawLine {
    ticketDefinitionId: string;
    quantity: number;
    price: { value: string; currency: string };
    subTotal: { value: string; currency: string };
    serviceFee?: { type: string; rate: string };
  }
  const data = await wixFetch<{
    ticketReservation: { id: string; status: string; expirationDate?: string; tickets?: RawLine[] };
  }>(creds, '/events/v1/ticket-reservations', {
    ticketReservation: { tickets: [{ ticketDefinitionId, quantity }] },
  });
  const r = data.ticketReservation;
  return {
    id: r.id,
    status: r.status,
    expirationDate: r.expirationDate ?? null,
    lines: (r.tickets ?? []).map((t) => ({
      ticketDefinitionId: t.ticketDefinitionId,
      quantity: t.quantity,
      price: t.price,
      subTotal: t.subTotal,
      serviceFee: t.serviceFee ?? null,
    })),
  };
}

/** Sums a reservation's line items into the true amount to charge — Wix
 *  adds a service fee ON TOP of ticket price at checkout for
 *  FEE_ADDED_AT_CHECKOUT ticket types (confirmed live: a 100.00 ticket
 *  became a 102.50 order total at a 2.5% rate). FEE_INCLUDED/NO_FEE types
 *  charge exactly subTotal. Charging anything other than this exact number
 *  via Stripe would under- or over-collect relative to what Wix's own
 *  Confirm Order later records. Assumes a single currency across all lines
 *  (true for our one-ticket-type-per-checkout flow). */
export function computeWixCheckoutTotal(lines: WixTicketReservationLine[]): { value: number; currency: string } {
  let totalCents = 0;
  let currency = 'SGD';
  for (const line of lines) {
    currency = line.subTotal.currency;
    const subTotalCents = Math.round(Number(line.subTotal.value) * 100);
    totalCents +=
      line.serviceFee?.type === 'FEE_ADDED_AT_CHECKOUT'
        ? addTicketFeeCents(subTotalCents, Number(line.serviceFee.rate))
        : subTotalCents;
  }
  return { value: totalCents / 100, currency };
}

/** Discovers the actual fee rate a FEE_ADDED_AT_CHECKOUT ticket type carries
 *  by making a throwaway quantity-1 reservation and reading its
 *  serviceFee.rate — the only place Wix ever exposes the number (see
 *  {@link WixTicketDefinition.feeType}). The hold releases itself in
 *  20-30 min since it's never checked out; lib/wix/events-sync.ts calls
 *  this only once per ticket type (caching the result) rather than on every
 *  sync, so this doesn't tie up inventory repeatedly. Returns null if the
 *  type turns out not to carry a fee after all (e.g. sold out, or Wix's
 *  fee config changed since the definition was fetched). */
export async function fetchTicketFeeRatePercent(
  creds: WixCredentials,
  ticketDefinitionId: string
): Promise<number | null> {
  const reservation = await createWixTicketReservation(creds, ticketDefinitionId, 1);
  const line = reservation.lines.find((l) => l.ticketDefinitionId === ticketDefinitionId);
  return line?.serviceFee ? Number(line.serviceFee.rate) : null;
}

/** Wix's FEE_ADDED_AT_CHECKOUT service fee, applied to a cents amount and
 *  rounded to whole cents. The single source of this arithmetic, because the
 *  price a parent is *shown* and the amount Stripe actually *charges* are
 *  computed in two different places and have to agree to the cent.
 *
 *  The fee is added to the base rather than scaling by `(1 + rate/100)`, and
 *  multiplied before it is divided. Both matter: `1 + 2.5/100` is not exactly
 *  representable in binary, so `3500 * 1.025` evaluates to 3587.4999999999995
 *  and rounds DOWN to 3587, while adding the fee reaches an exact 3587.5 and
 *  rounds UP to 3588. That one-cent gap was live — a $35.87 ticket charged
 *  $35.88 at checkout.
 *
 *  Note this rounds per amount passed in, so a per-ticket price and a
 *  multi-ticket subtotal can still differ by a cent from each other
 *  (2 x round(35.875) = 71.76, round(71.75) = 71.75). Wix's own reservation
 *  subtotal stays the authority for what gets charged. */
function addTicketFeeCents(baseCents: number, feeRatePercent: number): number {
  return Math.round(baseCents + (baseCents * feeRatePercent) / 100);
}

/** The real price to show anywhere ahead of checkout — base ticket price
 *  plus Wix's own service fee when it applies, so nobody (buyer or vendor)
 *  is shown a total lower than what actually gets charged. Falls back to
 *  the bare price when the rate hasn't been discovered yet (see
 *  {@link fetchTicketFeeRatePercent}) — happens only for the brief window
 *  before a ticket type's first sync completes. */
export function ticketPriceWithFeeCents(
  priceCents: number,
  feeType: string | null,
  feeRatePercent: number | null
): number {
  if (feeType === 'FEE_ADDED_AT_CHECKOUT' && feeRatePercent != null) {
    return addTicketFeeCents(priceCents, feeRatePercent);
  }
  return priceCents;
}

export interface WixCheckoutGuest {
  firstName: string;
  lastName: string;
  email: string;
  /** The event's own registration form, already filled (see lib/wix/event-form.ts).
   *  Absent = the three default fields, which only satisfies a form that asks
   *  for nothing else — a vendor's mandatory custom field gets the checkout
   *  refused with INVALID_FORM_RESPONSE. */
  formInputs?: { inputName: string; value?: string; values?: string[] }[];
  /** Events that assign every ticket to its own guest need one form per ticket. Default 1. */
  guestCount?: number;
}

export interface WixEventFormInput {
  /** Wix's slot id: firstName / lastName / email / phone-xxxx … */
  name: string;
  /** What the vendor called it — a system slot can be relabelled ("Child name"). */
  label: string;
  mandatory: boolean;
  /** The control it belongs to (NAME, INPUT, DROPDOWN, RADIO_BUTTON, CHECKBOX, DATE, ADDRESS, GUEST_CONTROL …). */
  controlType?: string;
  /** TEXT, NUMBER, DATE, ARRAY … — as Wix reports it. */
  inputType?: string;
  /** Predefined answers for dropdown / radio / checkbox controls; a value outside
   *  these is rejected with INVALID_FORM_RESPONSE. */
  options?: string[];
  /** True when the input takes several values (checkbox groups, guest names). */
  multi?: boolean;
}

interface RawFormControl {
  type?: string;
  deleted?: boolean;
  inputs?: { name: string; label?: string; mandatory?: boolean; type?: string; options?: string[]; array?: boolean }[];
}

/** Flattens a Wix registration form's controls into their inputs, dropping
 *  deleted controls. Shared by the single-event GET and the bulk query, which
 *  both return the same `form` shape. */
export function parseWixFormControls(controls: RawFormControl[] | undefined): WixEventFormInput[] {
  return (controls ?? [])
    .filter((c) => !c.deleted)
    .flatMap((c) =>
      (c.inputs ?? []).map((i) => ({
        name: i.name,
        label: i.label ?? '',
        mandatory: !!i.mandatory,
        controlType: c.type,
        inputType: i.type,
        options: i.options && i.options.length ? i.options : undefined,
        multi: !!i.array,
      }))
    );
}

/** The registration form a guest fills in for one event — every non-deleted
 *  input of its published form, flattened. Throws on a Wix error (callers
 *  decide whether that blocks anything). */
export async function fetchWixEventForm(creds: WixCredentials, eventId: string): Promise<WixEventFormInput[]> {
  const data = await wixFetch<{ form?: { controls?: RawFormControl[] } }>(
    creds,
    `/events/v1/events/${eventId}/form`,
    undefined,
    'GET'
  );
  return parseWixFormControls(data.form?.controls);
}

export interface WixCheckoutResult {
  orderNumber: string;
  status: string; // FREE | INITIATED | PAID | ...
  ticketsQuantity: number;
  /** What Wix says the order costs — compared against what Stripe charged so a
   *  mismatch (tax, a changed price) is noticed rather than silently absorbed. */
  totalPrice: { value: number; currency: string } | null;
}

/** Converts a reservation into an order. Confirmed live that
 *  `options.markAsPaid: true` does NOT reliably move a paid ticket straight
 *  to `PAID` (it stayed `INITIATED` against a real event) — despite that
 *  being the documented behavior — so this never relies on it. A free
 *  ticket type (subTotal 0) comes back `FREE`/confirmed immediately with no
 *  further action needed; a paid one comes back `INITIATED` and needs
 *  {@link confirmWixEventOrder} once payment actually clears. `silent: true`
 *  suppresses Wix's own guest confirmation email — we send our own. */
export async function checkoutWixEventOrder(
  creds: WixCredentials,
  params: { eventId: string; reservationId: string; guest: WixCheckoutGuest }
): Promise<WixCheckoutResult> {
  const data = await wixFetch<{
    order: {
      orderNumber: string;
      status: string;
      ticketsQuantity: number;
      totalPrice?: { value?: string; amount?: string; currency?: string };
    };
  }>(
    creds,
    '/events/v1/checkout',
    {
      eventId: params.eventId,
      reservationId: params.reservationId,
      buyer: {
        firstName: params.guest.firstName,
        lastName: params.guest.lastName,
        email: params.guest.email,
      },
      guests: Array.from({ length: Math.min(Math.max(params.guest.guestCount ?? 1, 1), 50) }, () => ({
        form: {
          inputValues: params.guest.formInputs ?? [
            { inputName: 'firstName', value: params.guest.firstName },
            { inputName: 'lastName', value: params.guest.lastName },
            { inputName: 'email', value: params.guest.email },
          ],
        },
      })),
      options: { silent: true },
    }
  );
  const total = data.order.totalPrice;
  const totalValue = Number(total?.value ?? total?.amount);
  return {
    orderNumber: data.order.orderNumber,
    status: data.order.status,
    ticketsQuantity: data.order.ticketsQuantity,
    totalPrice:
      total && Number.isFinite(totalValue) ? { value: totalValue, currency: total.currency ?? 'SGD' } : null,
  };
}

/** One issued ticket — what a parent presents at the door. */
export interface WixIssuedTicket {
  ticketNumber: string;
  /** The URL behind the ticket's QR code; Wix's check-in app scans it. */
  checkInUrl: string | null;
  pdfUrl: string | null;
  walletPassUrl: string | null;
}

export interface WixConfirmedOrder {
  orderNumber: string;
  status: string;
  tickets: WixIssuedTicket[];
  /** One PDF with every ticket in the order. */
  ticketsPdf: string | null;
}

interface RawWixTicket {
  ticketNumber: string;
  checkInUrl?: string;
  ticketPdfUrl?: string;
  walletPassUrl?: string;
  canceled?: boolean;
  checkIn?: { created?: string };
}

export function mapWixTickets(tickets: RawWixTicket[] | undefined): WixIssuedTicket[] {
  return (tickets ?? []).map((t) => ({
    ticketNumber: t.ticketNumber,
    checkInUrl: t.checkInUrl ?? null,
    pdfUrl: t.ticketPdfUrl ?? null,
    walletPassUrl: t.walletPassUrl ?? null,
  }));
}

/** Moves an INITIATED/PENDING/OFFLINE_PENDING order to PAID — the real
 *  "payment cleared" signal for a Wix-linked ticket, called only from the
 *  Stripe webhook/reconcile once Stripe itself confirms the charge. Throws
 *  {@link WixApiError} with status 428 (ORDER_ACTION_NOT_AVAILABLE) if the
 *  order's reservation already expired or was otherwise no longer
 *  confirmable — callers must treat that as the same "paid but Wix lost the
 *  hold" race Bookings already handles, not a hard failure. */
export async function confirmWixEventOrder(
  creds: WixCredentials,
  eventId: string,
  orderNumber: string
): Promise<WixConfirmedOrder> {
  const data = await wixFetch<{
    orders: { orderNumber: string; status: string; ticketsPdf?: string; tickets?: RawWixTicket[] }[];
  }>(creds, `/events/v1/events/${eventId}/orders/confirm`, { orderNumber: [orderNumber] });
  const order = data.orders[0];
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    tickets: mapWixTickets(order.tickets),
    ticketsPdf: order.ticketsPdf ?? null,
  };
}

/** An order as the vendor's Wix account currently holds it. */
export interface WixOrderSnapshot {
  orderNumber: string;
  eventId: string;
  /** FREE | PAID | PENDING | OFFLINE_PENDING | INITIATED | CANCELED | DECLINED | AUTHORIZED | VOIDED | PARTIALLY_PAID */
  status: string;
  email: string | null;
  created: string | null;
  ticketsQuantity: number;
  totalPrice: { value: number; currency: string } | null;
  archived: boolean;
  ticketsPdf: string | null;
  tickets: (WixIssuedTicket & { checkedInAt: string | null; canceled: boolean })[];
}

/** Orders for the given events (up to 100 ids per call), paged 400 at a time
 *  — the one place the vendor's own changes (cancel, refund, check-in, sales
 *  made directly in Wix) become visible, since webhooks need an installed Wix
 *  app and we hold only the vendor's API key. `searchPhrase` narrows to one
 *  buyer's email / name / order number. */
export async function fetchWixOrders(
  creds: WixCredentials,
  params: { eventIds: string[]; searchPhrase?: string; maxOrders?: number }
): Promise<WixOrderSnapshot[]> {
  interface RawOrder {
    orderNumber: string;
    eventId: string;
    status: string;
    email?: string;
    created?: string;
    ticketsQuantity?: number;
    totalPrice?: { value?: string; amount?: string; currency?: string };
    archived?: boolean;
    ticketsPdf?: string;
    tickets?: RawWixTicket[];
  }
  const PAGE = 400;
  const cap = params.maxOrders ?? 2000;
  const out: WixOrderSnapshot[] = [];
  for (let offset = 0; offset < cap; offset += PAGE) {
    const qs = new URLSearchParams();
    for (const id of params.eventIds) qs.append('eventId', id);
    for (const f of ['DETAILS', 'TICKETS']) qs.append('fieldset', f);
    qs.set('limit', String(PAGE));
    qs.set('offset', String(offset));
    qs.set('sort', 'created:asc');
    if (params.searchPhrase) qs.set('searchPhrase', params.searchPhrase);
    const data = await wixFetch<{ orders?: RawOrder[] }>(creds, `/events/v1/orders?${qs.toString()}`, undefined, 'GET');
    const page = data.orders ?? [];
    for (const o of page) {
      const value = Number(o.totalPrice?.value ?? o.totalPrice?.amount);
      out.push({
        orderNumber: o.orderNumber,
        eventId: o.eventId,
        status: o.status,
        email: o.email ?? null,
        created: o.created ?? null,
        ticketsQuantity: o.ticketsQuantity ?? 0,
        totalPrice: Number.isFinite(value) ? { value, currency: o.totalPrice?.currency ?? 'SGD' } : null,
        archived: !!o.archived,
        ticketsPdf: o.ticketsPdf ?? null,
        tickets: (o.tickets ?? []).map((t) => ({
          ...mapWixTickets([t])[0],
          checkedInAt: t.checkIn?.created ?? null,
          canceled: !!t.canceled,
        })),
      });
    }
    if (page.length < PAGE) break;
  }
  return out;
}

/** Wix's own application error code from a failed call (`INVALID_FORM_RESPONSE`,
 *  `RSVPS_CLOSED`, `GUEST_LIMIT_EXCEEDED` …), or null. */
export function wixApplicationErrorCode(e: unknown): string | null {
  if (!(e instanceof WixApiError)) return null;
  try {
    return (JSON.parse(e.body)?.details?.applicationError?.code as string | undefined) ?? null;
  } catch {
    return null;
  }
}

export interface WixRsvpResult {
  rsvpId: string;
  /** YES | NO | WAITLIST */
  status: string;
}

/**
 * Creates an RSVP on a Wix RSVP-type event (free, no tickets). Always asks for
 * YES: Wix events have no BabyBrain waitlist (00107), so a full event is
 * refused by the caller rather than silently parked on Wix's own waitlist.
 * `guestCount` / `guestNames` are only valid when the form has a guests control.
 */
export async function createWixRsvp(
  creds: WixCredentials,
  params: {
    eventId: string;
    firstName: string;
    lastName: string;
    email: string;
    inputValues: { inputName: string; value?: string; values?: string[] }[];
    guestCount: number;
    guestNames: string[];
  }
): Promise<WixRsvpResult> {
  const data = await wixFetch<{ rsvp: { id: string; status: string } }>(creds, '/events/v2/rsvps', {
    rsvp: {
      eventId: params.eventId,
      firstName: params.firstName,
      lastName: params.lastName,
      email: params.email,
      status: 'YES',
      form: { inputValues: params.inputValues },
      ...(params.guestCount > 0
        ? { additionalGuestDetails: { guestCount: params.guestCount, guestNames: params.guestNames } }
        : {}),
      // BabyBrain confirms the booking itself; Wix's own email would come from the organiser's domain.
      disableNotifications: true,
    },
  });
  return { rsvpId: data.rsvp.id, status: data.rsvp.status };
}

/** RSVPs on the given events (page of 100) — used to notice a vendor removing or
 *  changing one in Wix. Throws on a Wix error (an API key without the RSVP scope
 *  is the usual one); callers treat that as "can't tell", never as "gone". */
export async function fetchWixRsvps(
  creds: WixCredentials,
  eventIds: string[]
): Promise<{ id: string; eventId: string; status: string }[]> {
  const out: { id: string; eventId: string; status: string }[] = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const data = await wixFetch<{ rsvps?: { id: string; eventId: string; status: string }[] }>(creds, '/events/v2/rsvps/query', {
      query: { filter: { eventId: { $in: eventIds } }, paging: { limit: 100, offset } },
    });
    const page = data.rsvps ?? [];
    out.push(...page.map((r) => ({ id: r.id, eventId: r.eventId, status: r.status })));
    if (page.length < 100) break;
  }
  return out;
}

/** The link (and password) an attendee of an ONLINE Wix event uses to join. It is
 *  per guest on Wix, so it is read on demand rather than stored. */
export async function fetchWixOnlineLogin(
  creds: WixCredentials,
  key: { orderNumber: string } | { rsvpId: string }
): Promise<{ link: string; password: string | null } | null> {
  const filter = 'orderNumber' in key ? { orderNumber: key.orderNumber } : { rsvpId: key.rsvpId };
  const data = await wixFetch<{
    guests?: { guestDetails?: { onlineConferencingLogin?: { link?: string; password?: string } } }[];
  }>(creds, '/events/v2/guests/query', { query: { filter, cursorPaging: { limit: 20 } }, fields: ['GUEST_DETAILS'] });
  for (const g of data.guests ?? []) {
    const login = g.guestDetails?.onlineConferencingLogin;
    if (login?.link) return { link: login.link, password: login.password ?? null };
  }
  return null;
}
