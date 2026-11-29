import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getStripe, ONE_OFF_PAYMENT_METHODS } from '@/lib/stripe';
import { getAuthedContext } from '@/lib/api-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { appOrigin } from '@/lib/cors';
import { sgDateTime } from '@/lib/format';
import { computeSplit, getTerms } from '@/lib/commercials';
import { confirmPaidBookingSeats } from '@/lib/confirm-paid-booking-seats';
import { MAX_TERM_CHECKOUT_SEATS, termSeatMetadata } from '@/lib/term-checkout-seats';

/**
 * Parent pays for a term enrolment, a trial class or a single class of a term
 * (migration 00243).
 *
 * The seats already exist: enrol_in_term() / book_term_class() created them as
 * ordinary `pending` bookings sharing a booking_group_id. This route prices them
 * from the term — never from the client — stamps the amount on each seat, and
 * sends the parent through the same Stripe Checkout the single-class flow uses
 * (metadata kind 'booking'), so the webhook, reconcile, earnings ledger and the
 * pending-seat clean-up all work unchanged.
 *
 *   term   the enrolment's quoted price (after any mid-term reduction), split
 *          across its seats
 *   trial  the term's trial price per seat
 *   single the term's single-class price per seat
 *
 * A trial or single seat on the waitlist is paid for here too ("Pay now" once
 * its seat has come free, 00259): it is held first, at the term's price.
 *
 * A term enrolment can be paid partly or wholly with the family's credit with this
 * vendor (migration 00274): body `use_credit: true` sets credit aside for this checkout
 * (term_credit_hold), the card is charged only the rest, and the credit is spent when the
 * seats are confirmed (term_credit_settle, from the webhook / reconcile / the free path).
 *
 * Body: { group_id: string, use_credit?: boolean } or { booking_id: string } (one waitlist place)
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { group_id?: string; booking_id?: string; use_credit?: boolean };
  const { user } = await getAuthedContext(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  if (!body.group_id && !body.booking_id) {
    return NextResponse.json({ error: 'group_id or booking_id is required' }, { status: 400 });
  }

  // The term columns are newer than the generated Database types, so these
  // reads go through an untyped client.
  const admin = createAdminClient();
  const db = admin as unknown as SupabaseClient;

  const seatQuery = db
    .from('bookings')
    .select('id, user_id, session_id, status, payment_status, term_booking_kind, term_enrolment_id, booking_group_id');
  const { data: seats } = body.group_id
    ? await seatQuery.eq('booking_group_id', body.group_id)
    : await seatQuery.eq('id', body.booking_id as string);

  if (!seats || seats.length === 0 || seats.some((s) => s.user_id !== user.id)) {
    return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  }
  if (seats.every((s) => s.payment_status === 'paid')) {
    return NextResponse.json({ error: 'Already paid' }, { status: 409 });
  }
  if (seats.every((s) => s.status === 'cancelled')) {
    return NextResponse.json({ error: 'This booking has been cancelled' }, { status: 409 });
  }

  const kind = seats[0].term_booking_kind as 'term' | 'single' | 'trial' | 'package' | 'makeup' | null;
  if (!kind || seats.some((s) => s.term_booking_kind !== kind)) {
    return NextResponse.json({ error: 'This is not a term booking' }, { status: 400 });
  }
  if (kind === 'package' || kind === 'makeup') {
    return NextResponse.json({ error: 'A package booking is paid with credits' }, { status: 400 });
  }
  const groupId = (body.group_id ?? seats[0].booking_group_id ?? null) as string | null;

  // The held, unpaid seats are charged. With none held, this is "Pay now" on
  // a trial or single waitlist place whose seat has come free:
  // claim_term_waitlist_seats (00259) re-checks the trial limit and the
  // single places, then holds the seat under the session lock before Stripe,
  // so two parents can never both pay for it. An unpaid hold goes back to the
  // waitlist after 45 minutes (release_stale_pending_bookings).
  const unpaid = seats.filter((s) => s.payment_status !== 'paid' && s.status !== 'cancelled');
  const held = unpaid.filter((s) => s.status === 'pending');
  const waiting = unpaid.filter((s) => s.status === 'waitlisted');
  const chargeSeats = held.length > 0 ? held : waiting;
  if (chargeSeats.length === 0) {
    return NextResponse.json({ error: 'Nothing left to pay for on this booking' }, { status: 409 });
  }
  if (held.length === 0) {
    if (kind === 'term') {
      return NextResponse.json({ error: 'Nothing left to pay for on this booking' }, { status: 409 });
    }
    const { error: claimError } = await db.rpc('claim_term_waitlist_seats', {
      p_seat_ids: chargeSeats.map((s) => s.id as string),
    });
    if (claimError) {
      const known = /taken|trial/.test(claimError.message);
      return NextResponse.json(
        { error: known ? claimError.message : "That spot has been taken — you're still on the waitlist." },
        { status: 409 }
      );
    }
  }
  const seatCount = chargeSeats.length;
  if (seatCount > MAX_TERM_CHECKOUT_SEATS) {
    return NextResponse.json({ error: 'That is too many sessions for one payment. Enrol the children one at a time.' }, { status: 409 });
  }
  const seatIds = chargeSeats.map((s) => s.id as string);
  // Places in this booking that stay on the waitlist after this payment, for
  // the confirmation page ("1 place didn't fit").
  const stillWaitlisted = held.length > 0 ? waiting.length : 0;

  // The first class names the booking; the term it belongs to sets the price.
  const { data: sessions } = await db
    .from('activity_sessions')
    .select(
      'id, starts_at, ends_at, term_slot_id, activities(title, slug, provider_id, address), provider_locations(name, address), ' +
        'term_slots(single_price_cents, trial_price_cents, terms(id, name, single_price_cents, trial_price_cents))'
    )
    .in('id', chargeSeats.map((s) => s.session_id as string))
    .order('starts_at', { ascending: true });
  type TermRef = { id: string; name: string; single_price_cents: number; trial_price_cents: number };
  type SessionRow = {
    id: string;
    starts_at: string;
    ends_at: string;
    activities: { title: string; slug: string; provider_id: string | null; address: string | null } | null;
    provider_locations: { name: string | null; address: string | null } | null;
    // 00275: a group's own single / trial price; null = the term's.
    term_slots: { single_price_cents: number | null; trial_price_cents: number | null; terms: TermRef | null } | null;
  };
  const rows = (sessions ?? []) as unknown as SessionRow[];
  const first = rows[0];
  const term = first?.term_slots?.terms ?? null;
  const activity = first?.activities ?? null;
  if (!first || !term) {
    return NextResponse.json({ error: 'This session is not part of a term' }, { status: 400 });
  }

  let totalCents: number;
  // Children covered by a term payment (siblings paid in one checkout). Not the number of enrolments:
  // a child holding a slot-group combination has one enrolment per group (00264), which is still one child.
  let termChildren = 1;
  if (kind === 'term') {
    // One group can hold several children's enrolments (siblings paid in one
    // checkout, 00244); each is charged its own quoted price.
    const heldBy = new Map<string, number>();
    for (const s of chargeSeats) {
      const id = s.term_enrolment_id as string | null;
      if (id) heldBy.set(id, (heldBy.get(id) ?? 0) + 1);
    }
    const { data: enrols } = await db
      .from('term_enrolments')
      .select('id, price_cents, sessions, user_id, child_id')
      .in('id', [...heldBy.keys()]);
    if (!enrols || enrols.length !== heldBy.size || enrols.some((e) => e.user_id !== user.id)) {
      return NextResponse.json({ error: 'Enrolment not found' }, { status: 404 });
    }
    termChildren = new Set(enrols.map((e) => (e.child_id as string | null) ?? 'self')).size;
    // If the vendor skipped a class after enrolment, those seats were
    // cancelled; charge only for the classes still held.
    totalCents = enrols.reduce(
      (sum, e) => sum + Math.round((Number(e.price_cents) * (heldBy.get(e.id as string) ?? 0)) / Math.max(1, Number(e.sessions))),
      0
    );
  } else {
    // A trial or single seat costs what ITS group charges (00275), else the term's price.
    const unitFor = (sessionId: string) => {
      const slot = rows.find((r) => r.id === sessionId)?.term_slots ?? null;
      return Number(
        kind === 'trial'
          ? slot?.trial_price_cents ?? term.trial_price_cents
          : slot?.single_price_cents ?? term.single_price_cents
      );
    };
    totalCents = chargeSeats.reduce((sum, s) => sum + unitFor(s.session_id as string), 0);
  }

  // Credit with this vendor (00274): set aside what covers this enrolment, then only the rest is
  // charged to the card. Term enrolments only; a trial or single session is paid in cash.
  let creditCents = 0;
  if (body.use_credit && kind === 'term' && groupId && totalCents > 0) {
    const { data: applied, error: holdError } = await db.rpc('term_credit_hold', {
      p_user: user.id,
      p_group_id: groupId,
      p_total_cents: totalCents,
    });
    if (holdError) {
      console.error('[terms/checkout] term_credit_hold failed:', holdError.message);
      return NextResponse.json({ error: 'Could not apply your credit. Please try again.' }, { status: 503 });
    }
    creditCents = Math.min(totalCents, Math.max(0, Number(applied ?? 0)));
  }
  // What the card is charged: the seats are stamped with it, so a later withdrawal
  // refunds exactly the cash that was taken (the credit comes back as credit).
  const chargeCents = totalCents - creditCents;

  // Stamp what each seat cost, server-side (a parent can't set money columns).
  // A term price rarely divides evenly, so the odd cents go to the first seats
  // and the seats always sum to exactly what is charged.
  const base = Math.floor(chargeCents / seatCount);
  const extra = chargeCents - base * seatCount;
  const now = new Date().toISOString();
  await Promise.all(
    seatIds.map((id, i) =>
      db
        .from('bookings')
        .update({ amount: (base + (i < extra ? 1 : 0)) / 100, checkout_started_at: now })
        .eq('id', id)
    )
  );

  const title = `${activity?.title ?? 'Term'} · ${term.name}`;
  const origin = appOrigin(request);
  const venue =
    [first.provider_locations?.name, first.provider_locations?.address].filter(Boolean).join(', ') ||
    activity?.address ||
    '';
  const last = rows[rows.length - 1] ?? first;
  const sgDay = (iso: string) =>
    new Date(iso).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short' });
  const termSessions = Math.max(1, Math.round(seatCount / Math.max(1, termChildren)));
  const whenLabel =
    kind === 'term'
      ? `${termSessions} ${termSessions === 1 ? 'session' : 'sessions'} · ${sgDay(first.starts_at)}${
          sgDay(last.starts_at) === sgDay(first.starts_at) ? '' : ` to ${sgDay(last.starts_at)}`
        }`
      : sgDateTime(first.starts_at);
  const successUrl =
    `${origin}/booked?` +
    new URLSearchParams({
      title,
      slug: activity?.slug ?? '',
      status: 'confirmed',
      paid: totalCents > 0 ? '1' : '0',
      // A whole-term payment confirms the term, not just its first class: "20 sessions · Mon, 5 Jan to Fri, 6 Mar".
      // start/end stay the first class, which is what the add-to-calendar file is built from.
      when: whenLabel,
      start: first.starts_at,
      end: first.ends_at,
      venue,
      ...(stillWaitlisted > 0 ? { wl: String(stillWaitlisted) } : {}),
    }).toString();

  // Free (a term reduced to nothing, a free trial, or covered by credit): nothing to charge,
  // so settle the seats directly (and spend any credit set aside for them).
  if (chargeCents <= 0) {
    const { failed } = await confirmPaidBookingSeats(admin as never, {
      seatIds,
      groupId,
      paymentIntent: null,
      scopeUserId: user.id,
      termGroupId: creditCents > 0 ? groupId : null,
    });
    if (failed) return NextResponse.json({ error: 'Could not confirm the booking. Please try again.' }, { status: 503 });
    return NextResponse.json({ url: successUrl, free: true });
  }

  const unitLabel =
    kind === 'term'
      ? termChildren > 1
        ? `${title} · whole term for ${termChildren} children`
        : `${title} · whole term (${seatCount} ${seatCount === 1 ? 'session' : 'sessions'})`
      : kind === 'trial'
        ? `${title} · trial session`
        : `${title} · single session`;

  const params = {
    mode: 'payment' as const,
    expires_at: Math.floor(Date.now() / 1000) + 40 * 60,
    payment_method_types: ONE_OFF_PAYMENT_METHODS,
    line_items: [
      {
        price_data: {
          currency: 'sgd' as const,
          unit_amount: chargeCents,
          product_data: { name: creditCents > 0 ? `${unitLabel} (after $${(creditCents / 100).toFixed(2)} credit)` : unitLabel },
        },
        quantity: 1,
      },
    ],
    metadata: {
      kind: 'booking',
      booking_id: seatIds[0],
      ...(groupId ? { booking_group_id: groupId } : {}),
      // The seats this payment charged, so settlement touches only those: never
      // a place still on the waitlist, and never a seat cancelled before this
      // checkout, which would otherwise come back as make-up credit. A term has
      // too many for one value (500 characters), so it is written over several.
      ...(kind === 'term' ? termSeatMetadata(seatIds) : { seat_ids: seatIds.join(',') }),
      term_booking: kind,
      ...(creditCents > 0 ? { credit_cents: String(creditCents) } : {}),
    },
    success_url: `${successUrl}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/profile?tab=bookings&booking=cancelled`,
  };

  // Same split as a single-class booking: to the provider's connected account
  // with the platform commission when they have one, otherwise on the platform.
  let connect = {};
  if (activity?.provider_id) {
    const { data: provider } = await admin
      .from('providers')
      .select('stripe_account_id, payouts_enabled')
      .eq('id', activity.provider_id)
      .maybeSingle();
    if (provider?.stripe_account_id && provider.payouts_enabled) {
      const terms = await getTerms(admin, activity.provider_id);
      const split = computeSplit(chargeCents, terms);
      connect = {
        payment_intent_data: {
          application_fee_amount: split.applicationFeeCents,
          transfer_data: { destination: provider.stripe_account_id },
        },
      };
    }
  }

  const session = await getStripe().checkout.sessions.create({ ...params, ...connect });
  return NextResponse.json({ url: session.url });
}
