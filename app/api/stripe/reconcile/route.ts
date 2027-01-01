import { NextResponse } from 'next/server';
import { getStripe } from '@/lib/stripe';
import { getAuthedContext } from '@/lib/api-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { purchasePackageAndBook } from '@/lib/stripe-package-purchase';
import { confirmPaidBookingSeats } from '@/lib/confirm-paid-booking-seats';
import { notifyPackagePurchased } from '@/lib/notify-package-purchased';
import { recordSale } from '@/lib/commercials';
import { settleMonthlyInvoice } from '@/lib/monthly-invoice-payment';
import { finalizeWixBookingCheckout } from '@/lib/wix/finalize-checkout';
import { finalizeWixEventTicketCheckout } from '@/lib/wix/finalize-event-checkout';
import { addonRowIdsFromMetadata, settleAddonRows } from '@/lib/booking-addons';
import { settleHold } from '@/lib/make-up-credit';
import { chargedSeatIds } from '@/lib/term-checkout-seats';

/**
 * Apply the effect of a completed Stripe Checkout Session on return from
 * Checkout, without waiting for the webhook.
 *
 * QA found parents landing back on the site with a Plus subscription that
 * still read "Free", and a purchased class pack that never appeared under
 * Packages — both because the `checkout.session.completed` webhook hadn't been
 * delivered. The webhook is still the primary path; this is a safety net the
 * app calls with the `session_id` Stripe puts in the success URL.
 *
 * Every branch is idempotent, so running alongside the webhook is harmless.
 * Body: { session_id: string }
 */
// Every Wix API call is bounded at 20s by wixFetch, and these routes make
// several of them back to back (resolve a slot, create the booking, confirm
// it). On the platform default (~10s) a slow-but-healthy Wix response gets
// the function killed mid-flight and the user sees a bare network error —
// for credentials/bookings that were perfectly fine. Same 60s ceiling the
// other Wix routes already set.
export const maxDuration = 60;

export async function POST(request: Request) {
  const { session_id: sessionId } = (await request.json().catch(() => ({}))) as {
    session_id?: string;
  };
  if (!sessionId) {
    return NextResponse.json({ error: 'session_id required' }, { status: 400 });
  }

  const { user } = await getAuthedContext(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const stripe = getStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId).catch(() => null);
  if (!session) {
    return NextResponse.json({ error: 'Checkout session not found' }, { status: 404 });
  }
  // `session.status` becomes 'complete' the instant a delayed-notification
  // method (PayNow) is submitted, independent of whether `payment_status`
  // ever becomes 'paid' — the old `&&` here let a parent redirected straight
  // back from an unpaid PayNow submission through to full fulfillment before
  // the money had actually settled. Same fix as the webhook's gate: require
  // payment_status itself, nothing else.
  if (session.payment_status !== 'paid') {
    return NextResponse.json({ applied: false, reason: 'not_paid' });
  }

  const kind = session.metadata?.kind;
  // What was charged, for the parent app's ad reporting (lib/metaPixel.ts). Only ever returned after
  // the branch has checked the checkout belongs to this parent.
  const paid = { kind, amount_cents: session.amount_total ?? 0, currency: session.currency ?? 'sgd' };
  const admin = createAdminClient();

  // A session only ever unlocks something for the person who started it.
  if (kind === 'package' || kind === 'customer_subscription' || kind === 'monthly_invoice') {
    if (session.metadata?.user_id !== user.id) {
      return NextResponse.json({ error: 'Not your checkout session' }, { status: 403 });
    }
  }

  if (kind === 'customer_subscription' && session.subscription) {
    const sub = await stripe.subscriptions.retrieve(session.subscription as string);
    const active = ['active', 'trialing'].includes(sub.status);
    const periodEnd = (sub as unknown as { current_period_end?: number }).current_period_end;
    await admin.from('customer_subscriptions').upsert(
      {
        user_id: user.id,
        plan: active ? 'plus' : 'free',
        stripe_subscription_id: sub.id,
        status: sub.status as never,
        current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
        cancel_at_period_end: sub.cancel_at_period_end,
      },
      { onConflict: 'user_id' }
    );
    return NextResponse.json({ applied: true, kind, plan: active ? 'plus' : 'free', ...(active ? { paid } : {}) });
  }

  if (kind === 'package' && session.metadata?.package_id) {
    // purchase_package_and_book (00162) grants credits and, when a session
    // was chosen, books that many seats and spends that many credits, all in
    // one DB transaction, deduped by stripe_payment_intent inside the
    // function itself — safe to call even if the webhook already ran.
    const result = await purchasePackageAndBook(admin, session);
    if (!result || !result.package) return NextResponse.json({ error: 'Package not found' }, { status: 404 });
    // The pack is granted: the make-up credit held for it is spent (00276). Idempotent.
    await settleHold(admin, session.metadata?.credit_hold_id);
    if (result.alreadyCredited) return NextResponse.json({ applied: false, reason: 'already_credited', paid });

    await recordSale(admin, {
      providerId: result.package.provider_id,
      source: 'package',
      packagePurchaseId: result.purchaseId,
      // Card money only; the make-up credit part is not a new sale.
      grossCents: result.package.price_cents - (Number(session.metadata?.credit_cents ?? 0) || 0),
      paymentIntentId: (session.payment_intent as string) ?? null,
    });
    // Free-tier parents can't see Packages on /profile — this email is
    // their only way to know they've got credits and how to use them.
    await notifyPackagePurchased(admin, {
      userId: user.id,
      packageId: result.package.id,
      providerId: result.package.provider_id,
      purchaseId: result.purchaseId,
      credits: result.package.credits,
    });
    return NextResponse.json({ applied: true, kind, credits: result.package.credits, paid });
  }

  if (kind === 'monthly_invoice' && session.metadata?.invoice_id) {
    // Same settling the webhook does; whichever lands first wins and the other is a no-op.
    const settled = await settleMonthlyInvoice(admin, session, user.id);
    if (!settled.ok) {
      return NextResponse.json({ applied: false, reason: 'try_again' }, { status: 503 });
    }
    return NextResponse.json({ applied: true, kind, paid });
  }

  if (kind === 'wix_booking' && session.metadata?.booking_ids) {
    // A session only ever unlocks something for the person who started it —
    // same rule as package/customer_subscription above.
    let bookingIds: string[] = [];
    try {
      bookingIds = JSON.parse(session.metadata.booking_ids);
    } catch {
      return NextResponse.json({ error: 'Malformed checkout session' }, { status: 400 });
    }
    const { data: owned } = await admin.from('bookings').select('id').in('id', bookingIds).eq('user_id', user.id);
    if (!owned || owned.length !== bookingIds.length) {
      return NextResponse.json({ error: 'Not your checkout session' }, { status: 403 });
    }
    await finalizeWixBookingCheckout(admin, session);
    return NextResponse.json({ applied: true, kind, paid });
  }

  if (kind === 'wix_event_ticket' && session.metadata?.order_id) {
    // Same ownership rule as wix_booking above.
    const { data: owned } = await admin
      .from('event_ticket_orders')
      .select('id')
      .eq('id', session.metadata.order_id)
      .eq('user_id', user.id)
      .maybeSingle();
    if (!owned) {
      return NextResponse.json({ error: 'Not your checkout session' }, { status: 403 });
    }
    const outcome = await finalizeWixEventTicketCheckout(admin, session);
    // `confirmed` lets the return page say so honestly: true = the organiser's Wix has the order,
    // false = paid but not confirmed yet (we are retrying), null = another caller is on it right now.
    const confirmed =
      outcome?.status === 'fulfilled' || outcome?.status === 'already'
        ? true
        : outcome?.status === 'failed'
          ? false
          : null;
    return NextResponse.json({ applied: true, kind, confirmed, paid });
  }

  if (kind === 'booking' && session.metadata?.booking_id) {
    const bookingId = session.metadata.booking_id;
    // A multi-child booking (00084) confirms every seat in the group — unless
    // the party straddled capacity (00104), in which case the checkout listed
    // the exact seats it charged and the waitlisted overflow is left alone.
    const groupId = session.metadata.booking_group_id ?? null;
    // A term checkout lists its seats too (lib/term-checkout-seats.ts).
    const seatIds = chargedSeatIds(session.metadata);
    const paymentIntent = (session.payment_intent as string) ?? null;

    // confirm_paid_booking_seats (00180) re-checks capacity under a
    // session-row lock before confirming a waitlisted seat being claimed via
    // "Pay now" — this races the webhook by design (reconcile is a safety
    // net for a delayed delivery), so both must agree on who actually wins a
    // contested freed seat rather than each independently confirming it.
    // RLS is bypassed by the admin client, so scope reads/writes to this
    // parent's own bookings.
    const { confirmedIds, tokenIds, unseatedCreditCents, failed } = await confirmPaidBookingSeats(admin, {
      seatIds,
      groupId,
      bookingId,
      paymentIntent,
      scopeUserId: user.id,
      termGroupId: session.metadata.term_booking === 'term' ? groupId : null,
    });
    // Nothing was settled (the database did not answer). Say so rather than
    // "applied": the webhook is retried by Stripe and settles it.
    if (failed) {
      return NextResponse.json({ applied: false, reason: 'try_again' }, { status: 503 });
    }

    // Same ledger entry the webhook would have written. recordSale is
    // idempotent on the payment intent, so whichever path runs first wins.
    // Confirmed seats and make-up-token seats both count toward gross (no
    // cash refunds, so a token seat's money is kept).
    const earnedIds = [...confirmedIds, ...tokenIds];
    // Add-ons ticked at booking time ride on the same checkout (00273).
    const addons = await settleAddonRows(admin, addonRowIdsFromMetadata(session.metadata), paymentIntent, user.id);
    if (earnedIds.length > 0) {
      const { data: booked } = await admin
        .from('bookings')
        .select('amount, provider_id, credit_cents')
        .in('id', earnedIds)
        .eq('user_id', user.id);
      const rows = booked ?? [];
      const providerId = rows[0]?.provider_id ?? null;
      // Card money only; the make-up credit part is not a new sale (00276).
      const grossCents =
        rows.reduce((sum, r) => sum + Math.round(Number(r.amount ?? 0) * 100) - Number(r.credit_cents ?? 0), 0) +
        addons.settledCents -
        addons.creditCents -
        unseatedCreditCents;
      if (providerId && grossCents > 0) {
        await recordSale(admin, {
          providerId,
          source: 'booking',
          bookingId,
          grossCents,
          paymentIntentId: paymentIntent,
        });
      }
    }
    // confirmedIds is empty when the webhook got here first, so ownership is asked for directly.
    const { data: own } = await admin
      .from('bookings')
      .select('id')
      .eq('id', bookingId)
      .eq('user_id', user.id)
      .maybeSingle();
    return NextResponse.json({ applied: true, kind, ...(own ? { paid } : {}) });
  }

  // Add people to a booking already held (00273): the checkout paid for add-ons only.
  if (kind === 'booking_addon') {
    if (session.metadata?.user_id !== user.id) {
      return NextResponse.json({ error: 'Not your checkout session' }, { status: 403 });
    }
    const paymentIntent = (session.payment_intent as string) ?? null;
    const addons = await settleAddonRows(admin, addonRowIdsFromMetadata(session.metadata), paymentIntent, user.id);
    if (addons.providerId && addons.settledCents - addons.creditCents > 0) {
      await recordSale(admin, {
        providerId: addons.providerId,
        source: 'booking',
        bookingId: addons.bookingId,
        grossCents: addons.settledCents - addons.creditCents,
        paymentIntentId: paymentIntent,
      });
    }
    return NextResponse.json({ applied: true, kind, paid });
  }

  return NextResponse.json({ applied: false, reason: 'unhandled_kind' });
}
