import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAuthedContext } from '@/lib/api-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { ensureTermChannel } from '@/lib/class-chat';

/**
 * Group chat for every family enrolled in a term ("Message families" on the vendor's Term enrolments tab,
 * issues sheet 4 Dec, row 75): one channel with each parent who holds a live enrolment in the term, plus the
 * provider's active staff. Families who have withdrawn are taken out each time it is opened.
 * Body: { term_id }
 */
export async function POST(request: Request) {
  const { term_id: termId } = (await request.json()) as { term_id?: string };
  if (!termId) return NextResponse.json({ error: 'term_id required' }, { status: 400 });

  const { user } = await getAuthedContext(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  // The generated types predate the term tables (as in app/api/terms/checkout).
  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data: term } = await admin.from('terms').select('provider_id').eq('id', termId).maybeSingle();
  if (!term?.provider_id) return NextResponse.json({ error: 'Term not found' }, { status: 404 });

  const { data: membership } = await admin
    .from('provider_members')
    .select('user_id')
    .eq('provider_id', term.provider_id)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();
  if (!membership) return NextResponse.json({ error: 'Not authorized for this provider' }, { status: 403 });

  // Families with a seat still held on the term (paid, or a free term).
  const { data: enrolments } = await admin.from('term_enrolments').select('id').eq('term_id', termId);
  const enrolmentIds = (enrolments ?? []).map((e) => e.id as string);
  const { data: seats } = enrolmentIds.length
    ? await admin
        .from('bookings')
        .select('user_id')
        .in('term_enrolment_id', enrolmentIds)
        .in('status', ['pending', 'confirmed', 'completed'])
    : { data: [] as { user_id: string | null }[] };
  const parentIds = [...new Set((seats ?? []).map((s) => s.user_id as string | null).filter((id): id is string => !!id))];
  if (!parentIds.length) {
    return NextResponse.json({ error: 'No families are enrolled in this term yet.' }, { status: 400 });
  }

  const res = await ensureTermChannel(admin, termId, parentIds, user.id);
  if (!res) return NextResponse.json({ error: 'Term not found' }, { status: 404 });
  return NextResponse.json({ channelId: res.channelId, memberCount: res.memberCount });
}
