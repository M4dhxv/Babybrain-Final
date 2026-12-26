import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { staffLabel } from '@/lib/staff-label';
import { getStripe, ONE_OFF_PAYMENT_METHODS } from '@/lib/stripe';
import { getAuthedContext } from '@/lib/api-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { activityTrialPrices, sessionPrice } from '@/lib/session-price';
import { appOrigin } from '@/lib/cors';
import { sgDateTime } from '@/lib/format';
import { computeSplit, getTerms } from '@/lib/commercials';
import { normalisePicks, prepareAddonRows, releaseAddonRows, settleAddonRows } from '@/lib/booking-addons';
import { confirmCreditSeats, creditBalance, newHoldId, releaseHeldForBooking, reserveCredit } from '@/lib/make-up-credit';

/**
 * Parent pays for a booking. The price is resolved server-side from the
 * activity (never trusted from the client), stamped onto the booking, and
 * charged via Stripe Checkout. When the provider has completed Stripe Connect
 * the charge is split to their account with the platform commission as an
 * application fee; otherwise it's taken on the platform account so payment
 * still works. On payment the webhook (kind='booking') marks it paid+confirmed.
 * Body: { booking_id: string }
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    booking_id?: string;
    group_id?: string | null;
    /** Extra people ticked on the booking page (00273): [{ addon_id, quantity, names? }]. */
    addons?: unknown;
    /** Spend the parent's make-up token balance with this vendor first (00276); the card pays the rest. */
    use_credit?: boolean;
  };

  const { supabase, user } = await getAuthedContext(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  // A booking is one or more seat rows sharing a booking_group_id (00084).
  // Accept either the group id or a single booking id (the reconcile path
  // still passes booking_id).
  const seatQuery = supabase
    .from('bookings')
    .select('id, user_id, session_id, payment_status, booking_group_id, status, waitlist_pay_invited');
  const { data: seats } = body.group_id
    ? await seatQuery.eq('booking_group_id', body.group_id)
    : body.booking_id
      ? await seatQuery.eq('id', body.booking_id)
      : { data: null };

  if (!seats || seats.length === 0 || seats.some((s) => s.user_id !== user.id)) {
    return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  }
  if (seats.every((s) => s.payment_status === 'paid')) {
    return NextResponse.json({ error: 'Already paid' }, { status: 409 });
  }

  // A party can straddle the session's capacity (00104): the seats that fit
  // come back `pending`, the overflow `waitlisted`. Charge only what's owed
  // now — the pending seats. The waitlisted overflow is claimed later through
  // the "Pay now" flow (00100), which re-enters here with only those rows and
  // no pending seat among them, so it falls through to `unpaid`.
  // A cancelled seat is never payable — e.g. an old "Pay now" link for a class
  // the vendor cancelled (a Wix cancellation cancels waitlisted seats too).
  // Without this it fell through to `unpaid` and sent the parent to Stripe.
  if (seats.every((s) => (s as { status?: string }).status === 'cancelled')) {
    return NextResponse.json({ error: 'This booking has been cancelled' }, { status: 409 });
  }
  const unpaid = seats.filter(
    (s) => s.payment_status !== 'paid' && (s as { status?: string }).status !== 'cancelled'
  );
  if (unpaid.length === 0) {
    return NextResponse.json({ error: 'Nothing left to pay for on this booking' }, { status: 409 });
  }
  const pending = unpaid.filter((s) => (s as { status?: string }).status === 'pending');
  const chargeSeats = pending.length > 0 ? pending : unpaid;

  const booking = chargeSeats[0];
  const groupId = booking.booking_group_id ?? null;
  const seatCount = chargeSeats.length;
  const chargeIds = new Set(chargeSeats.map((s) => s.id));

  const admin = createAdminClient();

  // A term session's seat is priced by its term and paid through
  // /api/terms/checkout (00259). session_price() here would charge the
  // activity's price instead. The term column is newer than the generated
  // types, hence the untyped read.
  const { data: termSeats } = await (admin as unknown as SupabaseClient)
    .from('bookings')
    .select('id')
    .in('id', [...chargeIds])
    .not('term_booking_kind', 'is', null);
  // Except a trial the activity itself offers on an ordinary date (00298): paid here, at its trial price.
  const trialPrices = await activityTrialPrices(admin, ((termSeats ?? []) as { id: string }[]).map((s) => s.id));
  if (termSeats && termSeats.length > trialPrices.size) {
    return NextResponse.json(
      { error: 'This session is part of a term. Refresh the page and try again.' },
      { status: 409 }
    );
  }

  // Authoritative price + provider from the booked session's activity.
  //
  // The price comes from session_price() — the activity's weekday price, the
  // session's own, then the activity's (migrations 00074, 00258).
  // Reading activities.price alone would charge the wrong amount on a
  // day priced differently, and it is the same function the booking
  // trigger uses to decide free vs paid, so the two can't disagree.
  const { data: sess } = await admin
    .from('activity_sessions')
    // starts_at/ends_at and the venue ride along for the confirmation page's
    // summary and its "Add to calendar" button — see success_url below.
    .select('price, capacity, starts_at, ends_at, location_id, teacher_name, studio, activities(title, slug, price, provider_id, address), provider_locations(name, address)')
    .eq('id', booking.session_id)
    .maybeSingle();
  const activity = (sess?.activities ?? null) as unknown as
    | { title: string; slug: string; price: number | null; provider_id: string | null; address: string | null }
    | null;
  const venueRow = (sess?.provider_locations ?? null) as unknown as
    | { name: string | null; address: string | null }
    | null;

  // A trial is one seat on its own, so the whole charge is at one price or the other.
  const activityTrial = trialPrices.size > 0;
  if (activityTrial && trialPrices.size !== chargeSeats.length) {
    return NextResponse.json({ error: 'A trial is paid for on its own. Refresh the page and try again.' }, { status: 409 });
  }
  const price = activityTrial
    ? trialPrices.get(booking.id) ?? 0
    : Number((await sessionPrice(admin, booking.session_id)) ?? 0);
  if (!price || price <= 0) {
    return NextResponse.json({ error: 'This class is free — no payment needed' }, { status: 400 });
  }

  // A trial session (00292) is paid at its own price: make-up credit is not spent on one. Read apart
  // from the session above so a database without the column yet still takes payment.
  if (body.use_credit) {
    const { data: trialRow } = await admin
      .from('activity_sessions')
      .select('is_trial')
      .eq('id', booking.session_id)
      .maybeSingle();
    if (activityTrial || (trialRow as { is_trial?: boolean } | null)?.is_trial) {
      return NextResponse.json({ error: 'Make-up credit can’t be used on a trial session.' }, { status: 400 });
    }
  }

  // Add-ons ticked alongside the booking (00273). Validated and priced here, before anything else is
  // touched, so a bad pick leaves the seats exactly as they were. They are headcount, not seats, so
  // they ride on this same checkout and never affect capacity.
  const picks = normalisePicks(body.addons);
  let addonRowIds: string[] = [];
  let addonRowCents: number[] = [];
  let addonLineItems: Array<{
    price_data: { currency: 'sgd'; unit_amount: number; product_data: { name: string } };
    quantity: number;
  }> = [];
  let addonCents = 0;
  if (picks.length > 0 && activity?.provider_id) {
    const { data: act } = await admin
      .from('activity_sessions')
      .select('activity_id')
      .eq('id', booking.session_id)
      .maybeSingle();
    const prepared = await prepareAddonRows(admin, {
      bookingId: booking.id,
      userId: user.id,
      activityId: act?.activity_id ?? '',
      activityTitle: activity.title,
      providerId: activity.provider_id,
      picks,
    });
    if (!prepared.ok) return NextResponse.json({ error: prepared.error }, { status: prepared.status });
    addonRowIds = prepared.rowIds;
    addonRowCents = prepared.rowCents;
    addonLineItems = prepared.lineItems;
    addonCents = prepared.totalCents;
  }

  // Paying to claim a freed seat from the waitlist ("Pay now"): hold the
  // seat BEFORE sending the parent to Stripe. claim_waitlist_seats (00197)
  // moves the seats to pending under the session lock, so two parents can
  // never both pay for the same spot, and nobody pays for one that's gone.
  // A vendor "Promote" (waitlist_pay_invited, 00101) is an explicit offer and
  // may go over capacity. An unpaid hold goes back to the waitlist after 45
  // minutes (release_stale_pending_bookings).
  const waitlisted = chargeSeats.filter((s) => (s as { status?: string }).status === 'waitlisted');
  if (waitlisted.length > 0) {
    const rpc = admin.rpc as unknown as (
      fn: 'claim_waitlist_seats',
      args: { p_seat_ids: string[] }
    ) => Promise<{ error: { message: string } | null }>;
    const { error: claimError } = await rpc.call(admin, 'claim_waitlist_seats', {
      p_seat_ids: waitlisted.map((s) => s.id),
    });
    if (claimError) {
      return NextResponse.json(
        { error: claimError.message.includes('taken') ? claimError.message : "That spot has been taken — you're still on the waitlist." },
        { status: 409 }
      );
    }
  }
  const unitCents = Math.round(price * 100);
  const amountCents = unitCents * seatCount;

  // Stamp the per-seat amount server-side (parents can't set money columns
  // themselves) on the seats being charged — not the waitlisted overflow,
  // which isn't being paid for on this checkout.
  const seatIds = chargeSeats.map((s) => s.id);
  await admin.from('bookings').update({ amount: price }).in('id', seatIds);
  // Restart the 45-minute hold from now (00229). The clean-up used to count
  // from when the booking was created, so a parent who came back to pay 20
  // minutes later got a 40-minute Stripe session on a seat with 25 minutes
  // left, and could be charged after it had been cancelled. Its own statement,
  // result ignored: nothing about taking payment may depend on it.
  await admin.from('bookings').update({ checkout_started_at: new Date().toISOString() }).in('id', seatIds);

  // Seats from this group that stay on the waitlist after this payment — the
  // confirmation page tells the parent so "Your class is booked!" isn't a lie
  // when one of their children is still queued.
  const stillWaitlisted = seats.filter(
    (s) => (s as { status?: string }).status === 'waitlisted' && !chargeIds.has(s.id)
  ).length;

  const title = activity?.title ?? 'Session booking';
  const origin = appOrigin(request);

  // ---- Make-up credit (00276) --------------------------------------------------------------
  // The parent's make-up tokens with THIS vendor pay first; the card pays what is left. Credit
  // stays attached to a seat across Stripe attempts (it is returned only when the seat is cancelled
  // or goes back to the waitlist), so a parent who retries is not charged the credit twice.
  const providerId = activity?.provider_id ?? null;
  const totalCents = amountCents + addonCents;
  // Credit already held on a seat from an earlier, unfinished checkout counts whether or not the box is
  // ticked this time (a hold that used up the balance means the app no longer offers the box): it is
  // spent when the seat confirms, so the card must not also be charged for it. If it can't be read,
  // stop — guessing zero would charge the full price on top of the credit.
  const { data: held, error: heldError } = await admin.from('bookings').select('id, credit_cents').in('id', seatIds);
  if (heldError) {
    console.error('[bookings/checkout] could not read held credit:', heldError.message);
    if (addonRowIds.length) await releaseAddonRows(admin, addonRowIds);
    return NextResponse.json({ error: 'Could not start payment — please try again.' }, { status: 503 });
  }
  const existing = new Map(
    ((held ?? []) as unknown as Array<{ id: string; credit_cents: number | null }>).map((r) => [r.id, Number(r.credit_cents ?? 0)])
  );
  let seatCreditCents = seatIds.reduce((n, id) => n + (existing.get(id) ?? 0), 0);
  let addonCreditCents = 0;

  // A retry can cost less than the first try (an extra person dropped) and leave the card under Stripe's
  // 50c minimum. Give back just enough of the held credit to keep 50c on the card.
  const shortfall = totalCents - seatCreditCents;
  let excess = providerId && shortfall > 0 && shortfall < 50 ? 50 - shortfall : 0;
  for (const id of seatIds) {
    if (excess <= 0 || !providerId) break;
    if (!existing.get(id)) continue;
    const returned = await releaseHeldForBooking(admin, id);
    const keep = Math.max(returned - excess, 0);
    const again = await reserveCredit(admin, { userId: user.id, providerId, holdId: newHoldId(), refKind: 'booking', items: [{ bookingId: id, cents: keep }] });
    existing.set(id, (existing.get(id) ?? 0) - returned + again.total);
    seatCreditCents -= returned - again.total;
    excess -= returned - again.total;
  }

  if (body.use_credit && providerId) {
    const existingTotal = seatCreditCents;
    const balance = await creditBalance(admin, user.id, providerId);
    // Never leave the card a charge below Stripe's 50c minimum: keep that much on the card instead.
    let wantTotal = Math.min(totalCents, existingTotal + balance);
    if (totalCents - wantTotal > 0 && totalCents - wantTotal < 50) wantTotal = Math.max(totalCents - 50, existingTotal);
    let need = Math.max(wantTotal - existingTotal, 0);
    const items: Array<{ bookingId?: string; addonRowId?: string; cents: number }> = [];
    for (const id of seatIds) {
      const room = Math.max(unitCents - (existing.get(id) ?? 0), 0);
      const cents = Math.min(room, need);
      need -= cents;
      items.push({ bookingId: id, cents });
    }
    addonRowIds.forEach((rowId, i) => {
      const cents = Math.min(addonRowCents[i] ?? 0, need);
      need -= cents;
      items.push({ addonRowId: rowId, cents });
    });
    const reserved = await reserveCredit(admin, { userId: user.id, providerId, holdId: newHoldId(), refKind: 'booking', items });
    reserved.items.forEach((r) => {
      if (r.addon_row_id) addonCreditCents += r.cents;
      else seatCreditCents += r.cents;
    });
  }
  const creditCents = seatCreditCents + addonCreditCents;
  const cardCents = Math.max(totalCents - creditCents, 0);

  // Credit covers everything: no card, no Stripe. Seat the party and mark the add-ons held.
  if (creditCents > 0 && cardCents === 0) {
    const seated = await confirmCreditSeats(admin, seatIds);
    if (seated.failed) {
      return NextResponse.json({ error: 'Could not confirm the booking — please try again.' }, { status: 503 });
    }
    if (seated.confirmedIds.length === 0) {
      if (addonRowIds.length) await releaseAddonRows(admin, addonRowIds);
      return NextResponse.json(
        { error: "That spot has been taken — you're still on the waitlist." },
        { status: 409 }
      );
    }
    if (addonRowIds.length) await settleAddonRows(admin, addonRowIds, null, user.id);
    const url =
      `${origin}/booked?` +
      new URLSearchParams({
        title,
        slug: activity?.slug ?? '',
        status: 'confirmed',
        credit: '1',
        when: sess?.starts_at ? sgDateTime(sess.starts_at) : '',
        start: sess?.starts_at ?? '',
        end: sess?.ends_at ?? '',
        venue: [venueRow?.name, venueRow?.address].filter(Boolean).join(', ') || activity?.address || '',
        staff: staffLabel(sess?.teacher_name, sess?.studio),
        ...(stillWaitlisted + seated.unseatedIds.length > 0 ? { wl: String(stillWaitlisted + seated.unseatedIds.length) } : {}),
      }).toString();
    return NextResponse.json({ url, credit_only: true });
  }

  const creditNote = creditCents > 0 ? ` (after $${(creditCents / 100).toFixed(2)} make-up token)` : '';
  const lineItems =
    creditCents > 0
      ? [
          {
            price_data: {
              currency: 'sgd' as const,
              unit_amount: cardCents,
              product_data: {
                name:
                  `${title} — session booking` +
                  (seatCount > 1 ? ` (${seatCount} tickets)` : '') +
                  (addonCents > 0 ? ' and extra people' : '') +
                  creditNote,
              },
            },
            quantity: 1,
          },
        ]
      : [
          {
            price_data: {
              currency: 'sgd' as const,
              unit_amount: unitCents,
              product_data: {
                name:
                  seatCount > 1
                    ? `${title} — session booking (${seatCount} tickets)`
                    : `${title} — session booking`,
              },
            },
            quantity: seatCount,
          },
          ...addonLineItems,
        ];

  const params = {
    mode: 'payment' as const,
    // Close the checkout before the 45-minute clean-up releases an unpaid
    // seat, so nobody can pay for a place that has already gone back.
    expires_at: Math.floor(Date.now() / 1000) + 40 * 60,
    payment_method_types: ONE_OFF_PAYMENT_METHODS,
    line_items: lineItems,
    metadata: {
      kind: 'booking',
      booking_id: booking.id,
      ...(groupId ? { booking_group_id: groupId } : {}),
      // Confirm exactly the seats this checkout paid for. A straddling party
      // (00104) has waitlisted seats under the same group id that must NOT be
      // flipped to confirmed by the webhook.
      seat_ids: seatIds.join(','),
      // Add-on purchase rows to mark paid with this checkout (00273).
      ...(addonRowIds.length ? { addon_row_ids: addonRowIds.join(',') } : {}),
      // Make-up credit already taken for this booking (00276). The seats and add-on rows carry their own
      // credit; this is only what the card was NOT charged, for the vendor's earnings ledger.
      ...(creditCents > 0 ? { credit_cents: String(creditCents) } : {}),
    },
    // session_id lets the app reconcile the payment on return even if the
    // Stripe webhook is delayed or misconfigured (see /api/stripe/reconcile).
    /* QA 04/09: "there should be an add to calendar option on the booking
       confirmation page". There always was one — but it only renders when the
       page is given `start`, and coming back from Stripe it never was, so a
       PAID booking landed on a confirmation with no date, no venue and no
       calendar button. The in-app (free / credit / token) paths already pass
       all four. */
    success_url:
      `${origin}/booked?` +
      new URLSearchParams({
        title,
        slug: activity?.slug ?? '',
        status: 'confirmed',
        paid: '1',
        when: sess?.starts_at ? sgDateTime(sess.starts_at) : '',
        start: sess?.starts_at ?? '',
        end: sess?.ends_at ?? '',
        // Session venue first, then the activity's own address (00074).
        venue:
          [venueRow?.name, venueRow?.address].filter(Boolean).join(', ') ||
          activity?.address ||
          '',
        // Who's taking it and where in the building (QA 24/08).
        staff: staffLabel(sess?.teacher_name, sess?.studio),
        // Seats from this party still queued after this payment (00104).
        ...(stillWaitlisted > 0 ? { wl: String(stillWaitlisted) } : {}),
      }).toString() +
      // Left unencoded — Stripe substitutes the real id into this placeholder.
      `&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/profile?tab=bookings&booking=cancelled`,
  };

  // Split to the provider's connected account when they're set up; otherwise
  // the charge stays on the platform account so payment still works — and the
  // webhook records what BabyBrain then owes them.
  let connect = {};
  if (activity?.provider_id) {
    const { data: provider } = await admin
      .from('providers')
      .select('stripe_account_id, payouts_enabled')
      .eq('id', activity.provider_id)
      .maybeSingle();
    if (provider?.stripe_account_id && provider.payouts_enabled) {
      const terms = await getTerms(admin, activity.provider_id);
      // The vendor was paid for the credit part when that credit was first bought, so BabyBrain's cut
      // is taken on the card part only.
      const split = computeSplit(cardCents, terms);
      connect = {
        payment_intent_data: {
          application_fee_amount: split.applicationFeeCents,
          transfer_data: { destination: provider.stripe_account_id },
        },
      };
    }
  }

  try {
    const session = await getStripe().checkout.sessions.create({ ...params, ...connect });
    return NextResponse.json({ url: session.url });
  } catch (e) {
    // No checkout exists, so the add-on rows prepared for it would never be paid or expired.
    if (addonRowIds.length) await releaseAddonRows(admin, addonRowIds);
    throw e;
  }
}
