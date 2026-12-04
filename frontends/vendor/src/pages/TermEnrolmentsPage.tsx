import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { CalendarRange, MessageSquare, UserPlus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { SelectField, Opt } from '@/components/ui/select-field';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/auth/AuthProvider';
import { useProviderQuery } from '@/lib/useProviderQuery';
import { apiPost, ApiError } from '@/lib/api';
import { PublishedTermTools, TermWithdrawals } from '@/components/TermsPanel';
import {
  findParentByEmail, fmtRange, isFlexible, slotDates, slotLabel, termStatus, useTerms, vendorEnrolInTerm,
  type FoundParent, type Term,
} from '@/lib/termsPreview';

/**
 * Term enrolments (issues sheet 4 Dec, rows 68, 73, 75, 76). A term's enrolments are bookings, so they
 * have their own tab instead of sitting under an activity's Manage schedule. Pick a term to see who is
 * enrolled, move or withdraw a family (with make-up credit), see who withdrew before it started and what
 * they got back, message every family, and add a family by hand.
 */
const hintCls = 'text-[13px] leading-snug text-gray-500';
const inputCls =
  'w-full h-11 px-4 border border-gray-300 rounded-xl text-[15px] font-medium text-gray-900 placeholder:font-normal placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-pink-300';

const STATUS_ORDER = { running: 0, upcoming: 1, closed: 2, ended: 3, draft: 4 } as const;
const STATUS_STYLE = {
  draft: 'bg-gray-100 text-gray-700',
  upcoming: 'bg-blue-100 text-blue-800',
  running: 'bg-green-100 text-green-800',
  closed: 'bg-amber-100 text-amber-900',
  ended: 'bg-gray-100 text-gray-500',
} as const;

const describeError = (e: unknown, fallback: string): string => {
  if (e instanceof ApiError) {
    if (e.status === 401) return 'Your session has expired. Please sign out and sign back in.';
    return e.message || fallback;
  }
  return (e as { message?: string })?.message || fallback;
};

const ageOf = (dob: string | null) => {
  if (!dob) return null;
  const b = new Date(dob);
  const now = new Date();
  const m = (now.getFullYear() - b.getFullYear()) * 12 + now.getMonth() - b.getMonth();
  return m < 24 ? `${m} mo` : `${Math.floor(m / 12)} yr`;
};

export default function TermEnrolmentsPage() {
  const { provider, role } = useAuth();
  const canManage = role === 'owner' || role === 'manager';
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const terms = useTerms();
  const { data: activities } = useProviderQuery<{ id: string; title: string }[]>(
    provider ? `term-enrolment-activities:${provider.id}` : null,
    async () => {
      const { data } = await supabase.from('activities').select('id, title').eq('provider_id', provider!.id);
      return (data ?? []) as { id: string; title: string }[];
    },
  );
  const titleOf = (t: Term) => activities?.find((a) => a.id === t.activityId)?.title ?? 'Activity';

  // Running terms first, then upcoming, then the rest; drafts last.
  const sorted = useMemo(
    () => [...terms].sort((a, b) => STATUS_ORDER[termStatus(a).key] - STATUS_ORDER[termStatus(b).key] || a.name.localeCompare(b.name)),
    [terms],
  );
  const wanted = params.get('term');
  const term = sorted.find((t) => t.id === wanted) ?? sorted.find((t) => t.status === 'published') ?? sorted[0] ?? null;
  const pick = (id: string) => setParams((p) => { p.set('term', id); return p; }, { replace: true });

  const [version, setVersion] = useState(0);
  const [adding, setAdding] = useState(false);
  const [chatBusy, setChatBusy] = useState(false);

  async function messageFamilies() {
    if (!term) return;
    setChatBusy(true);
    try {
      const { channelId } = await apiPost<{ channelId: string }>('/api/vendor/chat/term', { term_id: term.id });
      navigate(`/messages?channel=${channelId}`);
    } catch (e) {
      toast.error('Could not open the chat', { description: describeError(e, 'Please try again.') });
    }
    setChatBusy(false);
  }

  const status = term ? termStatus(term) : null;
  const dates = term ? term.slots.flatMap((s) => slotDates(s)).sort() : [];

  return (
    <div className="px-4 py-5 sm:px-8">
      <div className="mb-5">
        <h1 className="text-2xl font-bold text-gray-900">Term enrolments</h1>
        <p className="mt-1 text-sm text-gray-500">
          Who is enrolled in each term. Move or withdraw a family, see who withdrew before the term started and what
          they got back, message every family, or add a family yourself.
        </p>
      </div>

      {terms.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-gray-300 p-10 text-center">
          <CalendarRange className="mx-auto h-9 w-9 text-gray-300" />
          <p className="mt-3 text-base font-bold text-gray-800">No terms yet</p>
          <p className={cn('mx-auto mt-1 max-w-sm', hintCls)}>
            Create a term from an activity's Manage schedule, under Terms. Once it's published, its enrolments show here.
          </p>
          <Button onClick={() => navigate('/activities')} className="mt-4 h-10 rounded-xl px-4 text-sm font-bold gradient-primary text-white hover:opacity-90">
            Go to Activities
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="max-w-xl">
            <label className="mb-1.5 block text-sm font-semibold text-gray-800">Term</label>
            <SelectField value={term?.id ?? ''} onChange={pick} aria-label="Term" className="h-11 w-full rounded-xl border border-gray-300 px-4 text-[15px] font-medium">
              {sorted.map((t) => (
                <Opt key={t.id} value={t.id}>
                  {titleOf(t)} · {t.name || 'Untitled term'} ({termStatus(t).label})
                </Opt>
              ))}
            </SelectField>
          </div>

          {term && status && (
            <div className="rounded-2xl border border-gray-200 bg-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold text-gray-900">{term.name || 'Untitled term'}</h2>
                    <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-bold', STATUS_STYLE[status.key])}>{status.label}</span>
                  </div>
                  <p className="mt-0.5 text-sm text-gray-600">
                    {titleOf(term)}{dates.length > 0 ? ` · ${fmtRange(dates)}` : ''} · {term.slots.length} slot{term.slots.length === 1 ? '' : 's'}
                  </p>
                </div>
                {term.status === 'published' && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" disabled={chatBusy} onClick={messageFamilies} className="h-9 rounded-lg px-3 text-sm font-semibold">
                      <MessageSquare className="mr-1.5 h-4 w-4" /> {chatBusy ? 'Opening…' : 'Message families'}
                    </Button>
                    {canManage && (
                      <Button onClick={() => setAdding((v) => !v)} className="h-9 rounded-lg px-3 text-sm font-bold gradient-primary text-white hover:opacity-90">
                        <UserPlus className="mr-1.5 h-4 w-4" /> Add a family
                      </Button>
                    )}
                  </div>
                )}
              </div>

              {term.status !== 'published' ? (
                <p className="mt-4 rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-600">
                  This term is a draft. Publish it from the activity's Manage schedule, under Terms, to start taking enrolments.
                </p>
              ) : (
                <>
                  {adding && (
                    <AddFamily
                      key={`add-${term.id}`}
                      term={term}
                      onDone={() => { setAdding(false); setVersion((v) => v + 1); }}
                      onCancel={() => setAdding(false)}
                    />
                  )}
                  <PublishedTermTools key={term.id} place="enrolments" term={term} version={version} />
                </>
              )}
            </div>
          )}

          {term && term.status === 'published' && <TermWithdrawals key={`w-${term.id}-${version}`} termIds={[term.id]} showEmpty />}
        </div>
      )}
    </div>
  );
}

/**
 * Add a family to the whole term (00288). The parent needs a BabyBrain account: find them by their exact
 * email, pick the child and the slot (one from each group on a "Multiple per week" term), then either
 * record that they paid outside BabyBrain (enrolled now) or email them a link to enrol and pay.
 */
function AddFamily({ term, onDone, onCancel }: { term: Term; onDone: () => void; onCancel: () => void }) {
  const { provider } = useAuth();
  const flexible = isFlexible(term);
  const [email, setEmail] = useState('');
  const [found, setFound] = useState<FoundParent | null | undefined>(undefined);
  const [childId, setChildId] = useState<string>('');
  const groups = flexible ? term.groups : [{ id: '', name: '' }];
  const slotsIn = (groupId: string) => term.slots.filter((s) => !flexible || s.groupId === groupId);
  const [slotFor, setSlotFor] = useState<Record<string, string>>(() =>
    Object.fromEntries(groups.map((g) => [g.id, slotsIn(g.id)[0]?.id ?? ''])),
  );
  const [paid, setPaid] = useState<'paid' | 'link'>('paid');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function find() {
    if (!provider || !email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const p = await findParentByEmail(provider.id, email);
      setFound(p);
      setChildId(p?.children[0]?.id ?? '');
    } catch (e) {
      setError(describeError(e, 'Could not look that email up.'));
    }
    setBusy(false);
  }

  async function submit() {
    if (!found) return;
    const slots = groups.map((g) => slotFor[g.id]).filter(Boolean);
    if (slots.length !== groups.length) { setError(flexible ? 'Pick a slot in each group.' : 'Pick a slot.'); return; }
    if (found.children.length > 0 && !childId) { setError('Pick the child.'); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await vendorEnrolInTerm(slots, found.parentId, childId || null, paid === 'paid');
      const child = found.children.find((c) => c.id === childId)?.name ?? 'The family';
      toast.success(
        r === 'enrolled'
          ? `${child} is enrolled in ${term.name}. The family has been told.`
          : `${found.parentName ?? 'The parent'} has been sent a link to enrol ${child} and pay.`,
        r === 'offered' ? { description: 'They show on the waitlist as "Offered by you" until they pay.' } : undefined,
      );
      onDone();
    } catch (e) {
      setError(describeError(e, 'Could not add the family.'));
    }
    setBusy(false);
  }

  return (
    <div className="mt-4 space-y-4 rounded-xl border-2 border-[#FA4D8D] bg-white p-4">
      <div>
        <p className="text-base font-bold text-gray-900">Add a family to {term.name}</p>
        <p className={hintCls}>They're booked onto every session left in the term. The parent needs a BabyBrain account.</p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[16rem] flex-1">
          <label className="mb-1.5 block text-sm font-semibold text-gray-800">Parent's email</label>
          <input
            className={inputCls}
            type="email"
            value={email}
            placeholder="The email they sign in with"
            onChange={(e) => { setEmail(e.target.value); setFound(undefined); }}
            onKeyDown={(e) => { if (e.key === 'Enter') find(); }}
          />
        </div>
        <Button variant="outline" disabled={busy || !email.trim()} onClick={find} className="h-11 rounded-xl px-4 text-sm font-semibold">
          Find
        </Button>
      </div>

      {found === null && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          No BabyBrain account uses that email. Ask the parent to sign up (or check the email they use), then try again.
        </p>
      )}

      {found && (
        <>
          <div>
            <p className="text-sm font-semibold text-gray-800">{found.parentName ?? 'Parent'} · {email.trim()}</p>
            {found.children.length === 0 ? (
              <p className={hintCls}>No children on their profile, so the place is booked in the parent's name.</p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Child">
                {found.children.map((c) => (
                  <label key={c.id} className={cn('flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold', childId === c.id ? 'border-[#FA4D8D] bg-pink-50 text-gray-900' : 'border-gray-300 text-gray-700')}>
                    <input type="radio" name="add-child" checked={childId === c.id} onChange={() => setChildId(c.id)} className="h-4 w-4 accent-[#FA4D8D]" />
                    {c.name}{ageOf(c.dob) ? <span className="text-xs font-normal text-gray-500">{ageOf(c.dob)}</span> : null}
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {groups.map((g) => (
              <div key={g.id || 'slot'}>
                <label className="mb-1.5 block text-sm font-semibold text-gray-800">{flexible ? `Slot · ${g.name || 'Group'}` : 'Slot'}</label>
                <SelectField
                  value={slotFor[g.id] ?? ''}
                  onChange={(v) => setSlotFor((m) => ({ ...m, [g.id]: v }))}
                  aria-label={flexible ? `Slot in ${g.name}` : 'Slot'}
                  className="h-11 w-full rounded-xl border border-gray-300 px-4 text-[15px] font-medium"
                >
                  {slotsIn(g.id).map((s) => <Opt key={s.id} value={s.id}>{slotLabel(s)}</Opt>)}
                </SelectField>
              </div>
            ))}
          </div>

          <div className="space-y-2" role="radiogroup" aria-label="Payment">
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input type="radio" name="add-paid" checked={paid === 'paid'} onChange={() => setPaid('paid')} className="mt-0.5 h-4 w-4 accent-[#FA4D8D]" />
              <span><span className="font-semibold text-gray-900">Paid outside BabyBrain</span><br /><span className={hintCls}>Enrolled straight away at the term's price. The family gets the usual enrolment email.</span></span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input type="radio" name="add-paid" checked={paid === 'link'} onChange={() => setPaid('link')} className="mt-0.5 h-4 w-4 accent-[#FA4D8D]" />
              <span><span className="font-semibold text-gray-900">Send them a link to pay</span><br /><span className={hintCls}>They're emailed a link to enrol and pay by card. The place is theirs even if the slot fills up.</span></span>
            </label>
          </div>
        </>
      )}

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{error}</p>}

      <div className="flex gap-2">
        {found && (
          <Button disabled={busy} onClick={submit} className="h-9 rounded-lg px-4 text-sm font-bold gradient-primary text-white hover:opacity-90">
            {busy ? 'Saving…' : paid === 'paid' ? 'Enrol' : 'Send link'}
          </Button>
        )}
        <Button variant="outline" onClick={onCancel} className="h-9 rounded-lg px-4 text-sm font-semibold">Cancel</Button>
      </div>
    </div>
  );
}
