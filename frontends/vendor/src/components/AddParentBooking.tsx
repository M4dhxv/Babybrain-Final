import { useState } from 'react';
import { toast } from 'sonner';
import { apiPost } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ageOf, findParentByEmail, type FoundParent } from '@/lib/termsPreview';

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/**
 * "BabyBrain parent" in the Bookings page's Add booking panel (issues sheet, 7 Dec): find a parent by the email they
 * sign in with, pick the child, then record that they paid outside BabyBrain or ask them to pay by card. The same
 * steps as adding a family to a term (TermEnrolmentsPage), for one session.
 */
export function AddParentBooking({ providerId, sessionId, slotIsFull, wixNote, onDone, onCancel }: {
  providerId: string;
  sessionId: string;
  /** A full BabyBrain session: a paid booking raises its capacity by one. */
  slotIsFull: boolean;
  /** Set for a Wix-linked class: the booking is not written to Wix. */
  wixNote: string | null;
  onDone: (result: { capacityIncreased: boolean }) => void;
  onCancel: () => void;
}) {
  const [email, setEmail] = useState('');
  const [found, setFound] = useState<FoundParent | null | undefined>(undefined);
  const [childId, setChildId] = useState('');
  const [pay, setPay] = useState<'paid' | 'link'>('paid');
  const [busy, setBusy] = useState<'find' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function find() {
    if (!email.trim() || busy) return;
    setBusy('find');
    setError(null);
    try {
      const p = await findParentByEmail(providerId, email);
      setFound(p);
      setChildId(p?.children[0]?.id ?? '');
    } catch (e) {
      setError(errorText(e, 'Could not look that email up.'));
    }
    setBusy(null);
  }

  async function submit() {
    if (!found || busy) return;
    setBusy('save');
    setError(null);
    try {
      const r = await apiPost<{ status: string; capacity_increased: boolean }>('/api/vendor/bookings/parent', {
        provider_id: providerId, session_id: sessionId, parent_id: found.parentId, child_id: childId || null, paid: pay === 'paid',
      });
      const who = found.children.find((c) => c.id === childId)?.name ?? found.parentName ?? 'The parent';
      if (r.status === 'invited') {
        toast.success(`${found.parentName ?? 'The parent'} has been asked to pay for ${who === found.parentName ? 'this session' : `${who}'s place`}.`, {
          description: 'They show on the Waitlist tab as "Invited" until they pay.',
        });
      } else {
        toast.success(`${who} is booked. The parent has been told.`, {
          description: [r.capacity_increased ? 'The capacity went up by one.' : null, wixNote].filter(Boolean).join(' ') || undefined,
        });
      }
      onDone({ capacityIncreased: r.capacity_increased });
    } catch (e) {
      setError(errorText(e, 'Could not add the booking.'));
      setBusy(null);
    }
  }

  const option = (value: 'paid' | 'link', title: string, hint: string) => (
    <label className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input type="radio" name="add-parent-pay" checked={pay === value} onChange={() => setPay(value)} className="mt-0.5 h-4 w-4 accent-[#FA4D8D]" />
      <span>
        <span className="font-medium text-gray-900">{title}</span>
        <span className="block text-xs text-gray-500">{hint}</span>
      </span>
    </label>
  );

  return (
    <div>
      <p className="mb-3 text-xs text-gray-500">
        Book a parent who has a BabyBrain account. The booking shows on their profile and they are told by email.
      </p>
      {wixNote && <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{wixNote}</div>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <label htmlFor="add-parent-email" className="mb-1 block text-xs font-medium text-gray-600">Parent's email</label>
          <input
            id="add-parent-email"
            type="email"
            value={email}
            placeholder="The email they sign in with"
            onChange={(e) => { setEmail(e.target.value); setFound(undefined); setError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') void find(); }}
            className="h-9 w-full rounded-lg border border-gray-300 px-3 text-sm"
          />
        </div>
        <button type="button" onClick={() => void find()} disabled={!email.trim() || busy !== null} className="h-9 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          {busy === 'find' ? 'Finding…' : 'Find'}
        </button>
      </div>

      {found === null && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          No BabyBrain account uses that email. Check it with the parent, or use "Type a name" to add them without an account.
        </p>
      )}

      {found && (
        <div className="mt-4 space-y-4">
          <div>
            <p className="text-sm font-semibold text-gray-900">{found.parentName ?? 'Parent'}</p>
            {found.children.length === 0 ? (
              <p className="text-xs text-gray-500">No children on their profile, so the place is booked in the parent's name.</p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Child">
                {found.children.map((c) => (
                  <label key={c.id} className={cn('flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium', childId === c.id ? 'border-[#FA4D8D] bg-pink-50 text-gray-900' : 'border-gray-200 text-gray-700 hover:bg-gray-50')}>
                    <input type="radio" name="add-parent-child" checked={childId === c.id} onChange={() => setChildId(c.id)} className="h-4 w-4 accent-[#FA4D8D]" />
                    {c.name}
                    {ageOf(c.dob) && <span className="text-xs font-normal text-gray-500">{ageOf(c.dob)}</span>}
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-2" role="radiogroup" aria-label="Payment">
            {option('paid', 'Paid outside BabyBrain', slotIsFull
              ? 'Booked now. This session is full, so its capacity goes up by one; the waitlist is not offered the place.'
              : 'Booked now, and the place is taken off the spaces left.')}
            {option('link', 'Ask them to pay on BabyBrain', 'They get an email with a link to pay by card. They show on the Waitlist tab as "Invited" and the place is only confirmed once they pay.')}
          </div>
          <p className="text-xs text-gray-500">Parents added here aren't asked to accept your terms or answer your booking questions, so collect those yourself.</p>
        </div>
      )}

      {error && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

      <div className="mt-4 flex flex-wrap gap-3">
        {found && (
          <button type="button" onClick={() => void submit()} disabled={busy !== null} className="h-9 rounded-lg bg-[#FA4D8D] px-4 text-sm font-medium text-white disabled:opacity-50">
            {busy === 'save' ? 'Saving…' : pay === 'link' ? 'Send payment request' : slotIsFull ? 'Increase the capacity and book' : 'Book'}
          </button>
        )}
        <button type="button" onClick={onCancel} className="h-9 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
      </div>
    </div>
  );
}
