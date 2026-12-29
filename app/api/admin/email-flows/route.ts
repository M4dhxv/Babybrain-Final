import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/admin';
import { createAdminClient } from '@/lib/supabase/admin';

/**
 * Email flows — every branded template in lib/emails/render.ts, whether it's
 * actually wired to fire automatically today, and how often it's fired in
 * the last 30 days. Answers "which of our email flows are live" without
 * digging through migrations and trigger code.
 *
 * `wired` / `trigger` / `dbType` are read off the actual DB triggers, cron
 * jobs and webhook code (see supabase/migrations/00011_vendor_notifications.sql,
 * 00008_vendor_functions.sql, app/api/webhooks/stream/route.ts,
 * app/api/auth/send-email/route.ts) — kept here rather than derived at
 * request time because "does a trigger call this" isn't something you can
 * introspect from Postgres cheaply, and this list changes about as often as
 * the templates themselves.
 */
type FlowMeta = {
  type: string;
  dbType?: string; // the notifications.type value this renders under, if different
  category: 'Account' | 'Parent' | 'Provider' | 'Events';
  label: string;
  description: string;
  wired: boolean;
  trigger: string;
};

const FLOWS: FlowMeta[] = [
  // ---- Account / auth ----
  { type: 'auth_confirm_signup', category: 'Account', label: 'Confirm your email', description: 'Sent when someone signs up, parent or vendor.', wired: true, trigger: 'Supabase "Send Email" auth hook — needs enabling once in the Supabase dashboard (Authentication → Hooks).' },
  { type: 'auth_recovery', category: 'Account', label: 'Reset your password', description: 'Sent when someone requests a password reset.', wired: true, trigger: 'Supabase "Send Email" auth hook — needs enabling once in the Supabase dashboard (Authentication → Hooks).' },
  { type: 'auth_magic_link', category: 'Account', label: 'Log-in link', description: 'Passwordless sign-in link.', wired: true, trigger: 'Supabase "Send Email" auth hook — needs enabling once in the Supabase dashboard (Authentication → Hooks).' },
  { type: 'auth_email_change', category: 'Account', label: 'Confirm new email', description: 'Sent when someone changes their account email.', wired: true, trigger: 'Supabase "Send Email" auth hook — needs enabling once in the Supabase dashboard (Authentication → Hooks).' },
  { type: 'auth_invite', category: 'Account', label: "You're invited", description: 'Team member invite (vendor staff).', wired: true, trigger: 'Supabase "Send Email" auth hook — needs enabling once in the Supabase dashboard (Authentication → Hooks).' },

  // ---- Parent lifecycle ----
  { type: 'parent_welcome_free', dbType: 'welcome', category: 'Parent', label: 'Welcome (Free)', description: 'First email after signing up on the Free plan.', wired: true, trigger: 'DB trigger on new parent signup.' },
  { type: 'parent_welcome_paid', category: 'Parent', label: 'Welcome (Plus)', description: 'Sent when a parent who SIGNED UP on Plus completes payment (their plan choice is kept on the account through email confirmation). A parent who upgrades later gets no welcome.', wired: true, trigger: 'Stripe webhook (checkout.session.completed / customer.subscription.*) via welcomeIfSignedUpPaid() in lib/signup-plan.ts — only when the account carries intended_plan = plus.' },
  { type: 'booking_confirmed', category: 'Parent', label: 'Booking confirmed', description: 'Sent the moment a booking is confirmed.', wired: true, trigger: 'DB trigger on bookings insert/update.' },
  { type: 'booking_reminder', category: 'Parent', label: 'Booking reminder', description: 'Reminder ahead of an upcoming session.', wired: true, trigger: 'Hourly pg_cron job.' },
  { type: 'package_purchased', category: 'Parent', label: 'Package purchased', description: 'Confirms a class pack purchase and how to book with it — the only way a free-tier parent (Packages is Plus-only on /profile) finds out what they bought.', wired: true, trigger: 'Stripe webhook / /api/stripe/reconcile, right after the package_purchases row is created (lib/notify-package-purchased.ts).' },
  { type: 'class_cancelled', category: 'Parent', label: 'Class cancelled', description: 'A vendor (not a self-cancelling parent) cancelled a class and a make-up token was issued.', wired: true, trigger: 'DB trigger, compensate_cancelled_booking()\'s make-up-token path, gated on bookings.cancelled_by is not null (migration 00125).' },
  { type: 'package_expiry_changed', category: 'Parent', label: 'Package validity updated', description: 'A vendor changed the expiry of a package the parent holds. Links to that package on the profile.', wired: true, trigger: 'provider_set_purchase_expiry() (migrations 00170, 00192).' },
  { type: 'make_up_token_expiry_changed', category: 'Parent', label: 'Make-up token validity updated', description: 'A vendor changed the expiry of a make-up token the parent holds. Links straight to that token.', wired: true, trigger: 'DB trigger on make_up_tokens, update of expires_at (migration 00225).' },
  { type: 'make_up_token_issued', category: 'Parent', label: 'Make-up token issued', description: 'A make-up token was issued to the parent: automatically when a cancelled paid booking (or one against an expired pack) is compensated, or by the provider by hand from the Bookings page. Links straight to booking with it, so a free-tier parent can use it without the Plus-gated profile tab.', wired: true, trigger: 'DB triggers: compensate_cancelled_booking()\'s "Path 2" (migrations 00081, 00127) for auto-issued tokens, and notify_manual_make_up_token() (migration 00150) for tokens a provider issues by hand.' },
  { type: 'make_up_token_returned', category: 'Parent', label: 'Make-up token available again', description: 'A booking made by redeeming a make-up token was itself cancelled, so the token is usable again.', wired: true, trigger: 'DB trigger, compensate_cancelled_booking()\'s "Path 0" (migrations 00081, 00127).' },
  { type: 'package_credit_returned', category: 'Parent', label: 'Package credit returned', description: 'A booking made against a package credit was cancelled, so the credit is back on the pack.', wired: true, trigger: 'DB trigger, compensate_cancelled_booking()\'s "Path 1" (migrations 00081, 00127).' },
  { type: 'booking_rescheduled', category: 'Parent', label: 'Booking moved', description: 'The parent moved their own booking to another session. Shows the new date, time and venue.', wired: true, trigger: 'reschedule_booking RPC (00160) for BabyBrain classes; /api/wix/bookings/reschedule for Wix-linked classes.' },
  { type: 'session_rescheduled', category: 'Parent', label: 'Activity details changed', description: 'A vendor changed a booked session\'s date/time or location, or moved a Wix-linked activity\'s venue.', wired: true, trigger: 'DB triggers: activity_sessions update of starts_at/location_id (00044/00126); activities update of address/location_id (00202/00203); a published term\'s days, times or venue changed sends one per family for the whole term (edit_published_term, 00283). A Wix service removed from the account cancels its bookings instead (class_cancelled, via cancel_wix_session, 00203).' },
  { type: 'waitlist_available', category: 'Parent', label: 'Waitlist spot available', description: 'A seat came free on a class this parent is waitlisted for. Everyone waiting is told; the first to book gets it. Joining a waitlist is free.', wired: true, trigger: 'Fired every time a seat is freed: a booking is cancelled, moved to another session or deleted, a session’s capacity is raised, or an unpaid claim is released after 45 minutes. Sent to every unpaid person on the waitlist; repeat calls from one event (same transaction) are collapsed, a later freed seat always emails again, even minutes after a promote or an earlier cancellation (migrations 00197/00204/00224). A vendor’s manual Promote is separate and unchanged.' },
  { type: 'booking_payment_request', category: 'Parent', label: 'Pay to confirm your place', description: 'A vendor added this parent to a session and asked them to pay on BabyBrain. The place is confirmed once they pay.', wired: true, trigger: 'Bookings › Add booking › BabyBrain parent › Ask them to pay on BabyBrain, in the vendor portal (migration 00300).' },
  { type: 'waitlist_confirmed', dbType: 'waitlist_promoted', category: 'Parent', label: 'Waitlist spot confirmed', description: 'A waitlisted booking that was already paid for has been auto-confirmed.', wired: true, trigger: 'Fired on cancellation when the next waitlisted booking is already settled (paid, package credit, make-up token, or a free class), and by the vendor’s manual “promote” action.' },
  { type: 'post_activity_checkin', dbType: 'class_followup', category: 'Parent', label: 'How was it? (review nudge)', description: 'Sent after a session, asks for a review or re-book.', wired: true, trigger: 'Daily pg_cron job.' },
  { type: 'missed_activity', category: 'Parent', label: 'Missed activity check-in', description: 'Sent when a vendor marks a booking as not attended.', wired: true, trigger: 'DB trigger on the attendance table, on the transition into \'absent\' — skipped if the parent self-reported their own absence (migration 00119).' },
  { type: 'suggested_activities', category: 'Parent', label: 'Weekly suggested activities', description: 'Top 5 available activities (incl. synced Wix events) matching a Plus parent\'s children\'s saved preferences, skipped if none qualify.', wired: true, trigger: 'pg_cron, Tue 09:00 + Thu 19:00 SGT, Plus parents only (migration 00120).' },
  { type: 'package_token_reminder', category: 'Parent', label: 'Unused passes reminder', description: 'Nudge to use active packages/make-up tokens.', wired: true, trigger: 'pg_cron, every Wednesday, no-ops unless it\'s the 2nd Wednesday of the month (migration 00121).' },
  { type: 'message_response', dbType: 'support_message', category: 'Parent', label: "You've got a message", description: 'A message the parent sent got a reply.', wired: true, trigger: 'Stream chat webhook.' },
  { type: 'unsubscribe_response', category: 'Parent', label: 'Sorry to see you go', description: 'Sent when a parent deletes their account.', wired: true, trigger: 'Sent directly (not via the notifications table — parent_profiles is gone by the time it would fire) from app/api/customer/account/route.ts, right after account deletion succeeds.' },
  { type: 'downgrade_response', category: 'Parent', label: 'Sorry you downgraded', description: 'Sent when a Plus parent drops to Free but keeps their account.', wired: true, trigger: 'Stripe webhook, on customer.subscription.deleted only, plus→free transition (app/api/webhooks/stripe/route.ts). Distinct from unsubscribe_response, which is account deletion.' },
  { type: 'upgrade_nudge', category: 'Parent', label: 'Upgrade nudge', description: 'Reminds a Free parent what Plus unlocks.', wired: true, trigger: 'pg_cron, 1st Saturday of Jan/Apr/Jul/Oct SGT, every Free parent (migration 00122).' },
  { type: 'providers_added', category: 'Parent', label: 'New vendors added', description: 'Announces newly onboarded, active, published vendors.', wired: true, trigger: 'pg_cron, weekly Monday 09:00 SGT, skipped if none qualified that week, every parent (migration 00123).' },
  { type: 'package_rebook', category: 'Parent', label: 'Re-book your package', description: 'Nudge to re-buy a package the day after it expires.', wired: true, trigger: 'Daily pg_cron job, matches package_purchases.expires_at (SGT date) against yesterday (migration 00124).' },

  // ---- Provider lifecycle ----
  // ---- Events ----
  // The BabyBrain launch event (public/events): sent by lib/launch-event-notify.ts straight through Resend, not via
  // the notifications table, so the 30-day counts stay at 0. They only send when RESEND_API_KEY is set and
  // LAUNCH_EVENT_EMAILS is on (held while the sending domain is being verified).
  { type: 'event_registration_confirmed', category: 'Events', label: 'Launch event: registration confirmed', description: 'The place is confirmed: date, time slot, venue, other attendees, add-to-calendar and a link to update the RSVP.', wired: true, trigger: 'Registering on /events when the slot has room (lib/launch-event-notify.ts). Held: only sends when LAUNCH_EVENT_EMAILS is on and Resend is configured.' },
  { type: 'event_registration_waitlisted', category: 'Events', label: 'Launch event: on the waitlist', description: 'The slot was full, so the party is waitlisted and told they will be emailed if a spot opens.', wired: true, trigger: 'Registering on /events when the slot is full (lib/launch-event-notify.ts). Held behind LAUNCH_EVENT_EMAILS like the confirmation.' },
  { type: 'event_waitlist_promoted', category: 'Events', label: 'Launch event: spot opened up', description: 'A waitlisted party got a place (a cancellation, a raised capacity or an admin promotion). Same email as the confirmation with a "Good news" line.', wired: true, trigger: 'DB auto-promotion (migration 00232) or an admin promoting from the Events tab, then notifyPromoted() (lib/launch-event-notify.ts). Held behind LAUNCH_EVENT_EMAILS.' },
  // Wix Events tickets bought through BabyBrain (these do go through notifications).
  { type: 'event_ticket_pending', category: 'Events', label: 'Event ticket: payment received, confirming', description: 'The parent paid for a Wix event but the organiser has not accepted the order yet, so they are told it is being confirmed.', wired: true, trigger: 'Wix Events checkout finalise (lib/wix/finalize-event-checkout.ts, lib/wix/event-notify.ts).' },
  { type: 'event_ticket_refunded', category: 'Events', label: 'Event ticket: refunded', description: 'An admin refunded a Wix event ticket in full.', wired: true, trigger: 'Admin refund of an event order (lib/wix/event-order-admin.ts, lib/wix/event-notify.ts).' },

  { type: 'provider_welcome_free', category: 'Provider', label: 'Welcome (Free)', description: 'First email after a vendor signs up on Free.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_welcome_growth', category: 'Provider', label: 'Welcome (Growth)', description: 'Welcome variant for vendors on Growth.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_welcome_pro', category: 'Provider', label: 'Welcome (Pro)', description: 'Welcome variant for vendors on Pro.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_welcome_premium', category: 'Provider', label: 'Welcome (Premium)', description: 'Welcome variant for vendors on Premium.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_message_response', category: 'Provider', label: "You've got a message", description: 'A message the vendor sent got a reply.', wired: true, trigger: 'Sent only if still unread 4h after the message (webhook defers; hourly send_pending_chat_emails cron, migrations 00142/00190). Stream chat webhook — every non-sender member of a parent↔provider (pp-*) channel who is an active provider_members row gets this type instead of provider_message.' },
  { type: 'class_group_message', category: 'Parent', label: 'New messages in your class group chat', description: 'Someone posted in a class group chat the parent is in.', wired: true, trigger: 'Stream chat webhook (class-/session- channels). Held 4h, skipped if read; at most one pending per person per group (migration 00190).' },
  { type: 'provider_class_group_message', category: 'Provider', label: 'New messages in your class group chat', description: 'Someone posted in one of the vendor\'s class group chats.', wired: true, trigger: 'Stream chat webhook (class-/session- channels). Held 4h, skipped if read; at most one pending per person per group (migration 00190).' },
  { type: 'provider_unsubscribe_response', category: 'Provider', label: 'Sorry to see you go', description: 'Sent when a vendor cancels their paid plan.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_downgrade_response', category: 'Provider', label: 'Sorry you downgraded', description: 'Sent when a vendor downgrades plan.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_upgrade_free_to_growth', category: 'Provider', label: 'Upgrade nudge: Free → Growth', description: 'Reminds a Free vendor what Growth unlocks.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_upgrade_growth_to_pro', category: 'Provider', label: 'Upgrade nudge: Growth → Pro', description: 'Reminds a Growth vendor what Pro unlocks.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_upgrade_pro_to_premium', category: 'Provider', label: 'Upgrade nudge: Pro → Premium', description: 'Reminds a Pro vendor what Premium unlocks.', wired: false, trigger: 'Not wired to anything yet.' },
  { type: 'provider_booking_received', category: 'Provider', label: 'New booking received', description: 'Tells a vendor they just got a booking.', wired: true, trigger: 'DB trigger on bookings, transition into \'confirmed\' — fans out to every active provider_members row (migration 00141).' },
  { type: 'provider_waitlist_joined', category: 'Provider', label: 'Someone joined your waitlist', description: 'Tells the vendor a family joined a session\'s waitlist and asks if they can increase the capacity.', wired: true, trigger: 'DB trigger on a new waitlisted booking (migration 00247); skips the vendor\'s own manual entries and sends one per multi-child booking.' },
  { type: 'provider_activity_full', category: 'Provider', label: 'Add more capacity to your activity', description: 'Nudges a vendor to extend capacity once a session is fully booked.', wired: true, trigger: 'Same DB trigger as provider_booking_received, fired once when a confirmed booking fills the session\'s capacity (migration 00141).' },
  { type: 'provider_add_activities', category: 'Provider', label: 'Add more to your schedule', description: 'Nudges a vendor whose schedule is thin.', wired: true, trigger: 'Weekly, Monday 10:00 SGT (send_low_schedule_nudges, migrations 00195 and 00230): active claimed vendors with something published and either fewer than 3 upcoming bookable sessions or the last one within the next 7 days, at most once a week, every active team member. Skips test vendors, vendors with nothing published and vendors whose classes are scheduled on Wix.' },
];

export async function GET(request: Request) {
  const auth = await requireAdmin(request, ['admin', 'support']);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const admin = createAdminClient();
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const { data: rows } = await admin
    .from('notifications')
    .select('type, email_status')
    .gte('created_at', since);

  const counts = new Map<string, { sent: number; pending: number; failed: number; skipped: number; total: number }>();
  for (const r of rows ?? []) {
    const c = counts.get(r.type) ?? { sent: 0, pending: 0, failed: 0, skipped: 0, total: 0 };
    if (r.email_status === 'sent') c.sent++;
    else if (r.email_status === 'pending') c.pending++;
    else if (r.email_status === 'failed') c.failed++;
    else if (r.email_status === 'skipped') c.skipped++;
    c.total++;
    counts.set(r.type, c);
  }

  const flows = FLOWS.map((f) => ({
    ...f,
    last30d: counts.get(f.dbType ?? f.type) ?? { sent: 0, pending: 0, failed: 0, skipped: 0, total: 0 },
  }));

  return NextResponse.json({ flows });
}
