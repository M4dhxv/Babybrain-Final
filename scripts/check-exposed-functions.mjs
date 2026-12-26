/**
 * List every public-schema function the browser can call that we did not mean
 * it to.
 *
 *   node scripts/check-exposed-functions.mjs
 *
 * Postgres grants EXECUTE on a new function to PUBLIC, and Supabase serves
 * every public-schema function at /rest/v1/rpc/<name> to anyone holding the
 * anon key (which ships in the browser bundle). So a function is callable by
 * the whole internet unless its migration revokes that — and `grant execute
 * ... to service_role` on its own revokes nothing. That is how
 * confirm_paid_booking_seats (mark a booking paid), the send_*_digest email
 * jobs and consume_provider_invites were all reachable until 00229.
 *
 * A function belongs in ALLOWED only if the parent or vendor app really calls
 * it (or an RLS policy does) AND it checks the caller itself. Anything else
 * this prints needs, in its migration:
 *
 *   revoke all on function public.<name>(<args>) from public, anon, authenticated;
 *
 * Read-only. Safe to run against production. Exits 1 if anything is listed.
 */
import postgres from 'postgres';
import { parseDbUrl } from './lib/db-url.mjs';

process.loadEnvFile('.env.local');

const ALLOWED = new Set([
  // Parent app
  'book_party', 'cancel_booking', 'cancel_booking_group', 'reschedule_booking',
  'redeem_package_credit', 'redeem_make_up_token', 'rename_booking_guest',
  'mark_own_attendance', 'my_booking_activities', 'child_journey_stats',
  'save_push_subscription', 'delete_push_subscription', 'record_parent_device',
  // Both apps' push switches (00236/00245): writes only the caller's own row (auth.uid())
  'set_push_preferences',
  // Catalogue (public by design)
  'activity_review_authors', 'search_activities', 'matching_activities', 'search_activity_facets',
  'upcoming_activity_sessions', 'session_required_policies', 'search_claimable_providers',
  // Vendor portal (each checks membership of the provider it is asked about)
  'provider_overview', 'provider_booking_outcomes', 'provider_analytics', 'provider_bookings_table', 'provider_make_up_tokens',
  'provider_notification_feed', 'provider_notification_unread_count', 'provider_package_purchases',
  'provider_recent_bookings', 'provider_session_roster', 'provider_set_purchase_expiry',
  'provider_trial_conversion', 'mark_provider_notifications_seen', 'promote_waitlist_entry',
  'respond_to_review', 'vendor_cancel_session',
  // Monthly billing (00268): each checks the caller itself (the parent's own enrolment, or the provider's manager).
  'monthly_enrol', 'monthly_give_notice', 'monthly_withdraw_notice', 'monthly_unbilled', 'monthly_settle_invoice',
  'monthly_provider_enrolments', 'monthly_provider_invoices',
  // Used inside RLS policies, so the calling role must be able to run them
  'user_provider_ids', 'user_manage_provider_ids', 'user_owner_provider_ids',
  // Pure helpers / read-only lookups of already-public data
  'booking_display_name', 'change_when', 'change_venue', 'child_age_months', 'distance_km',
  'plan_commission_rate', 'sg_region', 'time_of_day', 'session_email_details', 'session_price',
  // 00250/00258: validates activities.day_prices in a CHECK constraint, so writers must be able to run it
  'valid_day_prices',
  // Term enrolment (00256): each checks the caller itself. term_quote and
  // term_headline_prices only read a published term's public numbers, so the
  // logged-out pages may call them.
  'term_quote', 'term_headline_prices', 'term_trial_remaining', 'session_trial_remaining', 'activity_packages_closed', 'publish_term', 'enrol_in_term', 'book_term_class', 'book_activity_trial', 'skip_term_class',
  // 00257: withdraw (parent / vendor), the vendor's roster and numbers, opening
  // re-enrolment — each checks the caller. activities_with_live_terms only
  // lists activity ids with a published term, for the Explore filter.
  'withdraw_from_term', 'vendor_withdraw_from_term', 'term_roster', 'term_slot_stats', 'open_reenrolment', 'activities_with_live_terms',
  // 00288: a vendor (owner or manager) looks a parent up by exact email and adds a family to a term.
  'vendor_find_parent', 'vendor_enrol_in_term',
  // 00295: a vendor (owner or manager) deletes a published term; it checks the caller.
  'vendor_delete_term',
  // 00296: the dates a parent's own trial booking can move to; it only answers for the caller's booking.
  'trial_reschedule_dates',
  // 00259: a parent leaving their own unpaid waitlist place on a term session.
  'leave_term_waitlist',
  // 00260: the parent's own term place waitlist; each checks the caller.
  'join_term_waitlist', 'leave_term_waitlist_entry', 'my_term_waitlist',
  // 00261: the vendor's term waitlist; each checks the caller is on the provider's team.
  'term_waitlist_roster', 'term_waitlist_counts', 'vendor_offer_term_place', 'vendor_tell_term_waitlist', 'vendor_remove_from_term_waitlist',
  // 00263: a parent leaving their own unpaid waitlist place on any class.
  'leave_waitlist',
  // 00264: slot groups. The combination quote only reads a published term's public numbers;
  // the rest check the caller themselves.
  'term_combo_quote', 'enrol_in_term_combo', 'join_term_combo_waitlist', 'vendor_swap_term_slot',
  // 00274: the parent's credit with a vendor, and recording a manual refund; each checks the caller.
  // term_credit_hold / term_credit_settle are service-role only and must NOT be listed.
  'term_credit_balance', 'vendor_mark_term_refund',
  // 00275: what a group effectively offers (reads a published term's public numbers, like term_quote).
  'term_slot_offer',
  // 00276: the parent's own make-up credit balances (reads auth.uid() only). Every function that moves the
  // money is service-role only.
  'my_make_up_credit',
]);

const sql = postgres({ ...parseDbUrl(process.env.SUPABASE_DB_URL), prepare: false, ssl: 'require', max: 1 });
try {
  const rows = await sql`
    select p.proname as name,
           pg_get_function_identity_arguments(p.oid) as args,
           p.prosecdef as definer,
           has_function_privilege('anon', p.oid, 'execute') as anon
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    -- extension-owned functions (pg_trgm and friends) are not ours
    left join pg_depend d on d.objid = p.oid and d.deptype = 'e'
    where n.nspname = 'public'
      and p.prokind = 'f'
      and d.objid is null
      -- a trigger function cannot be called outside a trigger
      and p.prorettype <> 'trigger'::regtype
      and (has_function_privilege('anon', p.oid, 'execute')
           or has_function_privilege('authenticated', p.oid, 'execute'))
    order by 1`;

  const unexpected = rows.filter((r) => !ALLOWED.has(r.name));
  if (unexpected.length === 0) {
    console.log(`ok: ${rows.length} functions are callable from the browser, all on the allowlist.`);
  } else {
    console.error(`${unexpected.length} function(s) callable from the browser that are not on the allowlist:\n`);
    for (const r of unexpected) {
      console.error(
        `  ${r.name}(${r.args})  [${r.anon ? 'anon + signed-in' : 'signed-in'}${r.definer ? ', security definer' : ''}]`
      );
    }
    console.error('\nRevoke each in a migration, or add it to ALLOWED if the apps call it and it checks its caller.');
    process.exitCode = 1;
  }
} catch (e) {
  console.error('check-exposed-functions failed:', e.message);
  process.exitCode = 2;
} finally {
  await sql.end();
}
