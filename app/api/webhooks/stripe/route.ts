import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { getStripe, LIVE_STATUSES, periodEndIso, intervalOf } from '@/lib/stripe';
import { createAdminClient } from '@/lib/supabase/admin';
import { purchasePackageAndBook } from '@/lib/stripe-package-purchase';
import { confirmPaidBookingSeats } from '@/lib/confirm-paid-booking-seats';
import { notifyPackagePurchased } from '@/lib/notify-package-purchased';
import { recordSale } from '@/lib/commercials';
import { settleMonthlyInvoice } from '@/lib/monthly-invoice-payment';
import { stripeConfigKeyFor } from '@/lib/stripe-config';
import { applyPayout } from '@/lib/payouts';
import { markEarningRefunded } from '@/lib/refunds';
import { dbStatus, planFromMetadata, type PaidPlan } from '@/lib/plans';
import { sendPaymentAlert } from '@/lib/payment-alert';
import { welcomeIfSignedUpPaid } from '@/lib/signup-plan';
import { finalizeWixBookingCheckout } from '@/lib/wix/finalize-checkout';
import { finalizeWixEventTicketCheckout } from '@/lib/wix/finalize-event-checkout';
import { addonRowIdsFromMetadata, releaseAddonRows, settleAddonRows } from '@/lib/booking-addons';
import { releaseHold, settleHold } from '@/lib/make-up-credit';
import { chargedSeatIds } from '@/lib/term-checkout-seats';

/**
 * Single source of truth for billing state. Signature-verified.
 * Handles: subscription lifecycle, Connect account.updated, and one-off
 * payments (boost + booking). The client never writes subscriptions.
 *
 * Configure the endpoint + signing secret in the Stripe Dashboard:
 *   https://<domain>/api/webhooks/stripe  →  STRIPE_WEBHOOK_SECRET
 *
 * Connect events (`account.*`, `payout.*` on a vendor's own account) are only
 * ever delivered to an endpoint created with `connect: true`, which is a
 * separate endpoint with its own signing secret. Point both at this route and
 * set STRIPE_CONNECT_WEBHOOK_SECRET as well — each delivery is verified
 * against whichever secret matches.
 */

/** Every signing secret this route accepts, in the order they're tried. */
function signingSecrets(): string[] {
  return [process.env.STRIPE_WEBHOOK_SECRET, process.env.STRIPE_CONNECT_WEBHOOK_SECRET].filter(
    (secret): secret is string => Boolean(secret)
  );
}

/**
 * Which tier a price belongs to, by looking it up in the same `app_config`
 * catalog the checkout route buys from. Returns null for a price we don't
 * recognise (a legacy or hand-made one), so the caller can fall back to the
 * subscription's metadata rather than guessing a tier wrong.
 */
/**
 * Another still-live subscription for the same provider, when one ends.
 *
 * Only asked on a cancellation, so the common path costs no extra Stripe
 * call. Restricted to this provider's own subscriptions so a customer record
 * shared with anything else can't be mistaken for the vendor's plan.
 */
async function liveSubscriptionFor(
  ended: Stripe.Subscription,
  owner: 'provider_id' | 'user_id',
  ownerId: string
): Promise<Stripe.Subscription | null> {
  const customerId = typeof ended.customer === 'string' ? ended.customer : ended.customer?.id;
  if (!customerId) return null;
  try {
    const all = await getStripe().subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
    return (
      all.data
        .filter((s) => s.id !== ended.id)
        .filter((s) => s.metadata?.[owner] === ownerId)
        .filter((s) => LIVE_STATUSES.includes(s.status))
        .sort((a, b) => a.created - b.created)[0] ?? null
    );
  } catch {
    // Bookkeeping detail — never fail the webhook over it. Falling through
    // means the old behaviour (drop to Free), which is right far more often
    // than not.
    return null;
  }
}

async function planForPrice(
  admin: ReturnType<typeof createAdminClient>,
  priceId: string | undefined
): Promise<PaidPlan | null> {
  if (!priceId) return null;
  const match = await stripeConfigKeyFor(
    admin,
    [
      'stripe_growth_price_id',
      'stripe_growth_price_id_annual',
      'stripe_pro_price_id',
      'stripe_pro_price_id_annual',
    ],
    priceId
  );
  if (!match) return null;
  return match.startsWith('stripe_pro_') ? 'pro' : 'growth';
}

// Every Wix API call is bounded at 20s by wixFetch, and these routes make
// several of them back to back (resolve a slot, create the booking, confirm
// it). On the platform default (~10s) a slow-but-healthy Wix response gets
// the function killed mid-flight and the user sees a bare network error —
// for credentials/bookings that were perfectly fine. Same 60s ceiling the
// other Wix routes already set.
export const maxDuration = 60;

export async function POST(request: Request) {
  const body = await request.text();
  const sig = request.headers.get('stripe-signature') ?? '';
  const stripe = getStripe();

  let event: Stripe.Event | null = null;
  for (const secret of signingSecrets()) {
    try {
      event = stripe.webhooks.constructEvent(body, sig, secret);
      break;
    } catch {
      // Wrong secret for this endpoint — try the next one.
    }
  }
  if (!event) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  const admin = createAdminClient();

  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const sub = event.data.object as Stripe.Subscription;
      const active = ['active', 'trialing'].includes(sub.status);

      // Vendor subscription — Growth or Pro.
      //
      // The tier is read off the PRICE the subscription is actually billing,
      // falling back to its metadata. Metadata alone was wrong the moment a
      // plan could change after checkout: a switch made in the Stripe billing
      // portal moves the price but leaves `metadata.plan` on the old tier, so
      // a vendor who downgraded Pro → Growth in the portal kept Pro in our
      // database (and Pro's 10% commission) indefinitely.
      const providerId = sub.metadata?.provider_id;
      if (providerId) {
        const vendorPlan =
          (await planForPrice(admin, sub.items.data[0]?.price?.id)) ?? planFromMetadata(sub.metadata);

        // A cancellation only drops the vendor to Free if it was their LAST
        // live subscription. Writing 'free' unconditionally cost a paying
        // vendor their tier whenever one of several subscriptions ended —
        // which is exactly what happened when the eight duplicates the demo
        // account had accumulated were cancelled: eight `deleted` events
        // landed and left a still-subscribed vendor recorded as Free.
        const survivor = active ? null : await liveSubscriptionFor(sub, 'provider_id', providerId);
        const row = survivor ?? sub;
        const rowActive = active || Boolean(survivor);
        const rowPlan = survivor
          ? (await planForPrice(admin, survivor.items.data[0]?.price?.id)) ??
            planFromMetadata(survivor.metadata)
          : vendorPlan;

        await admin
          .from('subscriptions')
          .update({
            plan: rowActive ? rowPlan : 'free',
            stripe_subscription_id: row.id,
            status: dbStatus(row.status) as never,
            current_period_end: periodEndIso(row),
            cancel_at_period_end: row.cancel_at_period_end,
          })
          .eq('provider_id', providerId);
      }

      // Customer "Plus" subscription.
      const customerUserId = sub.metadata?.user_id;
      if (customerUserId) {
        // Same last-one-standing rule as the vendor branch above. Parents
        // could stack subscriptions too (the route only guarded on the local
        // plan until it was made to ask Stripe), so an unconditional 'free'
        // on one `deleted` event dropped a parent who was still paying for
        // another.
        const survivor = active ? null : await liveSubscriptionFor(sub, 'user_id', customerUserId);
        const row = survivor ?? sub;
        const rowActive = active || Boolean(survivor);
        const interval = intervalOf(row);

        // Read the plan as it stood before this write: the downgrade email
        // below fires only when a Plus parent's subscription actually ends,
        // and the welcome only on the free→plus transition.
        const { data: existingSub } = await admin
          .from('customer_subscriptions')
          .select('plan')
          .eq('user_id', customerUserId)
          .maybeSingle();
        const wasPlus = existingSub?.plan === 'plus';
        const newPlan = rowActive ? 'plus' : 'free';

        await admin.from('customer_subscriptions').upsert(
          {
            user_id: customerUserId,
            plan: newPlan,
            // Interval read off the price being billed, not off the metadata
            // the checkout was created with: a monthly ⇄ annual switch moves
            // the price, so `billing_interval` otherwise stayed on whatever
            // they first signed up for and the Settings page showed the wrong
            // renewal terms.
            ...(interval ? { billing_interval: interval as never } : {}),
            stripe_subscription_id: row.id,
            status: dbStatus(row.status) as never,
            current_period_end: periodEndIso(row),
            cancel_at_period_end: row.cancel_at_period_end,
          },
          { onConflict: 'user_id' }
        );

        // A later upgrade sends no welcome. Only a parent who SIGNED UP on
        // Plus (intent kept on the account) is welcomed, once payment lands.
        if (!wasPlus && newPlan === 'plus') {
          try {
            await welcomeIfSignedUpPaid(admin, customerUserId);
          } catch (e) {
            console.error('welcomeIfSignedUpPaid failed', e);
          }
        }

        // Only a genuine cancellation ends the subscription outright
        // (event.type 'deleted') — a lapsed/declined card lands here as
        // 'updated' with status 'past_due' while Stripe retries, and that is
        // not the parent choosing to downgrade, so it must not get this
        // email. `newPlan === 'free'` on top of that excludes a parent who
        // still has another live subscription (the survivor logic above).
        // Distinct from unsubscribe_response, which fires on account
        // deletion (app/api/customer/account/route.ts) — this is a parent
        // who drops back to Free but keeps their account.
        if (event.type === 'customer.subscription.deleted' && wasPlus && newPlan === 'free') {
          await admin.from('notifications').insert({
            user_id: customerUserId,
            type: 'downgrade_response',
            title: 'We are sad you have downgraded',
            body: 'Your BabyBrain Plus subscription has ended.',
            data: { url: '/pricing' },
          });
        }
      }
      break;
    }

    case 'customer.subscription.trial_will_end':
    case 'invoice.payment_failed': {
      // Subscription-related comms → notify the provider owner(s).
      const obj = event.data.object as Stripe.Subscription | Stripe.Invoice;
      const customerId =
        typeof obj.customer === 'string' ? obj.customer : obj.customer?.id;
      if (customerId) {
        const { data: sub } = await admin
          .from('subscriptions')
          .select('provider_id')
          .eq('stripe_customer_id', customerId)
          .maybeSingle();
        if (sub?.provider_id) {
          const { data: owners } = await admin
            .from('provider_members')
            .select('user_id')
            .eq('provider_id', sub.provider_id)
            .eq('role', 'owner')
            .eq('status', 'active');
          const isTrial = event.type === 'customer.subscription.trial_will_end';
          await admin.from('notifications').insert(
            (owners ?? []).map((o) => ({
              user_id: o.user_id,
              type: isTrial ? 'trial_ending' : 'payment_failed',
              title: isTrial ? 'Your free trial is ending soon' : 'Payment failed',
              body: isTrial
                ? 'Add a payment method to keep your Growth features active.'
                : 'We couldn’t process your subscription payment. Please update your card.',
              data: { url: '/vendor/#/billing' },
            }))
          );
        }
      }
      break;
    }

    case 'account.updated':
    case 'account.application.deauthorized': {
      const account = event.data.object as Stripe.Account;
      // Prefer the id we stored over the metadata: metadata can be edited
      // away in the Stripe dashboard, and accounts created before it was set
      // have none — those used to silently never flip payouts_enabled.
      let providerId = account.metadata?.provider_id ?? null;
      if (!providerId) {
        const { data: match } = await admin
          .from('providers')
          .select('id')
          .eq('stripe_account_id', account.id)
          .maybeSingle();
        providerId = match?.id ?? null;
      }
      if (!providerId) break;

      const deauthorized = event.type === 'account.application.deauthorized';
      const enabled =
        !deauthorized && Boolean(account.charges_enabled && account.payouts_enabled);

      const { data: before } = await admin
        .from('providers')
        .select('payouts_enabled')
        .eq('id', providerId)
        .maybeSingle();
      await admin.from('providers').update({ payouts_enabled: enabled }).eq('id', providerId);

      // Tell the owners when payouts turn on, or when Stripe takes them away
      // again — otherwise the only signal is a badge they have to go look at.
      if (before && before.payouts_enabled !== enabled) {
        const { data: owners } = await admin
          .from('provider_members')
          .select('user_id')
          .eq('provider_id', providerId)
          .eq('role', 'owner')
          .eq('status', 'active');
        await admin.from('notifications').insert(
          (owners ?? []).map((o) => ({
            user_id: o.user_id,
            type: 'payouts_status',
            title: enabled ? 'Payouts are live' : 'Payouts are on hold',
            body: enabled
              ? 'Stripe finished verifying your business — booking payments now go straight to your bank account.'
              : 'Stripe needs more information before it can pay you out. Open Billing to finish up.',
            data: { url: '/vendor/#/billing' },
          }))
        );
      }
      break;
    }

    case 'checkout.session.expired': {
      // Stripe abandons a session ~30 min after it's created. Release
      // whatever this checkout was holding now, instead of leaving it
      // 'pending' indefinitely — the seat it reserved on a session, or the
      // one-per-ticket-type slot it held, stays squatted until something
      // clears it. Reacting here means most abandoned attempts clear within
      // ~30 min of being abandoned rather than waiting on the sweep-stale-
      // pending-bookings cron backstop (00172) for anything this misses (a
      // webhook delivery failure, an endpoint outage). The Wix reservation
      // for a Wix-linked booking releases itself, nothing to do there.
      // (Needs 'checkout.session.expired' enabled on the endpoint — see
      // scripts/stripe/setup-stripe-webhooks.mjs.)
      const expired = event.data.object as Stripe.Checkout.Session;
      if (expired.metadata?.kind === 'wix_event_ticket' && expired.metadata?.order_id) {
        await admin
          .from('event_ticket_orders')
          .delete()
          .eq('id', expired.metadata.order_id)
          .eq('status', 'pending')
          .eq('payment_status', 'none');
      } else if (expired.metadata?.kind === 'booking' && expired.metadata?.seat_ids) {
        const seatIds = expired.metadata.seat_ids.split(',').filter(Boolean);
        if (seatIds.length) {
          // Two kinds of seat must NOT be cancelled here:
          //  - A waitlist claim hold (pending_since set, 00197). It goes back
          //    to the waitlist with its place kept, and the 5-minute clean-up
          //    does that and tells everyone else the spot is free. Cancelling
          //    it here took the parent off the waitlist altogether.
          //  - A seat the parent has since reopened checkout for
          //    (checkout_started_at is later than this session, 00229). This
          //    is the OLD session expiring while they are paying on the new
          //    one; cancelling it charged them for a seat they no longer had.
          // checkout_started_at is stamped just before a session is created,
          // so the session that is expiring now has one at or before its own
          // `created`; a minute's allowance covers the two clocks.
          const openedBy = new Date((expired.created + 60) * 1000).toISOString();
          const releasable = () =>
            admin
              .from('bookings')
              .update({ status: 'cancelled' })
              .in('id', seatIds)
              .eq('status', 'pending')
              .eq('payment_status', 'none')
              .is('pending_since', null);
          await releasable().is('checkout_started_at', null);
          await releasable().lte('checkout_started_at', openedBy);
        }
      } else if (expired.metadata?.kind === 'booking' && expired.metadata?.booking_group_id) {
        // A term enrolment (00243, /api/terms/checkout) has no `seat_ids`; it
        // is released by its booking group, which holds exactly that
        // enrolment's seats (nothing here is paid for, so an unlisted one is
        // as abandoned as the rest). Same two rules as above: never a waitlist
        // claim hold, never a seat the parent has since reopened checkout for.
        const groupId = expired.metadata.booking_group_id;
        const openedBy = new Date((expired.created + 60) * 1000).toISOString();
        const releasable = () =>
          admin
            .from('bookings')
            .update({ status: 'cancelled' })
            .eq('booking_group_id', groupId)
            .eq('status', 'pending')
            .eq('payment_status', 'none')
            .is('pending_since', null);
        await releasable().is('checkout_started_at', null);
        await releasable().lte('checkout_started_at', openedBy);
      } else if (expired.metadata?.kind === 'wix_booking' && expired.metadata?.booking_ids) {
        const bookingIds = JSON.parse(expired.metadata.booking_ids) as string[];
        if (bookingIds.length) {
          await admin
            .from('bookings')
            .update({ status: 'cancelled' })
            .in('id', bookingIds)
            .eq('status', 'pending')
            .eq('payment_status', 'none');
        }
      }
      // Add-on rows created for this checkout never got paid (00273): drop them. A paid row is never touched.
      await releaseAddonRows(admin, addonRowIdsFromMetadata(expired.metadata));
      // Make-up credit held for a pack (00276). Seats and add-on rows hand their own credit back above.
      await releaseHold(admin, expired.metadata?.credit_hold_id);
      break;
    }

    case 'checkout.session.async_payment_failed': {
      // The other half of the payment_status gate above: a delayed-payment
      // method (PayNow) that never actually settles. Nothing was fulfilled at
      // `completed` time for this session (the gate above skipped it), so
      // there's no ledger entry or granted credit to undo — only the
      // native-booking row(s), which were created `pending`/`none` *before*
      // checkout even started (they hold the seat while payment is in
      // flight) and otherwise stay stuck that way forever. Release them the
      // same way any other cancellation does, so the seat frees and any
      // waitlist promotion triggers normally. Package/Wix/Boost paths don't
      // need cleanup here: nothing was created for them pre-payment.
      const failed = event.data.object as Stripe.Checkout.Session;
      if (failed.metadata?.kind === 'booking') {
        const groupId = failed.metadata.booking_group_id ?? null;
        const seatIds = (failed.metadata.seat_ids ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const bookingId = failed.metadata.booking_id;
        const patch = { status: 'cancelled' as const, cancel_reason: 'Payment was not completed' };
        if (seatIds.length > 0) {
          await admin.from('bookings').update(patch).in('id', seatIds).eq('payment_status', 'none');
        } else if (groupId) {
          await admin.from('bookings').update(patch).eq('booking_group_id', groupId).eq('payment_status', 'none');
        } else if (bookingId) {
          await admin.from('bookings').update(patch).eq('id', bookingId).eq('payment_status', 'none');
        }
      }
      if (failed.metadata?.kind === 'booking' || failed.metadata?.kind === 'booking_addon') {
        await releaseAddonRows(admin, addonRowIdsFromMetadata(failed.metadata));
      }
      await releaseHold(admin, failed.metadata?.credit_hold_id);
      break;
    }

    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object as Stripe.Checkout.Session;
      const kind = session.metadata?.kind;

      // Delayed-notification methods (PayNow first among ONE_OFF_PAYMENT_METHODS
      // — "it's how most Singapore parents pay") fire `checkout.session.completed`
      // the instant the form is submitted, while `payment_status` is still
      // 'unpaid' — the money hasn't actually cleared. Every branch below
      // (booking confirm, package credits, Boost, Wix finalizers) used to run
      // unconditionally here, so a parent who then let the PayNow QR expire
      // ended up with a permanently confirmed, paid, seat-holding booking (or
      // free credits/Boost days) that was never actually paid for — and there
      // was no handler at all for the real failure event to undo it. Card
      // payments are unaffected: their `completed` event already carries
      // `payment_status: 'paid'`, so this gate is a no-op for them; the async
      // success case re-enters this same handler once payment_status is
      // genuinely 'paid'.
      if (session.payment_status !== 'paid') break;

      if (kind === 'boost' && session.metadata?.activity_id) {
        const days = Number(session.metadata.days ?? 14);
        const paymentIntent = (session.payment_intent as string) ?? null;
        // Idempotent on stripe_payment_intent: Stripe redelivering this event
        // for the same successful purchase (a documented behavior — retries,
        // or both `completed` and `async_payment_succeeded` firing) used to
        // recompute `now() + days` from scratch on every delivery, granting
        // free extra Boost days each time. `insert` here either succeeds
        // once (first delivery — proceed to extend) or hits the unique
        // index and no-ops (a redelivery — skip, already applied).
        const { error: dupeError } = await admin
          .from('boost_purchases')
          .insert({ activity_id: session.metadata.activity_id, days, stripe_payment_intent: paymentIntent });
        if (!dupeError) {
          await admin
            .from('activities')
            .update({
              boosted_until: new Date(Date.now() + days * 864e5).toISOString(),
            })
            .eq('id', session.metadata.activity_id);
        }
      }

      if (kind === 'booking' && session.metadata?.booking_id) {
        const bookingId = session.metadata.booking_id;
        // A multi-child booking (00084) pays for every seat in one checkout;
        // confirm the whole group, not just the representative row. But a
        // party that straddled capacity (00104) leaves waitlisted seats under
        // the same group id — so when the checkout listed the exact seats it
        // charged, confirm only those.
        const groupId = session.metadata.booking_group_id ?? null;
        // A term checkout lists its seats too (lib/term-checkout-seats.ts).
        const seatIds = chargedSeatIds(session.metadata);
        const paymentIntent = (session.payment_intent as string) ?? null;

        // confirm_paid_booking_seats (00180) re-checks capacity under a
        // session-row lock before confirming a waitlisted seat being claimed
        // via "Pay now" — a pending seat (already reserved at booking time)
        // is always confirmed. Anyone this checkout charged but couldn't
        // seat because a concurrent claim won the race gets a make-up token
        // for the vendor (no cash refunds) and stays on the waitlist.
        const { confirmedIds, tokenIds, unseatedCreditCents, failed } = await confirmPaidBookingSeats(admin, {
          seatIds,
          groupId,
          bookingId,
          paymentIntent,
          termGroupId: session.metadata?.term_booking === 'term' ? groupId : null,
        });
        // The database did not answer, so the parent has paid and the seat is
        // still unpaid in our books — and the clean-up cancels an unpaid seat
        // 45 minutes on. Answering 200 would mark this event delivered and it
        // would never be tried again (the same failure as the package branch
        // below). 500 makes Stripe redeliver; settling twice is safe.
        if (failed) {
          return NextResponse.json({ error: 'Booking payment not recorded' }, { status: 500 });
        }

        // Ledger entry so the vendor can see what they earned on this booking
        // and what was deducted. Idempotent on the payment intent. Confirmed
        // seats and token seats both count toward gross: a token seat's money
        // is kept and later redeemed as a class at the same vendor.
        // provider_id is stamped on the booking by handle_booking_insert.
        const earnedIds = [...confirmedIds, ...tokenIds];
        // Add-ons ticked at booking time ride on the same checkout (00273), so their money is part
        // of this payment intent's gross.
        const addons = await settleAddonRows(admin, addonRowIdsFromMetadata(session.metadata), paymentIntent);
        if (earnedIds.length > 0) {
          const { data: booked } = await admin
            .from('bookings')
            .select('amount, provider_id, credit_cents')
            .in('id', earnedIds);
          const rows = booked ?? [];
          const providerId = rows[0]?.provider_id ?? null;
          // Money that came in by card only: the part paid with make-up credit was earned when that credit
          // was first bought (00276), so it is not a new sale.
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
      }

      if (kind === 'monthly_invoice') {
        // A monthly invoice (00268). The parent has paid and the invoice is still open in our books
        // if this fails, so answer 500 and let Stripe redeliver (settling twice is safe).
        const settled = await settleMonthlyInvoice(admin, session);
        if (!settled.ok) {
          return NextResponse.json({ error: 'Monthly invoice payment not recorded' }, { status: 500 });
        }
      }

      // Add people to a booking already held (00273): the checkout pays for add-ons only.
      if (kind === 'booking_addon') {
        const paymentIntent = (session.payment_intent as string) ?? null;
        const addons = await settleAddonRows(admin, addonRowIdsFromMetadata(session.metadata), paymentIntent);
        if (addons.providerId && addons.settledCents - addons.creditCents > 0) {
          await recordSale(admin, {
            providerId: addons.providerId,
            source: 'booking',
            bookingId: addons.bookingId,
            grossCents: addons.settledCents - addons.creditCents,
            paymentIntentId: paymentIntent,
          });
        }
      }

      if (kind === 'wix_booking') {
        await finalizeWixBookingCheckout(admin, session);
      }

      if (kind === 'wix_event_ticket') {
        await finalizeWixEventTicketCheckout(admin, session);
      }

      if (kind === 'package' && session.metadata?.package_id && session.metadata?.user_id) {
        // purchase_package_and_book (00162) grants credits and, when a
        // session was chosen, books that many seats and spends that many
        // credits — all in one DB transaction, deduped by stripe_payment_intent
        // inside the function itself. Stripe retries a webhook whenever the
        // endpoint is slow or errors, and /api/stripe/reconcile processes the
        // same checkout on the parent's return (that fallback exists because
        // this webhook has a history of not landing) — alreadyCredited tells
        // us which delivery actually did the work, so recordSale/notify only
        // fire once per real purchase.
        const result = await purchasePackageAndBook(admin, session);
        // null means the purchase was NOT recorded (the RPC errored or the
        // package is gone) — the parent has paid and holds nothing. Answering
        // 200 here is how a SGD 710 pack vanished on 28 Sep: Stripe marked the
        // event delivered and never retried. A 500 makes Stripe retry and
        // flags the failing endpoint on its dashboard.
        if (!result) {
          return NextResponse.json({ error: 'Package purchase not recorded' }, { status: 500 });
        }
        // The pack is granted: the make-up credit held for it is spent (00276).
        await settleHold(admin, session.metadata.credit_hold_id);
        if (!result.alreadyCredited && result.package) {
          // Card money only: the part paid with make-up credit was earned when that credit was bought.
          const packCreditCents = Number(session.metadata.credit_cents ?? 0) || 0;
          await recordSale(admin, {
            providerId: result.package.provider_id,
            source: 'package',
            packagePurchaseId: result.purchaseId,
            grossCents: result.package.price_cents - packCreditCents,
            paymentIntentId: (session.payment_intent as string) ?? null,
          });
          // Free-tier parents can't see Packages on /profile — this email
          // is their only way to know they've got credits and how to use them.
          await notifyPackagePurchased(admin, {
            userId: session.metadata.user_id,
            packageId: result.package.id,
            providerId: result.package.provider_id,
            purchaseId: result.purchaseId,
            credits: result.package.credits,
          });
        }
      }

      // Record the Plus subscription off the checkout event too, not only off
      // customer.subscription.created — so the plan flips even if that event
      // isn't enabled on the webhook endpoint. Retrieve the subscription for
      // its real status/period.
      if (kind === 'customer_subscription' && session.metadata?.user_id && session.subscription) {
        const sub = await getStripe().subscriptions.retrieve(session.subscription as string);
        const active = ['active', 'trialing'].includes(sub.status);
        const periodEnd = (sub as unknown as { current_period_end?: number }).current_period_end;
        const checkoutUserId = session.metadata.user_id;

        const newPlan = active ? 'plus' : 'free';

        await admin.from('customer_subscriptions').upsert(
          {
            user_id: checkoutUserId,
            plan: newPlan,
            stripe_subscription_id: sub.id,
            status: dbStatus(sub.status) as never,
            current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
            cancel_at_period_end: sub.cancel_at_period_end,
          },
          { onConflict: 'user_id' }
        );

        // A parent who signed up on Plus is welcomed once payment lands (a
        // later upgrade carries no intent, so this is a no-op for them). A
        // failure here must not fail the webhook — Stripe would retry it.
        if (newPlan === 'plus') {
          try {
            await welcomeIfSignedUpPaid(admin, checkoutUserId);
          } catch (e) {
            console.error('welcomeIfSignedUpPaid failed', e);
          }
        }
      }

      // Founder alert on every completed checkout. Fires last and swallows its
      // own errors — a failed email must not fail the webhook, or Stripe
      // retries the event and the booking is processed twice.
      await sendPaymentAlert(session);
      break;
    }

    case 'charge.refunded': {
      // Covers refunds we issued AND refunds a vendor made straight from their
      // Express dashboard — for those, this is the only path that runs, so the
      // ledger and the booking would otherwise keep claiming the money.
      const charge = event.data.object as Stripe.Charge;
      const paymentIntent =
        typeof charge.payment_intent === 'string'
          ? charge.payment_intent
          : charge.payment_intent?.id ?? null;
      if (!paymentIntent) break;

      const full = charge.amount_refunded >= charge.amount;
      if (full) {
        await admin
          .from('bookings')
          .update({ payment_status: 'refunded', status: 'cancelled' })
          .eq('stripe_payment_intent', paymentIntent);
      }
      await markEarningRefunded(admin, paymentIntent, full);
      break;
    }

    case 'charge.dispute.created': {
      // A chargeback takes the money back immediately. Treat it like a refund
      // for reporting, and tell the owners — they have evidence to submit and
      // a deadline, and BabyBrain is the merchant of record on these.
      const dispute = event.data.object as Stripe.Dispute;
      const paymentIntent =
        typeof dispute.payment_intent === 'string'
          ? dispute.payment_intent
          : dispute.payment_intent?.id ?? null;
      if (!paymentIntent) break;

      const { data: earning } = await admin
        .from('provider_earnings')
        .select('provider_id')
        .eq('stripe_payment_intent', paymentIntent)
        .maybeSingle();
      await markEarningRefunded(admin, paymentIntent, true);

      if (earning?.provider_id) {
        const { data: owners } = await admin
          .from('provider_members')
          .select('user_id')
          .eq('provider_id', earning.provider_id)
          .eq('role', 'owner')
          .eq('status', 'active');
        await admin.from('notifications').insert(
          (owners ?? []).map((o) => ({
            user_id: o.user_id,
            type: 'payment_disputed',
            title: 'A parent disputed a payment',
            body: 'The amount has been held while the bank reviews it. We may ask you for class records as evidence.',
            data: { url: '/vendor/#/earnings' },
          }))
        );
      }
      break;
    }

    case 'payout.paid':
    case 'payout.failed':
    case 'payout.canceled':
    case 'payout.created':
    case 'payout.updated': {
      // Connect events: `event.account` is the vendor's account, not ours.
      // This is what turns "earned" into "paid out, on this date" on the
      // vendor's earnings page.
      const payout = event.data.object as Stripe.Payout;
      if (event.account) await applyPayout(admin, event.account, payout);
      break;
    }

    default:
      break;
  }

  return NextResponse.json({ received: true });
}
