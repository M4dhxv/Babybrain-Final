import type { SupabaseClient } from '@supabase/supabase-js';
import type { createAdminClient } from '@/lib/supabase/admin';

type Admin = ReturnType<typeof createAdminClient>;

/**
 * What one session costs, from the database's own session_price() — the same
 * rule the booking and waitlist triggers use to decide free vs paid, so a
 * checkout can't charge something they disagree with. Since 00258 that rule is
 * the activity's weekday price, then the session's own price, then the
 * activity's price. Returns null when the session is unknown.
 */
export async function sessionPrice(admin: Admin, sessionId: string): Promise<number | null> {
  const rpc = admin.rpc as unknown as (
    fn: 'session_price',
    args: { p_session: string },
  ) => PromiseLike<{ data: number | string | null; error: { message: string } | null }>;
  const { data, error } = await rpc.call(admin, 'session_price', { p_session: sessionId });
  if (error) throw new Error(`session_price failed: ${error.message}`);
  return data == null ? null : Number(data);
}

/**
 * Which of these bookings are a trial the activity offers on an ordinary date (00298), with what each costs
 * (the activity's trial price, not the session's). A term's trial (priced by the term) and a session the vendor
 * marked as a trial (00292, priced by the session) are not in it. Empty until 00298 is applied: nothing can be
 * booked that way before it is.
 */
export async function activityTrialPrices(admin: Admin, bookingIds: string[]): Promise<Map<string, number>> {
  const prices = new Map<string, number>();
  if (bookingIds.length === 0) return prices;
  // The columns are newer than the generated types.
  const { data, error } = await (admin as unknown as SupabaseClient)
    .from('bookings')
    .select('id, activity_sessions!inner(term_slot_id, is_trial, activities!inner(trial_price_cents))')
    .in('id', bookingIds)
    .eq('term_booking_kind', 'trial');
  if (error) {
    // 42703: a column that doesn't exist yet. Anything else must not price a trial as an ordinary seat.
    if (error.code === '42703') return prices;
    throw new Error(`trial price lookup failed: ${error.message}`);
  }
  type Row = { id: string; activity_sessions: { term_slot_id: string | null; is_trial: boolean; activities: { trial_price_cents: number } } };
  for (const r of (data ?? []) as unknown as Row[]) {
    const s = r.activity_sessions;
    if (!s.term_slot_id && !s.is_trial) prices.set(r.id, s.activities.trial_price_cents / 100);
  }
  return prices;
}

/** session_price() for several sessions at once (one round trip each, in parallel). */
export async function sessionPrices(admin: Admin, sessionIds: string[]): Promise<Map<string, number | null>> {
  const unique = [...new Set(sessionIds)];
  const prices = await Promise.all(unique.map((id) => sessionPrice(admin, id)));
  return new Map(unique.map((id, i) => [id, prices[i]]));
}
