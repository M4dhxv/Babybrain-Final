import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireProviderRole } from '@/lib/vendor';

/**
 * A vendor adds a BabyBrain parent (found by email with vendor_find_parent) to one session
 * (issues sheet, 7 Dec), through vendor_add_parent_booking (migration 00300):
 *   paid: true   paid outside BabyBrain: confirmed now under the parent's account, who is told.
 *                A full session gets one more place, as with a typed name.
 *   paid: false  the parent is asked to pay by card; the place is confirmed when they do.
 * Like a typed name, it is kept on BabyBrain only: nothing is written to Wix.
 * Body: { provider_id, session_id, parent_id, child_id?, paid }
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    provider_id?: string; session_id?: string; parent_id?: string; child_id?: string | null; paid?: boolean;
  };
  if (!body.provider_id || !body.session_id || !body.parent_id || typeof body.paid !== 'boolean') {
    return NextResponse.json({ error: 'provider_id, session_id, parent_id and paid are required' }, { status: 400 });
  }
  const auth = await requireProviderRole(request, body.provider_id, 'manager');
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const admin = createAdminClient();
  const { data, error } = await (admin as unknown as SupabaseClient)
    .rpc('vendor_add_parent_booking', {
      p_provider: body.provider_id,
      p_session_id: body.session_id,
      p_parent_id: body.parent_id,
      p_child_id: body.child_id ?? null,
      p_paid: body.paid,
    })
    .single();
  if (error) {
    // The function's own refusals are written for the vendor; anything else is ours to log.
    const refusal = error.code === 'P0001';
    if (!refusal) console.error('[vendor/bookings/parent] failed:', error.message);
    return NextResponse.json(
      { error: refusal ? error.message : 'Could not add the booking — please try again.' },
      { status: refusal ? 400 : 500 },
    );
  }
  const r = data as { booking_id: string; status: string; capacity_increased: boolean };
  return NextResponse.json({ ok: true, id: r.booking_id, status: r.status, capacity_increased: r.capacity_increased });
}
