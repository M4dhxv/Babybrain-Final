import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Gift, Pencil } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/auth/AuthProvider';
import { useDeepLinkHighlight } from '@/lib/useDeepLinkHighlight';
import { useProviderQuery } from '@/lib/useProviderQuery';
import { TableRowsSkeleton, RefreshBar } from '@/components/Skeletons';
import { SelectField, Opt } from '@/components/ui/select-field';
import { DatePicker } from '@/components/ui/date-picker';

/**
 * The make-up tokens table's column tracks. Header and body rows are separate grids, so the
 * track list is shared to keep them in step, and every track is
 * `minmax(0, …)` rather than a bare `Nfr` — a bare fr floors at min-content,
 * so one long class title or family name widened that row's track and left the row
 * misaligned against the header. `gap-x-4` keeps neighbouring values from
 * sitting flush. Same fix as the activities table.
 */
const TOKEN_COLS =
  'grid min-w-[900px] gap-x-4 grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,0.8fr)]';

type Token = {
  token_id: string;
  child_name: string;
  parent_name: string;
  origin_activity_title: string | null;
  origin_session_at: string | null;
  status: 'issued' | 'redeemed' | 'expired';
  created_at: string;
  expires_at: string | null;
  /** 00255: issued automatically when a booking was cancelled, not by the vendor. */
  auto_issued?: boolean;
  /** 00276: a token is money. What it was issued for and what is left, in cents. */
  amount_cents: number;
  balance_cents: number;
  /** 00288: where it came from, when that isn't a plain cancelled class. Absent on a database without 00288. */
  origin_kind?: 'term_withdrawal' | 'term_whole' | 'term_session' | 'payment' | null;
  origin_term_name?: string | null;
  /** 00288: made from the parent's own card payment, so its expiry can't be set. */
  expiry_locked?: boolean;
};

/** Credit that paid for a booking and went back to its token when that booking was cancelled (00276
 *  'returned' spends): one line per cancellation (sheet 7 Dec rows 100/101). Nothing new is issued, so
 *  without this the token's balance went up with no trace of why. */
type CreditReturn = { key: string; tokenId: string; at: string; cents: number; titles: string[]; sessionAt: string | null; sessions: number };
type ReturnedSpend = {
  token_id: string; amount_cents: number; returned_at: string | null;
  bookings?: { activity_sessions: { starts_at: string; activities: { title: string } | null } | null } | null;
};

/** Plain array (the query cache keeps results as JSON), newest first. */
async function fetchCreditReturns(providerId: string): Promise<CreditReturn[]> {
  const read = (cols: string) =>
    (supabase as unknown as SupabaseClient)
      .from('make_up_token_spends').select(cols).eq('provider_id', providerId).eq('status', 'returned').limit(1000);
  let { data, error } = await read('token_id, amount_cents, returned_at, bookings(activity_sessions(starts_at, activities(title)))');
  if (error) ({ data, error } = await read('token_id, amount_cents, returned_at'));
  const out = new Map<string, CreditReturn[]>();
  if (error) return [];
  for (const x of (data ?? []) as unknown as ReturnedSpend[]) {
    if (!x.returned_at) continue;
    const list = out.get(x.token_id) ?? [];
    // The seats of one booking (or a whole term) come back in one transaction, so they share returned_at.
    let line = list.find((l) => l.at === x.returned_at);
    if (!line) { line = { key: `${x.token_id}:${x.returned_at}`, tokenId: x.token_id, at: x.returned_at, cents: 0, titles: [], sessionAt: null, sessions: 0 }; list.push(line); }
    line.cents += x.amount_cents ?? 0;
    line.sessions += 1;
    const ses = x.bookings?.activity_sessions;
    const title = ses?.activities?.title;
    if (title && !line.titles.includes(title)) line.titles.push(title);
    if (ses?.starts_at && (!line.sessionAt || ses.starts_at < line.sessionAt)) line.sessionAt = ses.starts_at;
    out.set(x.token_id, list);
  }
  return [...out.values()].flat().sort((a, b) => b.at.localeCompare(a.at));
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

// 'Redeemed' = fully spent (nothing left of it).
const statusFilters = ['All', 'Issued', 'Redeemed', 'Expired'] as const;

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric' });

/** `expires_at` as a Singapore-local YYYY-MM-DD, for seeding the <input type="date">. */
const toDateInput = (iso: string) =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });

const statusBadge = (s: string) => cn(
  'inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full capitalize',
  s === 'issued' ? 'bg-blue-300 text-blue-800' : s === 'redeemed' ? 'bg-green-300 text-green-800' : 'bg-gray-100 text-gray-500'
);

export default function MakeUpTokensPage() {
  const { provider, role } = useAuth();
  const navigate = useNavigate();
  const canManage = role === 'owner' || role === 'manager';
  const { data, loading, refreshing, refetch } = useProviderQuery<Token[]>(
    provider ? `make-up-tokens:${provider.id}` : null,
    async () => {
      const { data: rows } = await supabase.rpc('provider_make_up_tokens', { p_provider: provider!.id, p_include_auto: true });
      return (rows ?? []) as Token[];
    },
  );
  const tokens = data ?? [];
  const { data: returnsData } = useProviderQuery<CreditReturn[]>(
    provider ? `make-up-returns:${provider.id}` : null,
    () => fetchCreditReturns(provider!.id),
  );
  const returns = useMemo(() => {
    const m = new Map<string, CreditReturn[]>();
    for (const r of returnsData ?? []) m.set(r.tokenId, [...(m.get(r.tokenId) ?? []), r]);
    return m;
  }, [returnsData]);
  const [filter, setFilter] = useState<typeof statusFilters[number]>('All');
  const highlightId = useDeepLinkHighlight('token', !loading && tokens.length > 0, () => setFilter('All'));

  // Inline expiry editor — one token open at a time. Issuance already lets you
  // set a bespoke expiry (BookingsPage); this is the same control for a token
  // that's already out, so a date can be pushed back or pulled in after the fact.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expiryMode, setExpiryMode] = useState<string>('none');
  const [expiryDate, setExpiryDate] = useState<string>('');
  const [savingExpiry, setSavingExpiry] = useState(false);
  const [expiryError, setExpiryError] = useState<string | null>(null);

  // A token past its expiry that's still marked "issued" reads as active but
  // isn't — flag it here rather than waiting on a cron job to flip the status.
  const isExpired = (t: Token) => t.status === 'issued' && !!t.expires_at && new Date(t.expires_at) < new Date();
  const effectiveStatus = (t: Token) => (isExpired(t) ? 'expired' : t.status);

  const visible = useMemo(
    () => (filter === 'All' ? tokens : tokens.filter((t) => effectiveStatus(t) === filter.toLowerCase())),
    [tokens, filter]
  );

  // Money, not counts (00276): what families can still spend with you, what they have spent, and what
  // lapsed unspent.
  const totals = useMemo(() => {
    const c = { outstanding: 0, outstandingTokens: 0, spent: 0, lapsed: 0 };
    tokens.forEach((t) => {
      const st = effectiveStatus(t);
      c.spent += Math.max(t.amount_cents - t.balance_cents, 0);
      if (st === 'issued') { c.outstanding += t.balance_cents; c.outstandingTokens++; }
      else if (st === 'expired') c.lapsed += t.balance_cents;
    });
    return c;
  }, [tokens]);

  function startEdit(t: Token) {
    setEditingId(t.token_id);
    setExpiryError(null);
    if (t.expires_at) {
      setExpiryMode('custom');
      setExpiryDate(toDateInput(t.expires_at));
    } else {
      setExpiryMode('none');
      setExpiryDate('');
    }
  }

  function cancelEdit() {
    setEditingId(null);
    setExpiryError(null);
  }

  /** The chosen expiry as an ISO instant, or null for a token that never expires. */
  function resolveExpiresAt(): string | null | 'invalid' {
    if (expiryMode === 'none') return null;
    if (expiryMode === 'custom') {
      if (!expiryDate) return 'invalid';
      // End of the chosen day in Singapore time, so a token dated "today" is
      // still usable for the rest of today.
      const d = new Date(`${expiryDate}T23:59:59+08:00`);
      if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) return 'invalid';
      return d.toISOString();
    }
    return new Date(Date.now() + Number(expiryMode) * 864e5).toISOString();
  }

  async function saveExpiry(t: Token) {
    setExpiryError(null);
    const expiresAt = resolveExpiresAt();
    if (expiresAt === 'invalid') {
      setExpiryError('Pick an expiry date in the future.');
      return;
    }
    setSavingExpiry(true);
    // A future (or absent) expiry means the token is live again — clear a
    // stale 'expired' status the cron job may have already stamped on.
    const status = t.status === 'expired' ? 'issued' : t.status;
    const { error } = await supabase
      .from('make_up_tokens')
      .update({ expires_at: expiresAt, status })
      .eq('id', t.token_id);
    setSavingExpiry(false);
    if (error) {
      setExpiryError(error.message);
      return;
    }
    setEditingId(null);
    refetch();
  }

  return (
    <div className="relative">
      {refreshing && <RefreshBar />}
      <div className="flex items-center justify-between px-4 py-5 sm:px-8">
        <div className="w-full text-center sm:w-auto sm:text-left">
          <h1 className="text-2xl font-bold text-gray-900">Make-up tokens</h1>
          <p className="text-sm text-gray-500 mt-1">Make-up tokens are money a family has with you. They can spend it on anything you offer (a session, a pack, extra people) and pay any difference by card. Tokens marked Automatic were given when a booking was cancelled or a family withdrew from a term. You can set or change the expiry of any token that hasn't been spent.</p>
        </div>
      </div>

      <div className="px-4 pb-8 sm:px-8">
        <div className="mb-6 grid grid-cols-3 gap-3 sm:gap-4">
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-2xl font-bold text-gray-900">{dollars(totals.outstanding)}</div>
            <div className="text-sm text-gray-500">Outstanding ({totals.outstandingTokens} token{totals.outstandingTokens === 1 ? '' : 's'})</div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-2xl font-bold text-gray-900">{dollars(totals.spent)}</div>
            <div className="text-sm text-gray-500">Spent with you</div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-2xl font-bold text-gray-900">{dollars(totals.lapsed)}</div>
            <div className="text-sm text-gray-500">Expired unspent</div>
          </div>
        </div>

        <p className="mb-4 text-xs text-gray-500">
          Issue a new token from <button onClick={() => navigate('/bookings')} className="font-medium text-[#FA4D8D] hover:underline">Bookings</button> — select a child's booking → "Issue make-up token". The token is worth what that booking cost.
        </p>

        <div className="mb-4 flex w-full rounded-xl border border-gray-200 bg-white p-1 sm:inline-flex sm:w-auto">
          {statusFilters.map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                'h-8 flex-1 px-3 text-sm font-medium rounded-lg transition-colors sm:flex-none',
                filter === f ? 'bg-pink-50 text-[#FA4D8D]' : 'text-gray-600 hover:bg-gray-100'
              )}
            >
              {f}
            </button>
          ))}
        </div>

        {loading && <TableRowsSkeleton cols={6} count={6} />}

        {!loading && (
          <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
            <div className={cn(TOKEN_COLS, 'px-5 py-3 bg-gray-50 text-xs font-medium text-gray-500')}>
              <div>Family</div><div>Original session</div><div>Worth</div><div>Status</div><div>Issued</div><div>Expires</div>
            </div>
            {visible.map((t) => {
              // Sheet 4 Dec, rows 69/72/74 (00288): any unspent token's expiry can be set, automatic ones too,
              // except a token made from the family's own card payment. A database without 00288 doesn't say
              // which those are, so there the old rule stays (automatic tokens can't be changed).
              const has288 = t.expiry_locked !== undefined;
              const editable = canManage && t.status !== 'redeemed' && (has288 ? !t.expiry_locked : !t.auto_issued);
              return (
                <div key={t.token_id} id={`dl-${t.token_id}`} className={cn('transition-all duration-500', highlightId === t.token_id && 'bg-pink-50 ring-2 ring-inset ring-[#FA4D8D]')}>
                  <div className={cn(TOKEN_COLS, 'px-5 py-3 border-t border-gray-100 items-center')}>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-sm font-medium text-gray-900">
                        <Gift className="h-3.5 w-3.5 flex-shrink-0 text-gray-400" />
                        {t.child_name}
                      </div>
                      <div className="text-xs text-gray-500 truncate">{t.parent_name}</div>
                      {t.auto_issued && <span className="mt-0.5 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">Automatic</span>}
                    </div>
                    <div className="min-w-0 text-sm text-gray-700 break-words">
                      {t.origin_activity_title ?? <span className="text-gray-400">—</span>}
                      {t.origin_kind === 'term_withdrawal' ? (
                        <div className="text-xs text-gray-500">Withdrew from {t.origin_term_name ?? 'a term'}</div>
                      ) : t.origin_kind === 'term_whole' ? (
                        // 00290: the credit for several sessions of one place cancelled together, as one token.
                        <div className="text-xs text-gray-500">{t.origin_term_name ?? 'Term'} · whole term</div>
                      ) : (
                        <>
                          {t.origin_term_name && <div className="text-xs text-gray-500">{t.origin_term_name}</div>}
                          {t.origin_session_at && <div className="text-xs text-gray-500">{fmtDate(t.origin_session_at)}</div>}
                        </>
                      )}
                      {t.origin_kind === 'payment' && <div className="text-xs text-gray-500">From the family's payment</div>}
                    </div>
                    <div className="text-sm text-gray-900">
                      {t.amount_cents <= 0 ? <span className="text-gray-400">—</span> : dollars(t.amount_cents)}
                      {t.amount_cents > 0 && t.balance_cents !== t.amount_cents && (
                        <div className="text-xs text-gray-500">{dollars(t.balance_cents)} left</div>
                      )}
                    </div>
                    <div><span className={statusBadge(effectiveStatus(t))}>{effectiveStatus(t)}</span></div>
                    <div className="text-xs text-gray-500">{fmtDate(t.created_at)}</div>
                    <div className="text-xs text-gray-500">
                      {editable ? (
                        <button
                          onClick={() => (editingId === t.token_id ? cancelEdit() : startEdit(t))}
                          className="inline-flex items-center gap-1 text-left text-[#FA4D8D] hover:underline"
                          title="Edit expiry"
                        >
                          {t.expires_at ? fmtDate(t.expires_at) : 'Set expiry'}
                          <Pencil className="h-3 w-3 flex-shrink-0" />
                        </button>
                      ) : (
                        <span title={t.expiry_locked ? "Made from the family's own payment, so it doesn't expire." : undefined}>
                          {t.expires_at ? fmtDate(t.expires_at) : t.expiry_locked ? 'Never' : '—'}
                        </span>
                      )}
                    </div>
                  </div>
                  {(returns.get(t.token_id) ?? []).map((r) => (
                    <div key={r.key} className={cn(TOKEN_COLS, 'items-center bg-emerald-50/60 px-5 py-2 text-xs text-gray-600')}>
                      <div className="font-medium text-emerald-800">↩ Credit returned</div>
                      <div className="min-w-0 break-words">
                        {r.titles.length ? r.titles.join(', ') : 'A booking'} cancelled
                        {r.sessions > 1 ? ` · ${r.sessions} sessions` : r.sessionAt ? ` · ${fmtDate(r.sessionAt)}` : ''}
                      </div>
                      <div className="font-medium text-emerald-800">+{dollars(r.cents)}</div>
                      <div>back in balance</div>
                      <div>{fmtDate(r.at)}</div>
                      <div />
                    </div>
                  ))}
                  {editingId === t.token_id && (
                    <div className="border-t border-gray-100 bg-gray-50 px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-gray-500">Expires</span>
                        <SelectField
                          value={expiryMode}
                          onChange={setExpiryMode}
                          aria-label="Expires"
                          className="px-2 py-1 text-xs text-gray-700"
                        >
                          <Opt value="30">in 30 days</Opt>
                          <Opt value="60">in 60 days</Opt>
                          <Opt value="90">in 90 days</Opt>
                          <Opt value="180">in 6 months</Opt>
                          <Opt value="365">in 12 months</Opt>
                          <Opt value="custom">on a set date…</Opt>
                          <Opt value="none">never</Opt>
                        </SelectField>
                        {expiryMode === 'custom' && (
                          <DatePicker
                            value={expiryDate}
                            onChange={setExpiryDate}
                            aria-label="Token expiry date"
                            className="px-2 py-1 text-xs text-gray-700"
                          />
                        )}
                        <button
                          onClick={() => saveExpiry(t)}
                          disabled={savingExpiry}
                          className="rounded-lg bg-[#FA4D8D] px-3 py-1 text-xs font-medium text-white hover:bg-[#e23f7c] disabled:opacity-60"
                        >
                          {savingExpiry ? 'Saving…' : 'Save'}
                        </button>
                        <button
                          onClick={cancelEdit}
                          className="rounded-lg border border-gray-200 px-3 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100"
                        >
                          Cancel
                        </button>
                        {expiryError && <span className="text-xs font-medium text-red-600">{expiryError}</span>}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {visible.length === 0 && (
              <div className="px-5 py-8 text-center text-sm text-gray-400">
                {filter === 'All' ? 'No make-up tokens issued yet.' : `No ${filter.toLowerCase()} tokens.`}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
