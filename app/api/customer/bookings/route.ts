import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAuthedContext } from '@/lib/api-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { activityTrialPrices, sessionPrices } from '@/lib/session-price';

type Admin = ReturnType<typeof createAdminClient>;

/** Which of these bookings are on a term session (00256), and how they were
 *  booked. Term bookings pay through the term and can't be moved online
 *  (00263). The column is newer than the generated types. */
async function termKindsFor(admin: Admin, ids: string[]) {
  const kinds = new Map<string, string>();
  /** Enrolment sessions (kind 'term') of a term that has started: a parent can't cancel these online (00278). */
  const started = new Set<string>();
  if (!ids.length) return { kinds, started };
  const db = admin as unknown as SupabaseClient;
  const { data } = await db
    .from('bookings')
    .select('id, term_booking_kind, session_id')
    .in('id', ids)
    .not('term_booking_kind', 'is', null);
  const rows = (data ?? []) as { id: string; term_booking_kind: string; session_id: string }[];
  for (const r of rows) kinds.set(r.id, r.term_booking_kind);
  const enrolment = rows.filter((r) => r.term_booking_kind === 'term');
  if (enrolment.length) {
    // The function is newer than the generated types, and absent until 00278 is applied: then nothing
    // is marked started and the database guard (also 00278) is absent too, so the two always agree.
    const { data: ses, error } = await db.rpc('term_sessions_started', { p_session_ids: [...new Set(enrolment.map((r) => r.session_id))] });
    if (!error) {
      const live = new Set(((ses ?? []) as { session_id: string }[]).map((x) => x.session_id));
      for (const r of enrolment) if (live.has(r.session_id)) started.add(r.id);
    }
  }
  return { kinds, started };
}

/** Was this booking paid for entirely with make-up credit? Either it was made by redeeming a one-booking
 *  token before make-up credit (00276), whose redeemed_booking_id is cleared when the booking is cancelled
 *  (00081), or credit covered the whole seat (bookings.paid_by_credit). Every row needs this — an active
 *  booking can be paid_with "token" same as a cancelled one can. */
async function redeemedTokensFor(admin: Admin, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const [{ data }, { data: byCredit }] = await Promise.all([
    admin.from('make_up_tokens').select('redeemed_booking_id').in('redeemed_booking_id', ids),
    admin.from('bookings').select('id').in('id', ids).eq('paid_by_credit', true),
  ]);
  return new Set([
    ...(data ?? []).map((t) => t.redeemed_booking_id).filter((id): id is string => !!id),
    ...(byCredit ?? []).map((b) => b.id),
  ]);
}

/** For a cancelled booking, did an auto make-up token get minted to
 *  compensate it? (00080) Only cancelled bookings ever carry a
 *  `compensation` value, and cancelled bookings only ever live in the
 *  `history` scope — an active-scope caller never needs this lookup. */
async function autoCompensatedFor(admin: Admin, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const { data } = await admin
    .from('make_up_tokens')
    .select('origin_booking_id')
    .in('origin_booking_id', ids)
    .eq('auto_issued', true);
  return new Set((data ?? []).map((t) => t.origin_booking_id).filter((id): id is string => !!id));
}

/** Extra people paid for on each booking (00273), keyed by the booking row they hang off. Loose
 *  client: the table is newer than the generated database types. */
async function addonsFor(admin: Admin, ids: string[]) {
  const out = new Map<string, Array<{ id: string; name: string; quantity: number; unit_price_cents: number; person_names: string[]; person_ages: Array<number | null>; kind: 'companion' | 'additional' }>>();
  if (!ids.length) return out;
  const { data } = await (admin as unknown as { from: (t: string) => { select: (c: string) => { in: (c: string, v: string[]) => { eq: (c: string, v: string) => PromiseLike<{ data: unknown }> } } } })
    .from('booking_addons')
    .select('id, booking_id, name, quantity, unit_price_cents, person_names, person_ages, kind')
    .in('booking_id', ids)
    .eq('payment_status', 'paid');
  for (const r of (data ?? []) as Array<{ id: string; booking_id: string; name: string; quantity: number; unit_price_cents: number; person_names: string[]; person_ages: Array<number | null>; kind: string | null }>) {
    const list = out.get(r.booking_id) ?? [];
    list.push({ id: r.id, name: r.name, quantity: r.quantity, unit_price_cents: r.unit_price_cents, person_names: r.person_names, person_ages: r.person_ages ?? [], kind: r.kind === 'companion' ? 'companion' : 'additional' });
    out.set(r.booking_id, list);
  }
  return out;
}

/** Which of these activities include a free companion (00273), so "My bookings" can offer to edit
 *  them. Read apart from BOOKING_COLUMNS so a database without the migration just yields none. */
async function companionActivities(admin: Admin, activityIds: string[]) {
  const out = new Map<string, { count: number; type: 'adult' | 'child' }>();
  if (!activityIds.length) return out;
  const { data, error } = await (admin as unknown as { from: (t: string) => { select: (c: string) => { in: (c: string, v: string[]) => { eq: (c: string, v: boolean) => PromiseLike<{ data: unknown; error: unknown }> } } } })
    .from('activities')
    .select('id, companion_count, companion_type')
    .in('id', activityIds)
    .eq('companion_enabled', true);
  if (error) return out;
  for (const r of (data ?? []) as Array<{ id: string; companion_count: number | null; companion_type: string | null }>) {
    out.set(r.id, { count: r.companion_count ?? 1, type: r.companion_type === 'child' ? 'child' : 'adult' });
  }
  return out;
}

/** Which of these activities take paid extra people right now (00273): the vendor's switch is on AND at
 *  least one price is active, the same two conditions the booking page and prepareAddonRows apply. Drives
 *  "Add a person" in "My bookings". Fails closed: on any error the button is simply not offered. */
async function additionalPeopleActivities(admin: Admin, activityIds: string[]) {
  if (!activityIds.length) return new Set<string>();
  const { data, error } = await (admin as unknown as SupabaseClient)
    .from('activities')
    .select('id, activity_addons!inner(id)')
    .in('id', activityIds)
    .eq('allow_additional_people', true)
    .eq('activity_addons.active', true);
  if (error) {
    console.error('[customer/bookings] additional-people lookup failed', error.message);
    return new Set<string>();
  }
  return new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id));
}

/** The ticket each seat of a Wix Events order holds (number + permanent QR
 *  target), keyed by booking id. A seat is one `bookings` row per ticket, and
 *  neither side can address the other individually, so they pair by sorted
 *  order — the same rule the reconcile job uses for check-ins. */
async function eventTicketsFor(
  admin: Admin,
  userId: string,
  rows: Array<{ id: string; wix_booking_id: string | null; wix_ticket_type_id: string | null }>
) {
  const out = new Map<string, { orderId: string; ticketNumber: string; checkInUrl: string | null }>();
  const orderNumbers = [...new Set(rows.filter((r) => r.wix_ticket_type_id && r.wix_booking_id).map((r) => r.wix_booking_id as string))];
  if (!orderNumbers.length) return out;
  const { data: orders } = await admin
    .from('event_ticket_orders')
    .select('id, wix_order_number, tickets')
    .eq('user_id', userId)
    .in('wix_order_number', orderNumbers);
  for (const order of orders ?? []) {
    const tickets = [...(order.tickets ?? [])].sort((a, b) => a.ticketNumber.localeCompare(b.ticketNumber));
    const seatIds = rows.filter((r) => r.wix_booking_id === order.wix_order_number).map((r) => r.id).sort();
    // Usually one place per ticket. A day-by-day package ticket (a "3 Day Package") covers several places,
    // one per day, so places per ticket = places / tickets.
    const perTicket = tickets.length ? Math.max(1, Math.round(seatIds.length / tickets.length)) : 1;
    seatIds.forEach((seatId, i) => {
      const t = tickets[Math.min(Math.floor(i / perTicket), tickets.length - 1)];
      if (t) out.set(seatId, { orderId: order.id, ticketNumber: t.ticketNumber, checkInUrl: t.checkInUrl });
    });
  }
  return out;
}

/** For a Wix Events seat: which order / RSVP it belongs to and whether the event is
 *  online (its join link is fetched on demand, per guest, from /api/wix/events/ticket). */
async function eventAccessFor(
  admin: Admin,
  userId: string,
  rows: Array<{
    id: string;
    wix_booking_id: string | null;
    wix_ticket_type_id: string | null;
    activity_sessions: { wix_event_id: string | null } | null;
  }>
) {
  const out = new Map<string, { orderId: string | null; rsvpId: string | null; online: boolean }>();
  const eventRows = rows.filter((r) => r.wix_booking_id && r.activity_sessions?.wix_event_id);
  if (!eventRows.length) return out;

  const ticketNumbers = [...new Set(eventRows.filter((r) => r.wix_ticket_type_id).map((r) => r.wix_booking_id as string))];
  const rsvpIds = [...new Set(eventRows.filter((r) => !r.wix_ticket_type_id).map((r) => r.wix_booking_id as string))];
  const localEventIds = [...new Set(eventRows.map((r) => r.activity_sessions!.wix_event_id as string))];
  const [{ data: orders }, { data: rsvps }, { data: events }] = await Promise.all([
    ticketNumbers.length
      ? admin.from('event_ticket_orders').select('id, wix_order_number').eq('user_id', userId).in('wix_order_number', ticketNumbers)
      : Promise.resolve({ data: [] as { id: string; wix_order_number: string | null }[] }),
    rsvpIds.length
      ? admin.from('event_rsvps').select('id, wix_rsvp_id').eq('user_id', userId).in('wix_rsvp_id', rsvpIds)
      : Promise.resolve({ data: [] as { id: string; wix_rsvp_id: string | null }[] }),
    admin.from('wix_events').select('id, location_type').in('id', localEventIds),
  ]);
  const orderByNumber = new Map((orders ?? []).map((o) => [o.wix_order_number, o.id]));
  const rsvpByWixId = new Map((rsvps ?? []).map((r) => [r.wix_rsvp_id, r.id]));
  const onlineEvents = new Set((events ?? []).filter((e) => e.location_type === 'ONLINE').map((e) => e.id));
  for (const r of eventRows) {
    out.set(r.id, {
      orderId: r.wix_ticket_type_id ? orderByNumber.get(r.wix_booking_id) ?? null : null,
      rsvpId: r.wix_ticket_type_id ? null : rsvpByWixId.get(r.wix_booking_id) ?? null,
      online: onlineEvents.has(r.activity_sessions!.wix_event_id as string),
    });
  }
  return out;
}

/** Which of the caller's *waitlisted* bookings have a seat free for them right
 *  now. A freed seat is offered to everyone waiting and the first to book
 *  takes it (00197/00217), so queue position plays no part here: it used to
 *  mark only the first N in the queue, so only one parent's card ever showed
 *  "Book now" although every one of them got the email.
 *
 *  - `claimable`: a paid class. "Book now" pays for the existing waitlist row;
 *    claim_waitlist_seats holds the seat under the session lock first, so two
 *    parents can never both pay for it.
 *  - `openFree`: a free class. "Book now" opens the booking page for that
 *    session, the same link as the "spot available" email.
 *
 *  A term session (00256) is priced by its term: a trial or single place is
 *  claimable at the term's trial / single price (paid through
 *  /api/terms/checkout), and only once one of the slot's single places is
 *  free (00259). A package or make-up place is booked with a credit, so it
 *  gets the booking-page link instead. `termKinds` tells the card which.
 *
 *  Fully derived, so both vanish the instant the seat fills. */
async function claimableSeats(admin: Admin, rows: Array<{ status: string; session_id: string | null }>) {
  const claimable = new Set<string>();
  const openFree = new Set<string>();
  const invited = new Set<string>();
  const termKinds = new Map<string, string>();
  const wlSessionIds = [
    ...new Set(rows.filter((r) => r.status === 'waitlisted').map((r) => r.session_id).filter(Boolean)),
  ] as string[];
  if (!wlSessionIds.length) return { claimable, openFree, invited, termKinds };

  const [{ data: sess }, { data: sessBookings }] = await Promise.all([
    admin
      .from('activity_sessions')
      .select('id, capacity, price, wix_slot_key, wix_remaining_capacity, activities(price)')
      .in('id', wlSessionIds),
    admin
      .from('bookings')
      .select('id, session_id, status, payment_status, package_purchase_id, waitlist_pay_invited, booking_group_id')
      .in('session_id', wlSessionIds),
  ]);
  const wlBookingIds = (sessBookings ?? [])
    .filter((b) => b.status === 'waitlisted')
    .map((b) => b.id);
  let redeemedWl = new Set<string>();
  if (wlBookingIds.length) {
    const { data: rt } = await admin
      .from('make_up_tokens')
      .select('redeemed_booking_id')
      .eq('status', 'redeemed')
      .in('redeemed_booking_id', wlBookingIds);
    redeemedWl = new Set((rt ?? []).map((t) => t.redeemed_booking_id).filter((id): id is string => !!id));
  }
  const isSettled = (b: { id: string; payment_status: string | null; package_purchase_id: string | null }) =>
    b.payment_status === 'paid' || b.package_purchase_id != null || redeemedWl.has(b.id);

  // Term sessions among them, with their term's prices and single places. The
  // term columns are newer than the generated Database types, so these reads
  // go through an untyped client.
  const db = admin as unknown as SupabaseClient;
  type TermSession = {
    id: string;
    term_slot_id: string | null;
    term_slots: { single_cap: number | null; terms: { single_price_cents: number; trial_price_cents: number } | null } | null;
  };
  const { data: termSess } = await db
    .from('activity_sessions')
    .select('id, term_slot_id, term_slots(single_cap, terms(single_price_cents, trial_price_cents))')
    .in('id', wlSessionIds)
    .not('term_slot_id', 'is', null);
  const termBySession = new Map(((termSess ?? []) as unknown as TermSession[]).map((t) => [t.id, t]));
  const kindById = new Map<string, string | null>();
  if (termBySession.size) {
    const { data: kinds } = await db
      .from('bookings')
      .select('id, term_booking_kind')
      .in('session_id', [...termBySession.keys()]);
    for (const k of (kinds ?? []) as { id: string; term_booking_kind: string | null }[]) {
      kindById.set(k.id, k.term_booking_kind);
    }
  }

  // session_price() (00258), not session ?? activity: a weekday price applies here too.
  const [prices, trialPrices] = await Promise.all([
    sessionPrices(admin, (sess ?? []).map((x) => x.id)),
    // Waiting for a trial the activity offers (00298): claimed at its trial price, which can be free.
    activityTrialPrices(admin, wlBookingIds).catch(() => new Map<string, number>()),
  ]);
  for (const s of sess ?? []) {
    const onSession = (sessBookings ?? []).filter((b) => b.session_id === s.id);
    const wl = onSession.filter((b) => b.status === 'waitlisted');
    const term = termBySession.get(s.id);
    if (term) {
      // A term session: a seat and, for a trial or single place, one of the
      // slot's single places. Same whole-party rule as below.
      const takenRows = onSession.filter((b) => b.status === 'confirmed' || b.status === 'pending');
      const free = s.capacity == null ? Number.POSITIVE_INFINITY : s.capacity - takenRows.length;
      const cap = term.term_slots?.single_cap ?? null;
      const singlesTaken = takenRows.filter((b) => ['single', 'trial'].includes(kindById.get(b.id) ?? '')).length;
      const singleFree = cap == null ? Number.POSITIVE_INFINITY : cap - singlesTaken;
      for (const b of wl) {
        const kind = kindById.get(b.id) ?? null;
        if (kind) termKinds.set(b.id, kind);
        if (isSettled(b)) continue;
        if (kind !== 'single' && kind !== 'trial') {
          if (free > 0) openFree.add(b.id);
          continue;
        }
        if (b.waitlist_pay_invited) {
          claimable.add(b.id);
          continue;
        }
        const group = b.booking_group_id ? onSession.filter((x) => x.booking_group_id === b.booking_group_id) : [];
        const live = group.filter((x) => x.status !== 'cancelled');
        const wholePartyWaiting = live.length > 1 && live.every((x) => x.status === 'waitlisted');
        const needed = wholePartyWaiting ? live.filter((x) => x.payment_status !== 'paid').length : 1;
        if (free >= needed && singleFree >= needed) claimable.add(b.id);
      }
      continue;
    }
    const sessionCost = Number(prices.get(s.id) ?? 0);
    const localTaken = onSession.filter((b) => b.status === 'confirmed' || b.status === 'pending').length;
    // A Wix class can also be booked on Wix's own site, which only Wix's seat
    // count knows about: take the fuller of the two, as the vendor portal does
    // (lib/wixCapacity.ts, 00108), so nobody is offered a seat Wix has filled.
    const wixTaken = s.wix_slot_key && s.wix_remaining_capacity != null && s.capacity != null
      ? Math.max(0, s.capacity - s.wix_remaining_capacity)
      : 0;
    const taken = Math.max(localTaken, wixTaken);
    const free = s.capacity == null ? Number.POSITIVE_INFINITY : s.capacity - taken;

    // Free (the class, or this place as a trial): nothing to pay, so the parent
    // books it fresh from the booking page, which clears their own waitlist
    // entry (00197).
    const paidWl: typeof wl = [];
    for (const b of wl) {
      if ((trialPrices.get(b.id) ?? sessionCost) > 0) paidWl.push(b);
      else if (free > 0 && !isSettled(b)) openFree.add(b.id);
    }

    // A vendor who used "Promote" on an unpaid booking has offered the seat
    // explicitly — show "Pay now" even if the class is at capacity.
    for (const b of paidWl) {
      if (b.waitlist_pay_invited && !isSettled(b)) claimable.add(b.id);
    }
    if (free <= 0) continue;

    for (const b of paidWl) {
      if (isSettled(b)) continue;
      // A party whose every place is waitlisted is claimed in one go (the card
      // sends its group id), so offer it only when all of its places fit — a
      // "Book now" that can only fail would be worse than none. A party with
      // some places already in pays for one waitlisted place at a time.
      const group = b.booking_group_id ? onSession.filter((x) => x.booking_group_id === b.booking_group_id) : [];
      const live = group.filter((x) => x.status !== 'cancelled');
      const wholePartyWaiting = live.length > 1 && live.every((x) => x.status === 'waitlisted');
      const needed = wholePartyWaiting ? live.filter((x) => x.payment_status !== 'paid').length : 1;
      if (free >= needed) claimable.add(b.id);
    }
  }
  for (const b of sessBookings ?? []) if (b.waitlist_pay_invited) invited.add(b.id);
  return { claimable, openFree, invited, termKinds };
}

const BOOKING_COLUMNS =
  'id, status, created_at, child_id, guest_name, booking_group_id, package_purchase_id, payment_status, amount, cancel_refund_mode, session_id, wix_booking_id, wix_ticket_type_id, children(name), activity_sessions(wix_event_id, is_trial, starts_at, ends_at, activity_id, teacher_name, studio, allow_cancellation, allow_rescheduling, cancellation_cutoff_hours, cancellation_refund_mode, reschedule_cutoff_hours, provider_locations(name, address), activities(title, slug, image_urls, address, allow_cancellation, allow_rescheduling, cancellation_cutoff_hours, cancellation_refund_mode, reschedule_cutoff_hours, wix_removed_at, wix_missing_since, wix_service_type, wix_service_id))';

// A booking whose session started this long ago is treated as settled
// history rather than something that still needs a fresh read every visit —
// generous enough to comfortably cover a still-running multi-week course
// (whose *first* session can be well in the past while the course itself
// isn't over), so this is purely a caching boundary, not the exact
// upcoming-vs-past line the frontend itself draws per booking (that still
// happens client-side, against the merged result of both scopes — see
// ProfilePage's isPast/isUpcoming, which are course-aware in a way a single
// SQL cutoff can't cheaply be).
const ACTIVE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** cancelled or pending/waitlisted are never "settled" — cancelled because
 *  the My Bookings tab keeps showing it (however old) alongside upcoming
 *  ones, pending/waitlisted because they're mid-flight and need to stay
 *  fresh regardless of how old the session date is. Everything else
 *  (confirmed) is settled once its session is more than ACTIVE_WINDOW_MS in
 *  the past. */
function isActive(r: { status: string; startsAt: string | null }, boundaryMs: number): boolean {
  if (r.status === 'cancelled') return false;
  if (r.status !== 'confirmed') return true;
  return !r.startsAt || new Date(r.startsAt).getTime() >= boundaryMs;
}

/**
 * The signed-in parent's own booking history, split into two independently
 * cacheable scopes (`?scope=active|history`).
 *
 * This used to be one unbounded query over a parent's *entire* booking
 * history plus two more full-history lookups chained after it — for a
 * long-time family that's a lot of rows re-joined and re-shipped on every
 * single visit, even though a cancelled or long-past booking never changes
 * again. The frontend fetches `active` fresh every time and caches `history`
 * far longer (lib/sessionCache.ts) than the rest of this page's reads, since
 * redoing that whole join buys nothing when the answer can't have changed.
 *
 * The direct client-side query this replaces relied on RLS's "published
 * activities are public" policy, which has no exception for a parent looking
 * at their own past booking — so once a vendor removes/unpublishes an
 * activity, the nested activities/activity_sessions join silently came back
 * null and My Bookings fell back to a bare "Class" placeholder with no date.
 *
 * This route runs the equivalent of "select own bookings" (bookings.user_id
 * = the caller) through the service role instead, so the join isn't subject
 * to the activities/activity_sessions publish-gated policies at all.
 */
export async function GET(request: Request) {
  const { user } = await getAuthedContext(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const scope = new URL(request.url).searchParams.get('scope');
  if (scope !== 'active' && scope !== 'history') {
    return NextResponse.json({ error: 'scope must be "active" or "history"' }, { status: 400 });
  }

  const admin = createAdminClient();

  // A lightweight pass to classify every booking without paying for the big
  // multi-table join on rows this request doesn't even want — then the real
  // select below only ever touches the ids that matched.
  const { data: classifyRows, error: classifyError } = await admin
    .from('bookings')
    .select('id, status, activity_sessions(starts_at)')
    .eq('user_id', user.id);
  if (classifyError) return NextResponse.json({ error: classifyError.message }, { status: 500 });

  const boundaryMs = Date.now() - ACTIVE_WINDOW_MS;
  const matchingIds = (classifyRows ?? [])
    .filter((r) => {
      const active = isActive({ status: r.status, startsAt: r.activity_sessions?.starts_at ?? null }, boundaryMs);
      return scope === 'active' ? active : !active;
    })
    .map((r) => r.id);

  if (!matchingIds.length) return NextResponse.json({ bookings: [] });

  const { data, error } = await admin
    .from('bookings')
    .select(BOOKING_COLUMNS)
    .in('id', matchingIds)
    .order('created_at', { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  /* Most recently booked first, so a class the parent just booked is at the
     top of the list rather than buried under earlier-dated ones. Class start
     time is the tiebreak (later session first) for two bookings made at the
     same moment. Sorted here rather than in the query: activity_sessions is a
     to-one embed, and PostgREST's `referencedTable` ordering sorts the
     embedded rows, not the bookings that carry them. */
  const rows = (data ?? []).slice().sort((a, b) => {
    const c = String(b.created_at).localeCompare(String(a.created_at));
    if (c !== 0) return c;
    const at = (a as { activity_sessions?: { starts_at?: string } }).activity_sessions?.starts_at ?? '';
    const bt = (b as { activity_sessions?: { starts_at?: string } }).activity_sessions?.starts_at ?? '';
    return at < bt ? 1 : at > bt ? -1 : 0;
  });
  const allIds = rows.map((r) => r.id);
  const activityIds = [...new Set(rows.map((r) => r.activity_sessions?.activity_id).filter((id): id is string => !!id))];

  // These read completely disjoint tables and never touch each other's
  // results, so they run together rather than one after the other. Which
  // ones are even needed depends on the scope: `autoCompensated` only ever
  // labels a cancelled booking (history-only), `claimableSeats` only ever
  // matches a waitlisted one (active-only, isActive above always keeps
  // waitlisted rows out of history) — running either for the scope that
  // can't use it would just be a wasted round trip.
  const [redeemedByToken, autoCompensated, { claimable, openFree, invited, termKinds }, eventTickets, eventAccess, bookingTerm, addonsByBooking, companionByActivity, addPeopleActivities, activityTrials] = await Promise.all([
    redeemedTokensFor(admin, allIds),
    scope === 'history' ? autoCompensatedFor(admin, allIds) : Promise.resolve(new Set<string>()),
    scope === 'active'
      ? claimableSeats(admin, rows)
      : Promise.resolve({ claimable: new Set<string>(), openFree: new Set<string>(), invited: new Set<string>(), termKinds: new Map<string, string>() }),
    eventTicketsFor(admin, user.id, rows),
    eventAccessFor(admin, user.id, rows),
    termKindsFor(admin, allIds),
    addonsFor(admin, allIds),
    companionActivities(admin, activityIds),
    // Only an upcoming booking can take extra people, so history never needs this.
    scope === 'active' ? additionalPeopleActivities(admin, activityIds) : Promise.resolve(new Set<string>()),
    // A failed lookup must not take the whole list down.
    activityTrialPrices(admin, allIds).catch(() => new Map<string, number>()),
  ]);

  const bookings = rows.map((r) => {
    // A session-level policy override (migration 00133) wins over the
    // activity's default; null on the session means "inherit". Folded into
    // the returned `activities` object so the frontend's existing
    // act.allow_cancellation-style reads stay correct without change.
    const sess = r.activity_sessions;
    const act = sess?.activities;
    const effectiveActivity =
      act && sess
        ? {
            ...act,
            allow_cancellation: sess.allow_cancellation ?? act.allow_cancellation,
            allow_rescheduling: sess.allow_rescheduling ?? act.allow_rescheduling,
            cancellation_cutoff_hours: sess.cancellation_cutoff_hours ?? act.cancellation_cutoff_hours,
            reschedule_cutoff_hours: sess.reschedule_cutoff_hours ?? act.reschedule_cutoff_hours,
            cancellation_refund_mode: sess.cancellation_refund_mode ?? act.cancellation_refund_mode,
          }
        : act;

    // The refund decision for this booking: what it was cancelled with, else
    // the class default, else the historical 'refund'. Drives both the
    // pre-cancel heads-up and the permanent line on a cancelled card.
    const refundMode: 'refund' | 'none' =
      (r.cancel_refund_mode as 'refund' | 'none' | null) ??
      ((effectiveActivity?.cancellation_refund_mode as 'refund' | 'none' | undefined) ??
        'refund');
    // A trial the activity offers on an ordinary date (00298) has nothing to do with a term: it pays through
    // /api/bookings/checkout like any other seat, so it must not read as a term booking.
    const activityTrial = activityTrials.has(r.id);
    const termKind = activityTrial ? null : bookingTerm.kinds.get(r.id) ?? termKinds.get(r.id) ?? null;
    // A trial: that, a term's trial seat, or a session the vendor marked as a trial (00292).
    const isTrial = activityTrial || termKind === 'trial' || (termKind === null && sess?.is_trial === true);
    // One nothing was paid for (a free trial): a refund policy has nothing to act on, so the card must not
    // talk about one. Paid with no amount on record is not this: it is made good at the session's price.
    const unpaidTrial =
      isTrial &&
      !r.package_purchase_id &&
      !redeemedByToken.has(r.id) &&
      (r.payment_status === 'none' || (r.payment_status === 'paid' && r.amount != null && Number(r.amount) === 0));
    return {
      ...r,
      activity_sessions: sess ? { ...sess, activities: effectiveActivity } : sess,
      // What paid for this booking — drives the cancel-confirm heads-up.
      paid_with: redeemedByToken.has(r.id)
        ? 'token'
        : r.package_purchase_id
          ? 'credit'
          : r.payment_status === 'paid'
            ? 'cash'
            : 'free',
      // What this class gives back on cancellation.
      refund_mode: refundMode,
      // Wix Events: the ticket this seat holds (what's scanned at the door).
      event_ticket: eventTickets.get(r.id) ?? null,
      // Wix Events: which order / RSVP this seat is, and whether the event is online.
      event_access: eventAccess.get(r.id) ?? null,
      // Extra people paid for on this booking (00273); sits on the lead seat of a party.
      addons: addonsByBooking.get(r.id) ?? [],
      // The free companion this class includes with each ticket, or null (00273).
      companion: (sess?.activity_id && companionByActivity.get(sess.activity_id)) || null,
      // Whether the vendor takes paid extra people on this class: shows "Add a person".
      can_add_people: !!sess?.activity_id && addPeopleActivities.has(sess.activity_id),
      // A waitlisted booking with a seat waiting for it — show "Book now".
      can_claim: claimable.has(r.id),
      // The provider kept this place for them (a promoted or vendor-added place): not a race with the waitlist.
      pay_invited: claimable.has(r.id) && invited.has(r.id),
      // The same on a free class, where "Book now" opens the booking page.
      spot_open: openFree.has(r.id),
      // A waitlist place on a term session (00259): how it was booked, so the
      // card pays through the term and opens the booking page in that mode.
      term_kind: termKind,
      // Rescheduling a trial only offers other trial dates (00296).
      is_trial: isTrial,
      // Its booking-page link has to keep the trial chosen (00298).
      activity_trial: activityTrial,
      unpaid_trial: unpaidTrial,
      // An enrolment session of a term that has begun: the family asks the provider to cancel it (00278).
      term_started: bookingTerm.started.has(r.id),
      // How a cancelled booking was made good (00080/00081) — the permanent
      // line on the card. 'none' when the provider withheld a refund, so the
      // card doesn't imply a credit came back off a lingering
      // package_purchase_id.
      compensation:
        r.status !== 'cancelled' || (unpaidTrial && !autoCompensated.has(r.id))
          ? null
          : refundMode === 'none'
            ? 'none'
            : autoCompensated.has(r.id)
              ? 'token'
              : r.package_purchase_id
                ? 'credit'
                : null,
    };
  });

  return NextResponse.json({ bookings });
}
