import { SessionAddOns } from '@/components/SessionAddOns';
import { AddParentBooking } from '@/components/AddParentBooking';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { LoadingRows } from '@/components/Skeletons';
import { useNavigate, useSearchParams} from 'react-router-dom';
import {
  CalendarDays, Search, UserPlus, MessageSquare, Shield, CalendarCheck,
  Clock, Baby, Info, Check, X, Save, Gift, FileCheck, User as UserIcon,
  Pencil, Trash2, XCircle, Download, ListFilter, Table2,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { RainbowLoader } from '@/components/ui/rainbow-loader';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { supabase } from '@/lib/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cacheGet, cacheSet } from '@/lib/queryCache';
import { apiGet, apiPost, apiDelete, ApiError } from '@/lib/api';
import { computeWixAwareCapacity, isHeldBookingStatus } from '@/lib/wixCapacity';
import { useAuth } from '@/auth/AuthProvider';
import { SelectField, Opt } from '@/components/ui/select-field';
import { DatePicker } from '@/components/ui/date-picker';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import BookingsTable from '@/components/BookingsTable';
import { EmptyState } from '@/components/EmptyState';
import { BOUTIQUE } from '@/lib/look';

/**
 * The class roster table's column tracks. Header and body rows are separate grids, so the
 * track list is shared to keep them in step, and every track is
 * `minmax(0, …)` rather than a bare `Nfr` — a bare fr floors at min-content,
 * so one long child name widened that row's track and left the row
 * misaligned against the header. `gap-x-4` keeps neighbouring values from
 * sitting flush. Same fix as the activities table.
 */
const ROSTER_COLS =
  'grid min-w-[570px] gap-x-4 grid-cols-[minmax(0,0.5fr)_minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1fr)]';

const bookingsTabs = ['Bookings', 'Waitlist', 'Attendance'];
// Wix Events and Wix COURSE enrolments have no BabyBrain waitlist (migration
// 00107) — Wix owns their capacity — so the Waitlist roster tab is hidden for
// a session belonging to one of these.
const NO_WAITLIST_WIX_TYPES = ['EVENT', 'COURSE'];
// A booking added here is never written to Wix (see addManualBooking). The
// client's own wording (30 Sep), used wherever a Wix-linked one is made.
const WIX_MANUAL_BOOKING_NOTE =
  "This is a Wix-linked activity. The booking is saved on BabyBrain only — it won't appear in Wix, so please manually add it in if you need availability to be reflected on Wix.";
const PALETTE = ['bg-pink-300 text-pink-800', 'bg-blue-300 text-blue-800', 'bg-yellow-300 text-yellow-800', 'bg-purple-300 text-purple-800', 'bg-green-300 text-green-800'];

const sgDateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-SG', { timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
// YYYY-MM-DD in Singapore time — matches what a <input type="date"> both
// stores and expects, so a session's calendar day (not just its UTC one,
// which can differ around midnight SGT) can be compared against the filter.
const sgDateKey = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
// Start of a Singapore-time calendar day as a UTC ISO string. SGT is a fixed
// UTC+8 (no DST), so 00:00 SGT is 16:00 UTC the day before. The default
// session picker starts here — "today" stays in the list all day, even after
// a slot's time has passed, so the vendor can still work its roster.
const sgStartOfDayIso = (key: string) => new Date(`${key}T00:00:00+08:00`).toISOString();
const sgTodayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
// `key` shifted by `days` (negative = earlier), still a SGT YYYY-MM-DD.
const sgKeyShift = (key: string, days: number) => {
  const d = new Date(`${key}T00:00:00+08:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Singapore' });
};
// How far back the date filter can reach.
const PAST_FILTER_DAYS = 30;

/* The date filter and the chosen session are the vendor's working context on
   this page. A full-page refresh used to drop both, bouncing them back to
   today's first session mid-roster. They're now stashed in sessionStorage and
   read back — but ONLY when the page was genuinely reloaded (performance
   navigation type 'reload'). Arriving here from another route instead clears
   the stash and starts fresh, so "keep the filter on refresh" and "reset the
   filter when the page changes" stay independent of each other. */
const BOOKINGS_FILTER_KEY = 'bb.vendor.bookings.filter';
type BookingsFilterStash = { dateFilter?: string; sessionId?: string };
function wasReloaded(): boolean {
  try {
    const [nav] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    return nav?.type === 'reload';
  } catch {
    return false;
  }
}
function readBookingsFilterStash(): BookingsFilterStash {
  if (!wasReloaded()) {
    try { sessionStorage.removeItem(BOOKINGS_FILTER_KEY); } catch { /* ignore */ }
    return {};
  }
  try {
    return JSON.parse(sessionStorage.getItem(BOOKINGS_FILTER_KEY) || '{}') as BookingsFilterStash;
  } catch {
    return {};
  }
}
const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const ageLabel = (m: number | null) => (m == null ? '' : m < 24 ? `${m} months` : `${Math.round(m / 12)} years`);

type SessionOpt = {
  id: string; starts_at: string; capacity: number | null; title: string;
  // Who's taking it and where. Typed in by the vendor for a site-native
  // session; imported from Wix by importWixSessionStaff (lib/wix/sync.ts) for
  // a Wix-sourced one, so a Wix vendor's roster names the instructor too.
  teacher_name: string | null; studio: string | null;
  // Wix's own last-known remaining count for a Wix slot — lets the Wix-class
  // capacity readout show Wix's real filled figure, not just our local rows.
  wix_remaining_capacity: number | null;
  // Only trust wix_remaining_capacity above when the slot is actually
  // Wix-materialized (see lib/wixCapacity.ts) — null for a site-native session.
  wix_slot_key: string | null;
  // The session itself was cancelled (dropped on Wix, or re-keyed after a moved
  // appointment was cancelled) but it still holds cancelled bookings. Only
  // listed while the Cancelled / All filter is on, so those bookings stay
  // reachable instead of vanishing with the session.
  cancelled?: boolean;
};
type PickerSnapshot = {
  opts: SessionOpt[];
  titles: Record<string, string>;
  wixType: Record<string, string | null>;
  requiresMedical: Record<string, boolean>;
  sessionAct: Record<string, string>;
};

// A booking made directly on the vendor's own Wix site rather than through
// BabyBrain — see app/api/vendor/wix-session-bookings/route.ts. Read-only:
// there's no local booking_id to attend/edit/cancel against.
type WixNativeAttendee = {
  id: string; firstName: string; lastName: string; email: string; phone: string;
  participants: number; startDate: string; endDate: string;
};

type RosterRow = {
  booking_id: string; status: string; payment_status: string; child_name: string;
  child_age_months: number | null; has_medical: boolean; waitlist_position: number | null;
  attendance_status: 'present' | 'absent' | 'late' | null;
  child_id: string | null; skill_level: 'beginner' | 'intermediate' | 'advanced' | null;
  // is_manual is the vendor's own offline record (no parent account). A
  // multi-child party's companion seats also carry a guest_name but belong
  // to a parent — those get group_primary_name (the seat with the real
  // child) and a "With <name>" tag instead.
  is_manual: boolean; user_id: string | null; group_primary_name: string | null;
  // A "Pay now" invite has already gone to this waitlisted family (00101) —
  // the Promote button freezes into "Invited" so it isn't fired twice.
  waitlist_pay_invited: boolean;
  parent_name: string | null; medical_disclosure: string | null; policies_accepted: number;
  // The parent's answer to whatever this activity asks for (migration 00074).
  info_response: string | null;
  // How the booking was settled (migration 00085): a package credit, a
  // redeemed make-up token, a Stripe payment, a refund, or nothing.
  paid_via: 'credit' | 'token' | 'cash' | 'refunded' | 'free' | 'none' | null;
  // The real Wix reservation this local row was made against, if any
  // (migration 00140) — lets the "confirmed on Wix, no local record" panel
  // below tell an already-accounted-for Wix attendee from a genuinely
  // orphaned one, instead of only checking when the local list is empty.
  wix_booking_id: string | null;
  // Booked as a trial (a term's, or one the activity offers, 00298). Read from the booking, not the roster RPC.
  is_trial?: boolean;
};

// What a cancelled booking gave back to the family (provider_booking_outcomes, 00255).
const OUTCOME_TEXT: Record<string, string> = {
  credit: 'The package credit for this booking was returned to the family.',
  token: 'A make-up token was issued to the family for this cancellation.',
  token_returned: 'The make-up token this booking was paid with was returned to the family.',
  refunded: 'The payment for this booking was refunded.',
};

// Roster badge + detail-card wording for each settlement type. Falls back to
// payment_status when paid_via isn't present yet (RPC not deployed).
const PAY_BADGE: Record<string, { label: string; cls: string }> = {
  cash: { label: 'Paid', cls: 'bg-green-300 text-green-800' },
  credit: { label: 'Credit', cls: 'bg-indigo-200 text-indigo-800' },
  token: { label: 'Make-up', cls: 'bg-amber-200 text-amber-900' },
  refunded: { label: 'Refunded', cls: 'bg-gray-200 text-gray-700' },
  free: { label: 'Free', cls: 'bg-gray-100 text-gray-500' },
  none: { label: 'Unpaid', cls: 'bg-gray-100 text-gray-600' },
};
const PAY_DETAIL: Record<string, string> = {
  cash: 'Paid', credit: 'Package credit', token: 'Make-up token', refunded: 'Refunded', free: 'Free', none: 'None',
};
// Always resolves to a key that exists in both maps — a paid_via value this
// build doesn't know (RPC ahead of the deploy) must never white-screen the
// page, it just falls back to "Unpaid".
const payKind = (r: Pick<RosterRow, 'paid_via' | 'payment_status'>): keyof typeof PAY_BADGE => {
  const v =
    r.paid_via ?? (r.payment_status === 'paid' ? 'cash' : r.payment_status === 'refunded' ? 'refunded' : 'none');
  return v in PAY_BADGE ? (v as keyof typeof PAY_BADGE) : 'none';
};
const payBadge = (r: Pick<RosterRow, 'paid_via' | 'payment_status'>) => PAY_BADGE[payKind(r)];
const payDetail = (r: Pick<RosterRow, 'paid_via' | 'payment_status'>) => PAY_DETAIL[payKind(r)];

/* A 401 from a chat route almost always means the browser's session has
   quietly expired (long-lived tab, refresh token aged out), same as the Wix
   integrations calls on Settings — "Not authenticated" on its own reads like
   a permissions bug, so point the vendor at the fix instead. */
const describeChatError = (e: unknown, fallback: string): string => {
  if (e instanceof ApiError) {
    if (e.status === 401) {
      return 'Your session has expired. Please sign out and sign back in — if this keeps happening, contact support.';
    }
    return e.message || fallback;
  }
  return fallback;
};

function ViewToggle({ view, onChange }: { view: 'roster' | 'table'; onChange: (v: 'roster' | 'table') => void }) {
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-gray-200 bg-white text-sm font-medium">
      <button
        onClick={() => onChange('roster')}
        className={cn('flex items-center gap-2 px-3 py-2', view === 'roster' ? 'bg-pink-50 text-[#C90044]' : 'text-gray-600 hover:bg-gray-50')}
      >
        <CalendarDays className="h-4 w-4" /> Roster view
      </button>
      <button
        onClick={() => onChange('table')}
        className={cn('flex items-center gap-2 border-l border-gray-200 px-3 py-2', view === 'table' ? 'bg-pink-50 text-[#C90044]' : 'text-gray-600 hover:bg-gray-50')}
      >
        <Table2 className="h-4 w-4" /> Tabular view
      </button>
    </div>
  );
}

export default function BookingsPage() {
  const { provider, role, session } = useAuth();
  const canManage = role === 'owner' || role === 'manager';
  const navigate = useNavigate();
  // Read once, on mount, before the deep-link params below are consumed.
  const filterStash = useMemo(readBookingsFilterStash, []);
  // Roster view (one session at a time) or the all-bookings table.
  const [view, setView] = useState<'roster' | 'table'>('roster');
  const [issuing, setIssuing] = useState(false);
  const [issuedFor, setIssuedFor] = useState<string | null>(null);
  /* QA 24/08: "Can't currently adjust expiry on a make up token — need to be
     able to set bespoke expiry." It was hardcoded to 60 days. Presets cover
     the common cases; 'custom' takes a date, and 'none' issues a token that
     never expires (the column is nullable and the UI already renders '—'). */
  const [tokenExpiry, setTokenExpiry] = useState<string>('60');
  const [tokenExpiryDate, setTokenExpiryDate] = useState<string>('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [messaging, setMessaging] = useState(false);
  const [messagingAll, setMessagingAll] = useState(false);

  const [messageError, setMessageError] = useState<string | null>(null);
  const [messageAllError, setMessageAllError] = useState<string | null>(null);

  /* QA 24/08: "clicked message parent when both vendor and parent on paid tier
     and nothing happened." The route's own 500 (Stream rejects addMembers for
     members already in the channel) was fixed separately — but this had a
     try/finally with no catch, so ANY failure was swallowed into an unhandled
     rejection and the click genuinely looked like it did nothing. */
  async function messageParent(parentUserId: string) {
    if (!provider) return;
    setMessageError(null);
    setMessaging(true);
    try {
      const { channelId } = await apiPost<{ channelId: string }>('/api/vendor/chat/open', {
        provider_id: provider.id,
        parent_user_id: parentUserId,
      });
      if (!channelId) {
        setMessageError('Chat could not be opened just now — please try again.');
        return;
      }
      navigate(`/messages?channel=${channelId}`);
    } catch (e) {
      setMessageError(describeChatError(e, 'Could not open the chat — please try again.'));
    } finally {
      setMessaging(false);
    }
  }

  /* "Message parents" — one shared channel with every parent booked into the
     selected session, so the vendor can broadcast to (and hear back from)
     the whole slot instead of messaging each parent one at a time. */
  /* On the Waitlist tab it opens the waitlist's own chat instead (sheet 17 Nov): it
     used to open the booked families' chat from there too. */
  async function messageAllParents(audience: 'booked' | 'waitlist') {
    if (!sessionId) return;
    setMessageAllError(null);
    setMessagingAll(true);
    try {
      const { channelId } = await apiPost<{ channelId: string }>('/api/vendor/chat/session', {
        session_id: sessionId,
        audience,
      });
      if (!channelId) {
        setMessageAllError('Chat could not be opened just now — please try again.');
        return;
      }
      navigate(`/messages?channel=${channelId}`);
    } catch (e) {
      setMessageAllError(describeChatError(e, 'Could not open the chat — please try again.'));
    } finally {
      setMessagingAll(false);
    }
  }

  /* Deep-linkable so the dashboard's "View details" can land on the right tab
     rather than dumping everyone on Bookings. */
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState(
    bookingsTabs.find((t) => t.toLowerCase() === (requestedTab || '').toLowerCase()) ?? 'Bookings'
  );
  useEffect(() => {
    const match = bookingsTabs.find((t) => t.toLowerCase() === (requestedTab || '').toLowerCase());
    if (match && match !== activeTab) setActiveTab(match);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedTab]);
  const selectTab = (t: string) => {
    setActiveTab(t);
    // The left-hand list is a different set of people per tab, so a held
    // selection index would point at the wrong family after switching.
    setSelected(0);
    setMobileDetail(false);
    setSearchParams(t === 'Bookings' ? {} : { tab: t }, { replace: true });
  };
  // The default picker list: the next few sessions per activity plus recent
  // past ones (see the load effect below). A date the vendor picks beyond that
  // is fetched on demand into `daySessions` and merged in as `sessions`.
  // Bookings tab only: cancelled bookings stay out of the default view (they
  // no longer hold a seat) but the vendor can still look them up.
  const [statusFilter, setStatusFilter] = useState<'active' | 'cancelled' | 'all'>('active');
  const [baseSessions, setSessions] = useState<SessionOpt[]>([]);
  const [daySessions, setDaySessions] = useState<SessionOpt[]>([]);
  const [dayLoading, setDayLoading] = useState(false);
  const [activityTitles, setActivityTitles] = useState<Record<string, string>>({});
  const sessions = useMemo(() => {
    if (!daySessions.length) return baseSessions;
    const have = new Set(baseSessions.map((s) => s.id));
    return [...baseSessions, ...daySessions.filter((s) => !have.has(s.id))]
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  }, [baseSessions, daySessions]);
  const [sessionActivity, setSessionActivity] = useState<Record<string, string>>({});
  // activity id -> wix_service_type, so the roster can tell whether the
  // selected session's activity is a Wix Event / COURSE (no Waitlist tab).
  const [activityWixType, setActivityWixType] = useState<Record<string, string | null>>({});
  // Whether the session's activity mandates a medical disclosure question on
  // booking (provider-level toggle, migration 00117) — gates whether the CSV
  // export even offers a medical notes column.
  const [activityRequiresMedical, setActivityRequiresMedical] = useState<Record<string, boolean>>({});
  const [sessionId, setSessionId] = useState<string>('');
  // ?booking= deep-link from the Notifications tab: kept until the roster has
  // loaded and the family is selected (see the effect after visibleBookings).
  const pendingBookingRef = useRef<string | null>(searchParams.get('booking'));
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // No Waitlist tab for the currently-selected session when its activity is a
  // Wix Event / COURSE (00107). `bookingsTabs` stays the full list for
  // deep-link matching; only what's rendered — and reachable — is trimmed.
  const hideWaitlistTab = NO_WAITLIST_WIX_TYPES.includes(
    activityWixType[sessionActivity[sessionId]] ?? ''
  );
  const visibleTabs = hideWaitlistTab ? bookingsTabs.filter((t) => t !== 'Waitlist') : bookingsTabs;
  useEffect(() => {
    if (hideWaitlistTab && activeTab === 'Waitlist') {
      setActiveTab('Bookings');
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hideWaitlistTab, activeTab]);
  // Narrows the session picker to one calendar day — useful once a Wix-linked
  // activity's half-hourly slots push everything else off the (soonest-50)
  // list. Empty string = no filter, matching <input type="date">'s own "no
  // value" state. Seeded from the refresh stash (see BOOKINGS_FILTER_KEY).
  const [dateFilter, setDateFilter] = useState(filterStash.dateFilter ?? '');
  // Recomputed on mount (and if `sessions` changes) — fine for a page a
  // vendor doesn't leave open across midnight.
  const startTodayIso = useMemo(() => sgStartOfDayIso(sgTodayKey()), []);
  // No date filter → today (incl. slots already past) plus everything ahead.
  // A date filter → exactly that calendar day, which can be up to
  // PAST_FILTER_DAYS in the past.
  // A cancelled session only appears while the Cancelled / All filter is on, so
  // its cancelled bookings can still be opened (the default view shows live
  // sessions only).
  const visibleSessions = useMemo(
    () => (statusFilter === 'active' ? sessions.filter((s) => !s.cancelled) : sessions),
    [sessions, statusFilter]
  );
  const filteredSessions = useMemo(
    () =>
      dateFilter
        ? visibleSessions.filter((s) => sgDateKey(s.starts_at) === dateFilter)
        : visibleSessions.filter((s) => s.starts_at >= startTodayIso),
    [visibleSessions, dateFilter, startTodayIso]
  );
  // Where the session picker lands with no date filter — the "Clear" button
  // below resets straight to this rather than to '', so it works even when
  // dateFilter was already empty and only the session was hand-picked (in
  // that case filteredSessions doesn't change, so the effect below — which
  // only reruns off filteredSessions — would never notice a plain setSessionId('')).
  const defaultSessionId = useMemo(
    () => visibleSessions.find((s) => s.starts_at >= startTodayIso)?.id ?? '',
    [visibleSessions, startTodayIso]
  );
  // Switching (or clearing) the date filter can leave the current selection
  // out of view — jump to the first session that's still in it rather than
  // showing a roster for a session no longer in the visible list.
  useEffect(() => {
    if (filteredSessions.length && !filteredSessions.some((s) => s.id === sessionId)) {
      setSessionId(filteredSessions[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredSessions]);
  // A picked date is loaded from the server on demand, so any day is reachable
  // however many sessions the activity runs — the default list is capped per
  // activity and would otherwise hide later days entirely.
  useEffect(() => {
    const ids = Object.keys(activityTitles);
    if (!dateFilter || !ids.length) { setDaySessions([]); setDayLoading(false); return; }
    let cancelled = false;
    setDayLoading(true);
    (async () => {
      const { data } = await supabase
        .from('activity_sessions')
        .select('id, starts_at, capacity, activity_id, teacher_name, studio, wix_remaining_capacity, wix_slot_key')
        .in('activity_id', ids)
        .neq('status', 'cancelled')
        .gte('starts_at', sgStartOfDayIso(dateFilter))
        .lt('starts_at', sgStartOfDayIso(sgKeyShift(dateFilter, 1)))
        .order('starts_at', { ascending: true })
        .limit(300);
      if (cancelled) return;
      const rows = data ?? [];
      setSessionActivity((prev) => ({ ...prev, ...Object.fromEntries(rows.map((s) => [s.id, s.activity_id])) }));
      setDaySessions(rows.map((s) => ({
        id: s.id, starts_at: s.starts_at, capacity: s.capacity, title: activityTitles[s.activity_id] ?? 'Activity',
        teacher_name: s.teacher_name, studio: s.studio, wix_remaining_capacity: s.wix_remaining_capacity,
        wix_slot_key: s.wix_slot_key,
      })));
      setDayLoading(false);
    })();
    return () => { cancelled = true; };
  }, [dateFilter, activityTitles]);
  const [roster, setRoster] = useState<RosterRow[]>([]);
  // Which session's roster `roster` holds. Until it matches the selected session
  // the roster is stale/empty, so "no bookings" messages must not show.
  const [rosterSessionId, setRosterSessionId] = useState('');
  const [selected, setSelected] = useState(0);
  /* Mobile only: the roster list and the detail card are stacked, so with 5+
     families picking a name meant scrolling the whole list to reach the
     details. On a narrow screen the details now open as a bottom sheet over
     the list — tapping a booking raises it, the backdrop / ✕ / Escape close
     it. Desktop is unaffected: the same markup is the right-hand column and
     this flag does nothing (ignored at lg+). */
  const [mobileDetail, setMobileDetail] = useState(false);
  /* Drag-to-dismiss for that sheet. `dragY` is the live finger offset in px:
     a downward pull is followed 1:1 and dismisses past DISMISS_PX; an upward
     pull is denied — rubber-banded to an asymptotic ~RUBBER_GIVE px of give,
     then eased back home on release. `dragging` drops the CSS transition so the
     sheet tracks the finger, then restores it for the ease-back. */
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragMeta = useRef({ startY: 0, y: 0, active: false });
  const RUBBER_GIVE = 34;
  const DISMISS_PX = 100;
  const rubberBand = (over: number) => RUBBER_GIVE * (1 - 1 / (over / RUBBER_GIVE + 1));
  const onSheetGrabStart = (e: React.PointerEvent) => {
    if (window.matchMedia('(min-width: 1024px)').matches) return;
    dragMeta.current = { startY: e.clientY, y: 0, active: true };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onSheetGrabMove = (e: React.PointerEvent) => {
    const m = dragMeta.current;
    if (!m.active) return;
    const raw = e.clientY - m.startY;
    const y = raw >= 0 ? raw : -rubberBand(-raw);
    m.y = y;
    setDragY(y);
  };
  const onSheetGrabEnd = () => {
    const m = dragMeta.current;
    if (!m.active) return;
    const pulledDown = m.y;
    m.active = false;
    m.y = 0;
    setDragging(false);
    setDragY(0);
    // Pulled far enough down → let go: the sheet slides out (translateY(100%)).
    // Otherwise setDragY(0) with the transition back on eases it home.
    if (pulledDown > DISMISS_PX) setMobileDetail(false);
  };
  const [search, setSearch] = useState('');
  const [attDraft, setAttDraft] = useState<Record<string, 'present' | 'absent'>>({});
  const [tokenStatus, setTokenStatus] = useState<Record<string, string>>({});
  // 00255: what each cancelled booking gave back (credit / token / refund / nothing).
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  // Which waivers/consents a booking actually accepted — fetched per booking
  // (cached by booking_id) rather than bundled into the roster RPC, since
  // this only needs to be looked at for the one booking currently open.
  const [policyAcceptances, setPolicyAcceptances] = useState<Record<string, { policy_id: string; policy_title: string; accepted_at: string }[]>>({});
  const [loading, setLoading] = useState(true);

  // 2.1: manual booking entry (bookings taken outside BabyBrain)
  const [showManual, setShowManual] = useState(false);
  const [manualForm, setManualForm] = useState({ name: '', contact: '', paid: false });
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  /** Keeps the picker's own copy of a session's capacity in step after the server raised it by one. */
  function bumpCapacity(id: string) {
    const up = <T extends { id: string; capacity?: number | null }>(s: T): T => (s.id === id && s.capacity != null ? { ...s, capacity: s.capacity + 1 } : s);
    setSessions((prev) => prev.map(up));
    setDaySessions((prev) => prev.map(up));
  }

  async function addManualBooking() {
    if (!sessionId || !manualForm.name.trim()) { setManualError('A name is required.'); return; }
    setSavingManual(true);
    setManualError(null);
    // Stored on BabyBrain only — never written to Wix, even for a Wix-linked
    // activity (see /api/vendor/bookings/manual).
    let error: { message: string } | null = null;
    let wixLinked = false;
    let capacityRaised = false;
    try {
      const res = await apiPost<{ wix_linked?: boolean; capacity_increased?: boolean }>('/api/vendor/bookings/manual', {
        provider_id: provider?.id,
        session_id: sessionId,
        name: manualForm.name.trim(),
        contact: manualForm.contact.trim() || null,
        paid: manualForm.paid,
        increase_capacity: slotIsFull,
      });
      wixLinked = !!res?.wix_linked;
      capacityRaised = !!res?.capacity_increased;
    } catch (e) {
      error = { message: e instanceof Error ? e.message : 'Could not add the booking.' };
    }
    setSavingManual(false);
    if (error) { setManualError(error.message); return; }
    if (wixLinked) {
      toast.success('Booking added on BabyBrain.', { description: "It isn't in your Wix calendar and doesn't change Wix's seat count — add it in Wix too if you need it there." });
    }
    if (capacityRaised) {
      bumpCapacity(sessionId);
      toast.success('Booking added and capacity increased by one.');
    }
    setManualForm({ name: '', contact: '', paid: false });
    setShowManual(false);
    loadRoster(sessionId);
  }

  /* ---- Book a parent onto this session with their pack (client, 2026-10-21) ----
     For a parent who bought one of this vendor's packs on BabyBrain: their credits are spent
     exactly as when they book themselves (only places actually booked use a credit), and they
     get the usual confirmation. See /api/vendor/bookings/pack. */
  type PackHolder = {
    purchase_id: string; parent_name: string; pack_name: string; credits_remaining: number;
    expires_at: string | null; children: { id: string; name: string }[]; usable: boolean; reason: string | null;
  };
  const [addMode, setAddMode] = useState<'manual' | 'parent' | 'pack'>('manual');
  const [holders, setHolders] = useState<PackHolder[] | null>(null);
  const [holderNote, setHolderNote] = useState<string | null>(null);
  const [holderSearch, setHolderSearch] = useState('');
  const [packPick, setPackPick] = useState<{ purchaseId: string; childId: string; qty: number } | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [packError, setPackError] = useState<string | null>(null);

  useEffect(() => {
    if (!showManual || addMode !== 'pack' || !sessionId || !provider) return;
    let live = true;
    setHolders(null);
    setPackPick(null);
    setPackError(null);
    apiGet<{ holders: PackHolder[]; note?: string }>(`/api/vendor/bookings/pack?provider_id=${encodeURIComponent(provider.id)}&session_id=${encodeURIComponent(sessionId)}`)
      .then((r) => { if (live) { setHolders(r.holders); setHolderNote(r.note ?? null); } })
      .catch((e) => { if (live) { setHolders([]); setPackError(e instanceof Error ? e.message : 'Could not load pack holders.'); } });
    return () => { live = false; };
  }, [showManual, addMode, sessionId, provider]);

  async function bookWithPack() {
    if (!packPick || !provider || !sessionId) return;
    const h = holders?.find((x) => x.purchase_id === packPick.purchaseId);
    setPackBusy(true);
    setPackError(null);
    try {
      const r = await apiPost<{ status: string; waitlisted: number; credits_left: number; wix_linked: boolean }>('/api/vendor/bookings/pack', {
        provider_id: provider.id, session_id: sessionId, purchase_id: packPick.purchaseId,
        child_id: packPick.childId || null, quantity: packPick.qty,
      });
      const booked = packPick.qty - r.waitlisted;
      toast.success(
        booked > 0
          ? `Booked ${booked} ${booked === 1 ? 'place' : 'places'} for ${h?.parent_name ?? 'the parent'} with their pack.`
          : `The session is full, so ${h?.parent_name ?? 'they'} joined the waitlist. No credit was used.`,
        {
          description: [
            r.waitlisted > 0 && booked > 0 ? `${r.waitlisted} went on the waitlist (no credit used for ${r.waitlisted === 1 ? 'it' : 'them'}).` : null,
            `${r.credits_left} ${r.credits_left === 1 ? 'credit' : 'credits'} left on their pack.`,
            r.wix_linked ? WIX_MANUAL_BOOKING_NOTE : null,
          ].filter(Boolean).join(' '),
        },
      );
      setShowManual(false);
      setPackPick(null);
      loadRoster(sessionId);
    } catch (e) {
      setPackError(e instanceof Error ? e.message : 'Could not book with that pack.');
    } finally {
      setPackBusy(false);
    }
  }

  // 2.4: per-child skill level for this activity, set from the roster.
  const [savingSkill, setSavingSkill] = useState(false);
  async function setSkillLevel(row: RosterRow, level: string) {
    if (!row.child_id || !currentSession) return;
    const activityId = sessionActivity[currentSession.id];
    if (!activityId) return;
    setSavingSkill(true);
    if (level) {
      await supabase.from('child_skill_levels').upsert(
        { child_id: row.child_id, activity_id: activityId, level: level as 'beginner' | 'intermediate' | 'advanced', set_by: session?.user.id ?? null },
        { onConflict: 'child_id,activity_id' }
      );
    } else {
      await supabase.from('child_skill_levels').delete().eq('child_id', row.child_id).eq('activity_id', activityId);
    }
    setSavingSkill(false);
    loadRoster(sessionId);
  }

  // Load this provider's upcoming sessions (RLS-scoped via activities join).
  useEffect(() => {
    if (!provider) return;
    // Stale-while-revalidate: revisiting the tab paints the last session
    // picker instantly (no full-page loader) while the live read below runs
    // and replaces it. The live pass still owns the ?session= deep-link
    // cleanup and the date-filter pinning.
    const pickerKey = `bk-picker:${provider.id}`;
    const warm = cacheGet<PickerSnapshot>(pickerKey);
    if (warm) {
      const { opts: wOpts, titles, wixType, requiresMedical, sessionAct } = warm.data;
      const wDayStart = sgStartOfDayIso(sgTodayKey());
      setActivityWixType(wixType);
      setActivityRequiresMedical(requiresMedical);
      setSessionActivity(sessionAct);
      setActivityTitles(titles);
      setSessions(wOpts);
      const wRequested = searchParams.get('session');
      const wPreselect = wRequested && wOpts.some((o) => o.id === wRequested) ? wRequested : '';
      const wStashed = filterStash.sessionId && wOpts.some((o) => o.id === filterStash.sessionId) ? filterStash.sessionId : '';
      const wFirst = wOpts.find((o) => o.starts_at >= wDayStart && !o.cancelled);
      setSessionId((cur) => wPreselect || cur || wStashed || wFirst?.id || wOpts[wOpts.length - 1]?.id || '');
      setLoading(false);
    }
    (async () => {
      const { data: allActs } = await supabase
        .from('activities')
        .select('id, title, wix_service_type, requires_medical_disclosure, wix_removed_at, wix_missing_since')
        .eq('provider_id', provider.id);
      // A removed activity (removed here, or gone from the connected Wix
      // account: the same test as the Activities page's "Removed" status) is
      // kept out of the picker so it stops cluttering it. Except while it still
      // has a live upcoming booking (pending / confirmed / waitlisted): that is
      // a leftover the vendor has to see and deal with, so it stays listed
      // until it is cleared.
      const removedIds = (allActs ?? []).filter((a) => a.wix_removed_at || a.wix_missing_since).map((a) => a.id);
      const leftoverIds = new Set<string>();
      if (removedIds.length) {
        const { data: live } = await supabase
          .from('bookings')
          .select('activity_sessions!inner(activity_id)')
          .in('status', ['pending', 'confirmed', 'waitlisted'])
          .in('activity_sessions.activity_id', removedIds)
          .gte('activity_sessions.starts_at', new Date().toISOString())
          .limit(500);
        for (const r of (live ?? []) as unknown as { activity_sessions: { activity_id: string } | null }[]) {
          if (r.activity_sessions) leftoverIds.add(r.activity_sessions.activity_id);
        }
      }
      const acts = (allActs ?? []).filter((a) => !(a.wix_removed_at || a.wix_missing_since) || leftoverIds.has(a.id));
      const map = new Map((acts ?? []).map((a) => [a.id, a.title]));
      setActivityWixType(Object.fromEntries((acts ?? []).map((a) => [a.id, a.wix_service_type])));
      setActivityRequiresMedical(Object.fromEntries((acts ?? []).map((a) => [a.id, !!a.requires_medical_disclosure])));
      const ids = [...map.keys()];
      if (!ids.length) { setSessions([]); setLoading(false); return; }
      // Capped per activity, not globally — a single high-frequency
      // Wix-linked activity can generate hundreds of rows (30-min slots
      // over weeks), which under one shared cap silently squeezed every
      // other activity's sessions out entirely. A low-frequency one (a
      // once-off course, a monthly class) could vanish from the picker
      // even though it's genuinely upcoming. One query per activity,
      // each capped, guarantees every activity gets a fair share.
      const perActivityCap = 20;
      // Two windows per activity so a past date is always reachable from the
      // filter without a high-frequency Wix activity's history crowding out
      // its future slots: today→ahead (ascending), and the last
      // PAST_FILTER_DAYS before today (descending, so the most recent past
      // sessions are the ones that survive the cap).
      const dayStartIso = sgStartOfDayIso(sgTodayKey());
      const pastStartIso = sgStartOfDayIso(sgKeyShift(sgTodayKey(), -PAST_FILTER_DAYS));
      const pastCap = 40;
      const results = await Promise.all(
        ids.flatMap((id) => [
          supabase
            .from('activity_sessions')
            .select('id, starts_at, capacity, activity_id, teacher_name, studio, wix_remaining_capacity, wix_slot_key')
            .eq('activity_id', id)
            // Cancelled (e.g. dropped on Wix) sessions are gone from the vendor's list.
            .neq('status', 'cancelled')
            .gte('starts_at', dayStartIso)
            .order('starts_at', { ascending: true })
            .limit(perActivityCap),
          supabase
            .from('activity_sessions')
            .select('id, starts_at, capacity, activity_id, teacher_name, studio, wix_remaining_capacity, wix_slot_key')
            .eq('activity_id', id)
            .gte('starts_at', pastStartIso)
            .lt('starts_at', dayStartIso)
            .order('starts_at', { ascending: false })
            .limit(pastCap),
        ])
      );
      // The session queries above leave out cancelled sessions, which would make
      // a cancelled booking on one disappear from the vendor's list (e.g. an
      // appointment the vendor cancelled on Wix, or a class dropped on Wix).
      // Bring those sessions back - they are only shown under the Cancelled /
      // All filter (see visibleSessions).
      type CancelledSess = Pick<SessionOpt, 'id' | 'starts_at' | 'capacity' | 'teacher_name' | 'studio' | 'wix_remaining_capacity' | 'wix_slot_key'> & { activity_id: string };
      const { data: cancelledRows } = await supabase
        .from('bookings')
        .select('activity_sessions!inner(id, starts_at, capacity, activity_id, teacher_name, studio, wix_remaining_capacity, wix_slot_key, status)')
        .eq('status', 'cancelled')
        .eq('activity_sessions.status', 'cancelled')
        .in('activity_sessions.activity_id', ids)
        .gte('activity_sessions.starts_at', pastStartIso)
        .limit(500);
      const cancelledSessions = ((cancelledRows ?? []) as unknown as { activity_sessions: CancelledSess | null }[])
        .map((r) => r.activity_sessions)
        .filter((s): s is CancelledSess => !!s);
      const cancelledIds = new Set(cancelledSessions.map((s) => s.id));
      const seen = new Set<string>();
      const sess = [...results.flatMap((r) => r.data ?? []), ...cancelledSessions]
        .filter((s) => !seen.has(s.id) && seen.add(s.id))
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
      const opts: SessionOpt[] = sess.map((s) => ({
        id: s.id, starts_at: s.starts_at, capacity: s.capacity, title: map.get(s.activity_id) ?? 'Activity',
        teacher_name: s.teacher_name, studio: s.studio, wix_remaining_capacity: s.wix_remaining_capacity,
        wix_slot_key: s.wix_slot_key,
        ...(cancelledIds.has(s.id) ? { cancelled: true } : {}),
      }));
      // A ?session= deep-link (Schedule calendar click) can point past the
      // per-activity cap above — fetch that one session so it still resolves.
      const requestedId = searchParams.get('session');
      if (requestedId && !opts.some((o) => o.id === requestedId)) {
        const { data: one } = await supabase
          .from('activity_sessions')
          .select('id, starts_at, capacity, activity_id, teacher_name, studio, wix_remaining_capacity, wix_slot_key')
          .eq('id', requestedId)
          .in('activity_id', ids)
          .maybeSingle();
        if (one) {
          sess.push(one);
          opts.push({
            id: one.id, starts_at: one.starts_at, capacity: one.capacity, title: map.get(one.activity_id) ?? 'Activity',
            teacher_name: one.teacher_name, studio: one.studio, wix_remaining_capacity: one.wix_remaining_capacity,
            wix_slot_key: one.wix_slot_key,
          });
          opts.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
        }
      }
      setSessionActivity(Object.fromEntries(sess.map((s) => [s.id, s.activity_id])));
      cacheSet(pickerKey, {
        opts,
        titles: Object.fromEntries(map),
        wixType: Object.fromEntries((acts ?? []).map((a) => [a.id, a.wix_service_type])),
        requiresMedical: Object.fromEntries((acts ?? []).map((a) => [a.id, !!a.requires_medical_disclosure])),
        sessionAct: Object.fromEntries(sess.map((s) => [s.id, s.activity_id])),
      });
      // Set together with the sessions (not earlier) so the date-filter fetch
      // below can't resolve first and then be overwritten by this.
      setActivityTitles(Object.fromEntries(map));
      setSessions(opts);
      // The Schedule tab deep-links here with ?session=, so a click on a
      // calendar session lands straight on its roster instead of whichever
      // session happened to load first.
      const requested = searchParams.get('session');
      const preselect = requested && opts.some((o) => o.id === requested) ? requested : '';
      // A session held over from a refresh (see BOOKINGS_FILTER_KEY) — only if
      // it's still a real option; a ?session= deep-link still wins over it.
      const stashed =
        filterStash.sessionId && opts.some((o) => o.id === filterStash.sessionId)
          ? filterStash.sessionId
          : '';
      // Default to the first session from today onward (past ones are only
      // there for the date filter); fall back to the most recent past one if
      // there's nothing upcoming.
      // Live sessions only: a cancelled one is listed just for its cancelled
      // bookings (Cancelled / All filter), never as the page's starting point.
      const firstUpcoming = opts.find((o) => o.starts_at >= dayStartIso && !o.cancelled);
      // A ?session= deep-link always wins, even over an already-selected
      // session from before this navigation — otherwise a session left
      // over from a previous visit to this tab silently outranks the
      // slot the vendor just clicked from the Schedule calendar, and every
      // action (viewing the roster, marking attendance, saving) quietly
      // applies to the wrong class. See the comments above: that was
      // already the stated intent for `stashed`, just not for `cur`.
      setSessionId((cur) => preselect || cur || stashed || firstUpcoming?.id || opts[opts.length - 1]?.id || '');
      // A leftover date filter (from a stale reload-stash — `wasReloaded()`
      // stays true for the rest of the tab's life, not just the reload that
      // triggered it) can otherwise hide a deep-linked slot outside that one
      // day, and then the "current selection out of view" effect below snaps
      // away from it entirely. A ?session= deep-link always wins — but an
      // empty filter only shows today onward, so a deep-link to a PAST slot
      // (clicked from the calendar's history) would itself fall outside that
      // default view the instant it's selected. That used to make the
      // "current selection out of view" effect immediately override the
      // just-clicked session with an unrelated upcoming one — and since the
      // two competing setSessionId calls fired in close succession, the
      // roster fetch below could end up racing itself between the two ids,
      // sometimes leaving it stuck on "Loading bookings…" forever. Pin the
      // filter to the deep-linked session's own day when it's in the past,
      // so it stays visible in filteredSessions; a today-or-later one still
      // gets the plain "today onward" view as before.
      if (preselect) {
        const picked = opts.find((o) => o.id === preselect);
        setDateFilter(picked && picked.starts_at < dayStartIso ? sgDateKey(picked.starts_at) : '');
      }
      if (requested) setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete('session'); next.delete('booking'); return next; }, { replace: true });
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  // Guards loadRoster against two overlapping calls resolving out of order
  // (e.g. a session-selection race elsewhere setting sessionId twice in
  // quick succession) — without this, a stale response for an id the
  // vendor has since navigated away from could win and set rosterSessionId
  // to it, leaving rosterLoading (sessionId !== rosterSessionId) stuck true
  // forever since nothing would trigger another load for that id again.
  const latestRosterRequestRef = useRef('');
  const shownRosterRef = useRef('');
  async function loadRoster(id: string) {
    if (!id) return;
    latestRosterRequestRef.current = id;
    // Stale-while-revalidate: a session opened before paints its last roster
    // instantly, then the live read below replaces it. Only when switching TO
    // a session — a reload of the one already on screen (after a mutation)
    // must not flash older rows over fresher ones.
    if (shownRosterRef.current !== id) {
      const hit = cacheGet<{ rows: RosterRow[]; tokens: Record<string, string> }>(`bk-roster:${id}`);
      if (hit) {
        setRoster(hit.data.rows);
        setTokenStatus(hit.data.tokens);
        setRosterSessionId(id);
        setSelected(0);
        setAttDraft({});
        shownRosterRef.current = id;
      }
    }
    const { data } = await supabase.rpc('provider_session_roster', { p_session_id: id });
    if (latestRosterRequestRef.current !== id) return; // superseded by a newer request
    let rows = (data as RosterRow[]) ?? [];
    // Best-effort, so the vendor sees who is on a trial: a database without the column just shows no label.
    if (rows.some((r) => r.user_id)) {
      const { data: trialRows } = await (supabase as unknown as {
        from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => { eq: (c: string, v: string) => PromiseLike<{ data: { id: string }[] | null }> } } };
      }).from('bookings').select('id').eq('session_id', id).eq('term_booking_kind', 'trial');
      if (latestRosterRequestRef.current !== id) return;
      const trials = new Set((trialRows ?? []).map((t) => t.id));
      // A confirmed trial with no payment was free: "Unpaid" would send the vendor chasing it.
      rows = rows.map((r) => (trials.has(r.booking_id)
        ? { ...r, is_trial: true, paid_via: r.status === 'confirmed' && r.paid_via === 'none' ? 'free' : r.paid_via }
        : r));
    }
    shownRosterRef.current = id;
    setRoster(rows);
    setRosterSessionId(id);
    setSelected(0);
    setAttDraft({});
    // What the cancelled bookings gave back to the family. Best-effort: a database
    // without 00255 just shows nothing.
    const cancelledIds = rows.filter((r) => r.status === 'cancelled' && r.user_id).map((r) => r.booking_id);
    if (cancelledIds.length && provider) {
      supabase.rpc('provider_booking_outcomes', { p_provider: provider.id, p_booking_ids: cancelledIds }).then(({ data: oc, error: ocErr }) => {
        if (ocErr || latestRosterRequestRef.current !== id) return;
        setOutcomes(Object.fromEntries((oc ?? []).map((o) => [o.booking_id, o.outcome])));
      });
    } else {
      setOutcomes({});
    }
    // Make-up tokens already issued against these bookings (issued/redeemed).
    if (rows.length) {
      const { data: toks } = await supabase
        .from('make_up_tokens')
        .select('origin_booking_id, status')
        .in('origin_booking_id', rows.map((r) => r.booking_id));
      if (latestRosterRequestRef.current !== id) return;
      const map: Record<string, string> = {};
      (toks ?? []).forEach((t) => { if (t.origin_booking_id) map[t.origin_booking_id] = t.status; });
      setTokenStatus(map);
      cacheSet(`bk-roster:${id}`, { rows, tokens: map });
    } else {
      setTokenStatus({});
      cacheSet(`bk-roster:${id}`, { rows, tokens: {} });
    }
  }
  useEffect(() => { loadRoster(sessionId); /* eslint-disable-next-line */ }, [sessionId]);
  // Changing session (or tab) is a fresh context — close the mobile detail
  // sheet rather than leaving the previous booking's details open over it.
  useEffect(() => { setMobileDetail(false); }, [sessionId, activeTab]);

  // A customer who booked directly on the vendor's Wix site (not through
  // BabyBrain) has no local `bookings` row — see wix-session-bookings/route.ts.
  // Always fetched for a Wix-linked session (including a COURSE, now that
  // provider_session_roster resolves to its anchor row) — correlated against
  // the local roster's own wix_booking_id below, so this still finds a
  // genuinely orphaned Wix attendee even when other, unrelated local
  // bookings already exist for the same session.
  const [wixAttendees, setWixAttendees] = useState<WixNativeAttendee[]>([]);
  const [wixAttendeesLoading, setWixAttendeesLoading] = useState(false);
  useEffect(() => {
    setWixAttendees([]);
    if (!sessionId || !provider || !activityWixType[sessionActivity[sessionId]]) return;
    let cancelled = false;
    setWixAttendeesLoading(true);
    apiGet<{ attendees: WixNativeAttendee[] }>(
      `/api/vendor/wix-session-bookings?providerId=${provider.id}&sessionId=${sessionId}`
    )
      .then((res) => { if (!cancelled) setWixAttendees(res.attendees); })
      .catch(() => { /* best-effort display only — the local roster is still accurate */ })
      .finally(() => { if (!cancelled) setWixAttendeesLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, provider]);
  // QA: a session with one real local booking but Wix reporting more
  // attendees than that used to show nothing extra at all — the fallback
  // panel below only ever checked whether the local list was *completely*
  // empty, so it silently missed genuinely orphaned Wix bookings on any
  // session that already had at least one local row. Filtering by
  // wix_booking_id (00140) instead of by the local list's size fixes that.
  const orphanedWixAttendees = useMemo(
    () => wixAttendees.filter((a) => !roster.some((r) => r.wix_booking_id === a.id)),
    [wixAttendees, roster]
  );

  // Keep the refresh-restore stash current. It's read back only after a genuine
  // page reload (see BOOKINGS_FILTER_KEY); a route change clears it instead.
  useEffect(() => {
    try {
      sessionStorage.setItem(BOOKINGS_FILTER_KEY, JSON.stringify({ dateFilter, sessionId }));
    } catch { /* private mode / quota — remembering the filter is best-effort */ }
  }, [dateFilter, sessionId]);

  const currentSession = sessions.find((s) => s.id === sessionId);
  /* Whether the roster on screen belongs to a session that has already run —
     reachable via the date filter, which reaches PAST_FILTER_DAYS back. Uses
     the same Singapore day boundary the picker does, so "past" means an
     earlier day rather than merely an earlier hour of today. */
  const currentSessionIsPast = !!currentSession && currentSession.starts_at < startTodayIso;
  // Confirmed/completed only — this is the attendance-taking roster (present/
  // absent, the visible list of names), not a capacity count: a 'pending'
  // booking (payment still in flight) has nothing to take attendance against
  // yet, even though it already holds a real seat (see wixHeld below).
  const rosterLoading = !!sessionId && rosterSessionId !== sessionId;
  const booked = useMemo(() => roster.filter((r) => r.status === 'confirmed' || r.status === 'completed'), [roster]);
  const waitlisted = useMemo(() => roster.filter((r) => r.status === 'waitlisted'), [roster]);
  // A full BabyBrain-native slot: "Add booking" then raises the capacity by one
  // and books the guest into that seat (the waitlist isn't offered it). Same
  // seat count the server uses (pending + confirmed). Wix-linked slots are out —
  // Wix owns their capacity — so they keep the plain "at capacity" refusal.
  const slotIsFull = useMemo(() => {
    if (!currentSession || currentSession.capacity == null || rosterSessionId !== sessionId) return false;
    if (currentSession.wix_slot_key || activityWixType[sessionActivity[sessionId]]) return false;
    const held = roster.filter((r) => r.status === 'pending' || r.status === 'confirmed').length;
    return held >= currentSession.capacity;
  }, [currentSession, roster, rosterSessionId, sessionId, activityWixType, sessionActivity]);
  /* QA 04/09: "Under bookings, when there is a waitlist and you click on that
     tab, all the bookings are still showing on the left — should just show the
     waitlist." The left-hand list now follows the tab. Attendance is still
     taken against the confirmed roster, so it keeps the booked list. */
  /* A cancelled waitlist place was never a booking, so it stays under Waitlist (client,
     2026-10-21). It is recognised by keeping its waitlist_position: joining sets it, cancelling
     keeps it, and every promotion off the waitlist clears it (migration 00247). */
  const cancelled = useMemo(() => roster.filter((r) => r.status === 'cancelled' && r.waitlist_position == null), [roster]);
  const waitlistCancelled = useMemo(() => roster.filter((r) => r.status === 'cancelled' && r.waitlist_position != null), [roster]);
  const listSource =
    activeTab === 'Waitlist'
      ? statusFilter === 'cancelled' ? waitlistCancelled
        : statusFilter === 'all' ? [...waitlisted, ...waitlistCancelled]
        : waitlisted
    : activeTab === 'Bookings' && statusFilter === 'cancelled' ? cancelled
    : activeTab === 'Bookings' && statusFilter === 'all' ? [...booked, ...cancelled]
    : booked;
  const visibleBookings = listSource.filter((b) => b.child_name.toLowerCase().includes(search.toLowerCase()));
  // Notification deep-link: once this session's roster is in, switch to the tab
  // / filter the booking lives under, select it and flash a highlight on it.
  // Stays armed until it has fired (a cached roster paints first and the live
  // read re-selects row 0, so it re-applies on each roster update) and is
  // disarmed by a timer rather than on first hit.
  useEffect(() => {
    const id = pendingBookingRef.current;
    if (!id || rosterSessionId !== sessionId) return;
    const row = roster.find((r) => r.booking_id === id);
    if (!row) return;
    const want = row.status === 'cancelled' ? 'cancelled' : 'active';
    if (row.status === 'waitlisted' || (row.status === 'cancelled' && row.waitlist_position != null)) {
      if (activeTab !== 'Waitlist') { setActiveTab('Waitlist'); return; }
    } else {
      if (activeTab === 'Waitlist') { setActiveTab('Bookings'); return; }
    }
    if (statusFilter !== want && statusFilter !== 'all') { setStatusFilter(want); return; }
    const idx = visibleBookings.findIndex((b) => b.booking_id === id);
    if (idx < 0) return;
    setSelected(idx);
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete('booking'); return next; }, { replace: true });
    setHighlightId(id);
    requestAnimationFrame(() => document.getElementById(`roster-row-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    window.setTimeout(() => { pendingBookingRef.current = null; setHighlightId(null); }, 4000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roster, rosterSessionId, sessionId, activeTab, statusFilter, search]);
  const presentCount = booked.filter((b) => (attDraft[b.booking_id] ?? b.attendance_status) === 'present').length;
  const absentCount = booked.filter((b) => (attDraft[b.booking_id] ?? b.attendance_status) === 'absent').length;

  /* Export CSV — client spec: name / present / medical notes / skill level.
     Medical notes only ever appears if the activity actually asks parents for
     it (activities.requires_medical_disclosure); otherwise there's nothing to
     toggle and the button exports straight away. */
  const currentSessionRequiresMedical = !!activityRequiresMedical[sessionActivity[sessionId] ?? ''];
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [rememberExportChoice, setRememberExportChoice] = useState(false);
  const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const csvSafeSegment = (v: string) => v.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '') || 'session';
  // Scoped per activity, not global — a vendor running several
  // medical-flagged activities may want notes on one and not another.
  const medicalPrefKey = (activityId: string) => `bb_export_medical_pref_${activityId}`;

  function downloadRosterCsv(includeMedical: boolean) {
    if (!currentSession) return;
    const activityId = sessionActivity[sessionId];
    if (rememberExportChoice && activityId) {
      try { localStorage.setItem(medicalPrefKey(activityId), includeMedical ? 'include' : 'exclude'); }
      catch { /* private mode / quota — remembering the choice is best-effort */ }
    }
    const headers = ['Name', 'Present', ...(includeMedical ? ['Medical notes'] : []), 'Skill level'];
    const rows = booked.map((r) => {
      const att = attDraft[r.booking_id] ?? r.attendance_status;
      const present = att === 'present' ? 'Yes' : att === 'absent' ? 'No' : 'Not marked';
      const skill = r.skill_level ? r.skill_level[0].toUpperCase() + r.skill_level.slice(1) : '';
      return [r.child_name, present, ...(includeMedical ? [r.medical_disclosure ?? ''] : []), skill];
    });
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const dateKey = sgDateKey(currentSession.starts_at);
    const time = new Date(currentSession.starts_at)
      .toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: '2-digit', minute: '2-digit', hour12: false })
      .replace(':', '');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${csvSafeSegment(currentSession.title)}-${dateKey}-${time}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setExportDialogOpen(false);
  }

  function startExport() {
    if (!currentSessionRequiresMedical) { downloadRosterCsv(false); return; }
    const activityId = sessionActivity[sessionId];
    let remembered: string | null = null;
    try { remembered = activityId ? localStorage.getItem(medicalPrefKey(activityId)) : null; }
    catch { /* private mode — fall through to asking */ }
    if (remembered === 'include') { downloadRosterCsv(true); return; }
    if (remembered === 'exclude') { downloadRosterCsv(false); return; }
    setRememberExportChoice(false);
    setExportDialogOpen(true);
  }
  // The capacity readout (unlike `booked` above) has to count every held
  // seat, including 'pending' — see lib/wixCapacity.ts, which this and
  // Dashboard/Schedule all now share. The Wix side is shown as "held/n on
  // Wix"; paid seats past n are "+x on BabyBrain". The waitlist (incl.
  // promoted-but-unpaid) never counts here — those stay in the Waitlist (N)
  // until payment clears.
  const currentSessionIsWixClass = activityWixType[sessionActivity[sessionId]] === 'CLASS';
  const wixCap = currentSession?.capacity ?? null;
  const heldCount = useMemo(() => roster.filter((r) => isHeldBookingStatus(r.status)).length, [roster]);
  // Who "Message parents" actually reaches: every held seat (pending too —
  // a parent mid-payment still holds a seat, same set the capacity readout
  // above uses), deduped to parents rather than bookings so a sibling pair
  // under one account isn't counted twice. Deliberately NOT `booked`, which
  // is scoped to the attendance roster and silently drops pending seats.
  const messageableParentIds = useMemo(
    () => new Set(roster.filter((r) => isHeldBookingStatus(r.status) && r.user_id).map((r) => r.user_id as string)),
    [roster]
  );
  const waitingParentIds = useMemo(() => new Set(waitlisted.filter((r) => r.user_id).map((r) => r.user_id as string)), [waitlisted]);
  const { booked: wixHeld, overflow: wixClassOverflow } = computeWixAwareCapacity({
    wixSlotKey: currentSession?.wix_slot_key,
    wixRemainingCapacity: currentSession?.wix_remaining_capacity,
    capacity: wixCap,
    wixServiceType: currentSessionIsWixClass ? 'CLASS' : null,
    localHeldCount: heldCount,
  });
  const spacesLeft = wixCap != null ? Math.max(0, wixCap - wixHeld) : null;
  const wixClassOnWix = currentSessionIsWixClass && wixCap != null ? Math.min(wixHeld, wixCap) : 0;

  const [promotingId, setPromotingId] = useState<string | null>(null);
  async function promote(bookingId: string) {
    if (promotingId) return;
    setPromotingId(bookingId);
    const { error } = await supabase.rpc('promote_waitlist_entry', { p_booking_id: bookingId });
    if (error) {
      setRowError(error.message);
      setPromotingId(null);
      return;
    }
    // Flip the button now — don't wait on the refetch. An unpaid family stays
    // on the waitlist as "Invited"; a settled one is confirmed and drops off,
    // which the loadRoster below reconciles.
    setRoster((rows) =>
      rows.map((r) => (r.booking_id === bookingId ? { ...r, waitlist_pay_invited: true } : r)),
    );
    setPromotingId(null);
    loadRoster(sessionId);
  }
  async function removeBooking(bookingId: string) {
    const { error } = await supabase.from('bookings').update({ status: 'cancelled' }).eq('id', bookingId);
    // Used to swallow the error entirely, so a refused update looked like it
    // had worked until the roster reloaded unchanged.
    if (error) { setRowError(error.message); return; }
    setRowError(null);
    loadRoster(sessionId);
  }

  /* ---- QA 04/09: acting on one booking, not the whole activity ----
     "Currently can only cancel a whole activity, not just a particular
     booking" and "when a booking is added manually, can't edit or delete".

     Two different actions, deliberately: a real parent's booking is
     CANCELLED — that notifies them and hands back whatever paid for it (the
     compensate_cancelled_booking trigger returns a package credit or reissues
     a make-up token) — while a manual guest entry, which is the vendor's own
     record of something arranged offline, can be corrected or deleted
     outright. Migration 00091 adds the delete policy, scoped to manual rows. */
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState(false);
  const [deleteManualTarget, setDeleteManualTarget] = useState<RosterRow | null>(null);
  const [editingManual, setEditingManual] = useState<string | null>(null);
  const [manualEdit, setManualEdit] = useState({ name: '', contact: '', paid: false });
  /* The cancel confirm panel for the selected booking: the vendor picks
     whether the parent is made whole (credit reinstated / make-up token — the
     compensate_cancelled_booking trigger decides which from how it was paid)
     or gets nothing, and must say why for a no-refund cancel. */
  const [cancelFor, setCancelFor] = useState<string | null>(null);
  const [cancelMode, setCancelMode] = useState<'refund' | 'none'>('refund');
  const [cancelReason, setCancelReason] = useState('');

  async function startManualEdit(row: RosterRow) {
    setRowError(null);
    // The roster RPC returns the display name but not the stored guest fields,
    // so read the row itself to seed the form with what's actually saved.
    const { data } = await supabase
      .from('bookings')
      .select('guest_name, guest_contact, payment_status')
      .eq('id', row.booking_id)
      .maybeSingle();
    setManualEdit({
      name: data?.guest_name ?? row.child_name,
      contact: data?.guest_contact ?? '',
      paid: (data?.payment_status ?? row.payment_status) === 'paid',
    });
    setEditingManual(row.booking_id);
  }

  async function saveManualEdit(bookingId: string) {
    if (!manualEdit.name.trim()) { setRowError('A name is required.'); return; }
    setRowBusy(true);
    const { error } = await supabase.from('bookings').update({
      guest_name: manualEdit.name.trim(),
      guest_contact: manualEdit.contact.trim() || null,
      payment_status: manualEdit.paid ? 'paid' : 'none',
    }).eq('id', bookingId);
    setRowBusy(false);
    if (error) { setRowError(error.message); return; }
    setRowError(null);
    setEditingManual(null);
    loadRoster(sessionId);
  }

  async function deleteManualBooking(row: RosterRow) {
    setRowBusy(true);
    let error: { message: string } | null = null;
    try {
      // Server-side so the seat is also freed on Wix for a Wix-linked class.
      await apiDelete(`/api/vendor/bookings/manual?provider_id=${encodeURIComponent(provider?.id ?? '')}&booking_id=${encodeURIComponent(row.booking_id)}`);
    } catch (e) {
      error = { message: e instanceof Error ? e.message : 'Could not delete the booking.' };
    }
    setRowBusy(false);
    setDeleteManualTarget(null);
    if (error) { toast.error('Could not delete that entry.', { description: error.message }); return; }
    toast.success(`Deleted the manual entry for ${row.child_name}.`);
    setSelected(0);
    setMobileDetail(false);
    loadRoster(sessionId);
  }

  function openCancel(row: RosterRow) {
    setRowError(null);
    setMoveFor(null);
    setCancelMode('refund');
    setCancelReason('');
    setCancelFor(row.booking_id);
  }

  async function cancelBooking(row: RosterRow) {
    if (cancelMode === 'none' && !cancelReason.trim()) {
      setRowError('A reason is required when cancelling with no refund.');
      return;
    }
    setRowBusy(true);
    const { error } = await supabase
      .from('bookings')
      .update({
        status: 'cancelled',
        cancel_refund_mode: cancelMode,
        cancel_reason: cancelMode === 'none' ? cancelReason.trim() : null,
        cancelled_by: session?.user.id ?? null,
      })
      .eq('id', row.booking_id);
    setRowBusy(false);
    if (error) { setRowError(error.message); return; }
    setRowError(null);
    setCancelFor(null);
    setSelected(0);
    setMobileDetail(false);
    loadRoster(sessionId);
  }

  /* ---- Move a booking to another session (client, 2026-10-21) ----
     The vendor-side twin of the parent's own reschedule: same class, any upcoming session, the
     whole party moves together, and the parent is told. A full session can be grown to fit
     (not for a Wix-linked class — Wix owns its capacity). See /api/vendor/bookings/reschedule. */
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [moveTermSlots, setMoveTermSlots] = useState<string[] | null>(null);
  const [moveOptions, setMoveOptions] = useState<{ id: string; starts_at: string; capacity: number | null; taken: number }[] | null>(null);
  const [moveTarget, setMoveTarget] = useState('');
  const [moveRaise, setMoveRaise] = useState(false);

  async function openMove(row: RosterRow) {
    setRowError(null);
    setCancelFor(null);
    setMoveFor(row.booking_id);
    setMoveTarget('');
    setMoveRaise(false);
    setMoveOptions(null);
    setMoveTermSlots(null);
    const activityId = sessionActivity[sessionId];
    if (!activityId) { setMoveOptions([]); return; }
    // Sheet 4 Dec, row 71: a session that belongs to a term moves within that term, and the dialog says so.
    const untyped = supabase as unknown as SupabaseClient; // the generated types predate terms
    const { data: cur } = await untyped.from('activity_sessions').select('term_slot_id').eq('id', sessionId).maybeSingle();
    let termSlots: string[] | null = null;
    if (cur?.term_slot_id) {
      const { data: slot } = await untyped.from('term_slots').select('term_id').eq('id', cur.term_slot_id).maybeSingle();
      if (slot?.term_id) {
        const { data: slots } = await untyped.from('term_slots').select('id').eq('term_id', slot.term_id);
        termSlots = (slots ?? []).map((x) => x.id as string);
      }
    }
    setMoveTermSlots(termSlots);
    let q = untyped
      .from('activity_sessions')
      .select('id, starts_at, capacity')
      .eq('activity_id', activityId);
    if (termSlots && termSlots.length) q = q.in('term_slot_id', termSlots);
    const { data: opts } = await q
      .neq('status', 'cancelled')
      .neq('id', sessionId)
      .gt('starts_at', new Date().toISOString())
      .order('starts_at')
      .limit(200);
    const ids = (opts ?? []).map((o) => o.id);
    const taken: Record<string, number> = {};
    if (ids.length) {
      const { data: held } = await supabase.from('bookings').select('session_id').in('session_id', ids).in('status', ['pending', 'confirmed']);
      for (const h of held ?? []) taken[h.session_id] = (taken[h.session_id] ?? 0) + 1;
    }
    setMoveOptions((opts ?? []).map((o) => ({ ...o, taken: taken[o.id] ?? 0 })));
  }

  async function moveBooking(row: RosterRow) {
    if (!moveTarget || !provider) return;
    setRowBusy(true);
    setRowError(null);
    try {
      const r = await apiPost<{ moved: number; new_starts_at: string; capacity_raised: number }>('/api/vendor/bookings/reschedule', {
        provider_id: provider.id, booking_id: row.booking_id, new_session_id: moveTarget, increase_capacity: moveRaise,
      });
      toast.success(`Moved ${row.child_name}${r.moved > 1 ? ` and ${r.moved - 1} more` : ''} to ${sgDateTime(r.new_starts_at)}.`, {
        description: [
          row.is_manual ? null : 'The parent has been told.',
          r.capacity_raised ? `That session's capacity went up by ${r.capacity_raised} to fit.` : null,
        ].filter(Boolean).join(' ') || undefined,
      });
      setMoveFor(null);
      setSelected(0);
      setMobileDetail(false);
      loadRoster(sessionId);
    } catch (e) {
      setRowError(e instanceof Error ? e.message : 'Could not move the booking.');
    } finally {
      setRowBusy(false);
    }
  }

  /* Rendered wherever a token can be issued, so the expiry is set where the
     decision is made rather than on another tab. */
  const expiryPicker = (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-gray-500">Expires</span>
      <SelectField
        value={tokenExpiry}
        onChange={setTokenExpiry}
        aria-label="Token expiry"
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
      {tokenExpiry === 'custom' && (
        <DatePicker
          value={tokenExpiryDate}
          onChange={setTokenExpiryDate}
          aria-label="Token expiry date"
          className="px-2 py-1 text-xs text-gray-700"
        />
      )}
    </div>
  );

  /** The chosen expiry as an ISO instant, or null for a token that never expires. */
  function tokenExpiresAt(): string | null | 'invalid' {
    if (tokenExpiry === 'none') return null;
    if (tokenExpiry === 'custom') {
      if (!tokenExpiryDate) return 'invalid';
      // End of the chosen day in Singapore time, so a token dated "today" is
      // still usable for the rest of today.
      const d = new Date(`${tokenExpiryDate}T23:59:59+08:00`);
      if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) return 'invalid';
      return d.toISOString();
    }
    return new Date(Date.now() + Number(tokenExpiry) * 864e5).toISOString();
  }

  async function issueToken(bookingId: string) {
    if (!provider) return;
    setTokenError(null);
    const expiresAt = tokenExpiresAt();
    if (expiresAt === 'invalid') {
      setTokenError('Pick an expiry date in the future.');
      return;
    }
    setIssuing(true);
    const { data: bk } = await supabase.from('bookings').select('user_id, child_id').eq('id', bookingId).maybeSingle();
    if (!bk?.user_id) {
      // Manual bookings have no parent account, so there is nobody to hold the
      // token. Said out loud rather than silently doing nothing.
      setTokenError('This booking has no parent account, so a token can\'t be issued for it.');
      setIssuing(false);
      return;
    }
    const { error } = await supabase.from('make_up_tokens').insert({
      provider_id: provider.id,
      user_id: bk.user_id,
      child_id: bk.child_id,
      origin_booking_id: bookingId,
      status: 'issued',
      issued_by: session?.user.id ?? null,
      expires_at: expiresAt,
    });
    setIssuing(false);
    if (error) {
      setTokenError(error.message);
      return;
    }
    setIssuedFor(bookingId);
    setTokenStatus((m) => ({ ...m, [bookingId]: 'issued' }));
  }
  /* The button wrote the roster but said nothing, so it read as doing nothing.
     It now reports success or the actual error, and the confirmation clears
     itself so a second save is obviously a fresh one. */
  const [rosterSaving, setRosterSaving] = useState(false);
  const [rosterNotice, setRosterNotice] = useState<string | null>(null);
  const [rosterError, setRosterError] = useState<string | null>(null);

  async function saveRoster() {
    if (!sessionId) return;
    setRosterSaving(true);
    setRosterNotice(null);
    setRosterError(null);
    const rows = booked
      .map((b) => ({ booking_id: b.booking_id, session_id: sessionId, status: (attDraft[b.booking_id] ?? b.attendance_status ?? 'present') as 'present' | 'absent', marked_by: session?.user.id ?? null, marked_at: new Date().toISOString() }))
      .filter((r) => r.status);
    if (!rows.length) {
      setRosterSaving(false);
      setRosterError('Nobody is booked on this session yet.');
      return;
    }
    const { error } = await supabase.from('attendance').upsert(rows, { onConflict: 'booking_id' });
    setRosterSaving(false);
    if (error) { setRosterError(error.message); return; }
    const present = rows.filter((r) => r.status === 'present').length;
    setRosterNotice(`Saved — ${present} present, ${rows.length - present} absent.`);
    window.setTimeout(() => setRosterNotice(null), 4000);
    loadRoster(sessionId);
  }

  const sel = visibleBookings[selected];

  // Don't carry a half-finished edit, or an error about one booking, onto
  // whichever booking is selected next.
  useEffect(() => { setEditingManual(null); setCancelFor(null); setRowError(null); }, [sel?.booking_id, sessionId]);

  useEffect(() => {
    if (!sel || sel.policies_accepted === 0 || policyAcceptances[sel.booking_id]) return;
    (async () => {
      const { data } = await supabase
        .from('booking_policy_acceptances')
        .select('policy_id, policy_title, accepted_at')
        .eq('booking_id', sel.booking_id)
        .order('accepted_at');
      setPolicyAcceptances((prev) => ({ ...prev, [sel.booking_id]: data ?? [] }));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel?.booking_id]);

  // While the mobile detail sheet is up: Escape closes it, and the page behind
  // it doesn't scroll. Skipped from lg up, where the same markup is just the
  // right-hand column and `mobileDetail` has no visual effect.
  const sheetOpen = mobileDetail && !!sel;
  useEffect(() => {
    if (!sheetOpen || !window.matchMedia('(max-width: 1023px)').matches) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileDetail(false); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [sheetOpen]);

  // Never carry a drag offset across an open/close of the sheet.
  useEffect(() => {
    if (!sheetOpen) {
      dragMeta.current.active = false;
      setDragging(false);
      setDragY(0);
    }
  }, [sheetOpen]);

  return (
    <div className="relative">
      <div className="flex items-center justify-between px-4 py-5 sm:px-8">
        <div className="w-full text-center sm:w-auto sm:text-left">
          <h1 className="text-2xl font-bold text-gray-900">Bookings</h1>
          <p className="text-sm text-gray-500 mt-1">Manage bookings for your sessions.</p>
        </div>
        <div className="hidden shrink-0 sm:flex">
          <ViewToggle view={view} onChange={setView} />
        </div>
      </div>
      <div className="flex justify-center px-4 pb-4 sm:hidden">
        <ViewToggle view={view} onChange={setView} />
      </div>

      {view === 'table' && provider && (
        <div className="px-4 pb-8 sm:px-8">
          <BookingsTable providerId={provider.id} canManage={canManage} />
        </div>
      )}

      {/* The Roster view stays mounted (just hidden) so its session, filters and
          roster survive a trip to the table and back. */}
      <div className={cn('px-4 pb-8 sm:px-8', view === 'table' && 'hidden')}>
        {/* Session Selector (real sessions). One pill: on mobile it stacks so
            the date filter sits on its own row below the session box (it used
            to be crammed alongside and overflow); on desktop it's the same
            single inline pill as before. */}
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex w-full flex-col gap-2 px-4 py-2.5 bg-white border border-gray-200 rounded-xl text-sm text-gray-700 sm:w-auto sm:flex-row sm:items-center">
            <div className="flex min-w-0 items-center gap-2">
              <Baby className="w-4 h-4 shrink-0 text-[#FA4D8D]" />
              <SelectField bare value={sessionId} onChange={setSessionId} aria-label="Session" className="min-w-0 flex-1 font-medium sm:flex-none" placeholder={dayLoading ? 'Loading sessions…' : dateFilter ? 'No sessions on this date' : 'No sessions yet'}>
                {filteredSessions.length === 0 && <Opt value="" disabled>{dayLoading ? 'Loading sessions…' : dateFilter ? 'No sessions on this date' : 'No sessions yet'}</Opt>}
                {filteredSessions.map((s) => (
                  <Opt key={s.id} value={s.id}>
                    {s.title} • {sgDateTime(s.starts_at)}{s.starts_at < startTodayIso ? ' • past' : ''}{s.cancelled ? ' • cancelled' : ''}
                  </Opt>
                ))}
              </SelectField>
            </div>
            <div className="h-px w-full bg-gray-200 sm:h-4 sm:w-px" />
            <div className="flex min-w-0 items-center gap-2">
              <DatePicker
                bare
                value={dateFilter}
                min={sgKeyShift(sgTodayKey(), -PAST_FILTER_DAYS)}
                onChange={setDateFilter}
                className="min-w-0 flex-1 font-medium sm:flex-none"
                aria-label={`Filter sessions by date — past ${PAST_FILTER_DAYS} days available`}
              />
              {/* Resets both the date filter and a hand-picked session back to
                  the default (today's soonest) in one click — not just the
                  date, which used to leave whatever session was selected
                  in place even once its date filter was cleared. */}
              {(dateFilter || (sessionId && sessionId !== defaultSessionId)) && (
                <button
                  onClick={() => { setDateFilter(''); setSessionId(defaultSessionId); }}
                  className="shrink-0 text-xs font-medium text-gray-400 hover:text-gray-600"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          {canManage && sessionId && (
            <button
              onClick={() => { setShowManual((v) => !v); setManualError(null); }}
              className="flex w-full items-center justify-center gap-2 px-4 py-2.5 bg-pink-50 text-[#FA4D8D] rounded-xl text-sm font-medium hover:bg-pink-100 sm:w-auto"
            >
              <UserPlus className="w-4 h-4" /> Add booking
            </button>
          )}
          {/* Who's on this session, so whoever is working the roster knows who
              to hand it to without opening Schedule. For a Wix-linked session
              this is the staff member Wix has assigned (imported by
              importWixSessionStaff) — it can't be edited here, same as every
              other Wix-owned detail. */}
          {currentSession && (currentSession.teacher_name || currentSession.studio) && (
            <div className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-gray-600 sm:w-auto">
              <UserIcon className="h-4 w-4 shrink-0 text-[#FA4D8D]" />
              <span className="truncate font-medium">
                {[currentSession.teacher_name, currentSession.studio].filter(Boolean).join(' · ')}
              </span>
            </div>
          )}
        </div>

        {/* 2.1: record a booking taken outside BabyBrain */}
        {showManual && (
          <div className="mb-6 max-w-2xl rounded-xl border border-gray-200 bg-white p-4">
            <div className="mb-3 inline-flex flex-wrap rounded-lg bg-gray-100 p-1 text-sm">
              {([['manual', 'Type a name'], ['parent', 'BabyBrain parent'], ['pack', 'Parent with a BabyBrain pack']] as const).map(([m, label]) => (
                <button key={m} type="button" onClick={() => setAddMode(m)}
                  className={cn('rounded-md px-3 py-1.5 font-medium', addMode === m ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700')}>
                  {label}
                </button>
              ))}
            </div>
            {addMode === 'parent' && provider ? (
              <AddParentBooking
                key={sessionId}
                providerId={provider.id}
                sessionId={sessionId}
                slotIsFull={slotIsFull}
                wixNote={activityWixType[sessionActivity[sessionId]] ? WIX_MANUAL_BOOKING_NOTE : null}
                onCancel={() => setShowManual(false)}
                onDone={({ capacityIncreased }) => {
                  if (capacityIncreased) bumpCapacity(sessionId);
                  setShowManual(false);
                  loadRoster(sessionId);
                }}
              />
            ) : addMode === 'pack' ? (
              <div>
                <p className="text-xs text-gray-500 mb-3">
                  Book a parent who bought one of your packs onto this session. Their credits are used just as if they booked it themselves, and they get the usual booking confirmation.
                </p>
                {!!activityWixType[sessionActivity[sessionId]] && (
                  <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                    {WIX_MANUAL_BOOKING_NOTE}
                  </div>
                )}
                {slotIsFull && (
                  <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                    This slot is full, so a pack booking goes on the waitlist and uses no credit. Raise the capacity first if you want to give them a place.
                  </div>
                )}
                {packError && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{packError}</div>}
                {holders === null ? (
                  <LoadingRows label="Loading parents with packs…" count={2} />
                ) : holderNote ? (
                  <p className="text-sm text-gray-500">{holderNote}</p>
                ) : holders.length === 0 ? (
                  <p className="text-sm text-gray-500">No parents have unused credits on your packs right now.</p>
                ) : (
                  <>
                    <div className="relative mb-2">
                      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                      <input value={holderSearch} onChange={(e) => setHolderSearch(e.target.value)} placeholder="Search parent or pack…"
                        className="h-9 w-full rounded-lg border border-gray-300 pl-9 pr-3 text-sm" />
                    </div>
                    <div className="max-h-64 space-y-1.5 overflow-y-auto">
                      {holders
                        .filter((h) => `${h.parent_name} ${h.pack_name}`.toLowerCase().includes(holderSearch.toLowerCase()))
                        .map((h) => {
                          const picked = packPick?.purchaseId === h.purchase_id;
                          return (
                            <button key={h.purchase_id} type="button" disabled={!h.usable}
                              onClick={() => setPackPick({ purchaseId: h.purchase_id, childId: h.children[0]?.id ?? '', qty: 1 })}
                              className={cn('flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm',
                                picked ? 'border-[#FA4D8D] bg-pink-50' : 'border-gray-200 hover:bg-gray-50',
                                !h.usable && 'cursor-not-allowed opacity-50 hover:bg-white')}>
                              <span className="min-w-0">
                                <span className="block font-medium text-gray-900">{h.parent_name}</span>
                                <span className="block truncate text-xs text-gray-500">
                                  {h.pack_name} · {h.credits_remaining} {h.credits_remaining === 1 ? 'credit' : 'credits'} left
                                  {h.expires_at ? ` · expires ${new Date(h.expires_at).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short' })}` : ''}
                                </span>
                              </span>
                              {!h.usable && <span className="shrink-0 text-xs text-gray-500">{h.reason}</span>}
                              {picked && <Check className="h-4 w-4 shrink-0 text-[#FA4D8D]" />}
                            </button>
                          );
                        })}
                    </div>
                    {packPick && (() => {
                      const h = holders.find((x) => x.purchase_id === packPick.purchaseId);
                      if (!h) return null;
                      const maxQty = Math.min(6, h.credits_remaining);
                      return (
                        <div className="mt-3 flex flex-wrap items-end gap-3">
                          <div>
                            <label className="mb-1 block text-xs font-medium text-gray-600">Child</label>
                            <SelectField value={packPick.childId} onChange={(v) => setPackPick({ ...packPick, childId: v })} aria-label="Child" className="h-9 w-48 px-3">
                              {h.children.length === 0 && <Opt value="">No child on their profile</Opt>}
                              {h.children.map((c) => <Opt key={c.id} value={c.id}>{c.name}</Opt>)}
                            </SelectField>
                          </div>
                          {maxQty > 1 && (
                            <div>
                              <label className="mb-1 block text-xs font-medium text-gray-600">Places</label>
                              <SelectField value={String(packPick.qty)} onChange={(v) => setPackPick({ ...packPick, qty: Number(v) })} aria-label="Places" className="h-9 w-24 px-3">
                                {Array.from({ length: maxQty }, (_, i) => <Opt key={i + 1} value={String(i + 1)}>{i + 1}</Opt>)}
                              </SelectField>
                            </div>
                          )}
                          <button onClick={bookWithPack} disabled={packBusy} className="h-9 rounded-lg bg-[#FA4D8D] px-4 text-sm font-medium text-white disabled:opacity-50">
                            {packBusy ? 'Booking…' : `Book with ${packPick.qty} ${packPick.qty === 1 ? 'credit' : 'credits'}`}
                          </button>
                          <button onClick={() => setShowManual(false)} className="h-9 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            ) : (<>
            <div className="text-sm font-semibold text-gray-900 mb-1">Add a booking taken outside BabyBrain</div>
            <p className="text-xs text-gray-500 mb-3">Recorded against the selected session so your roster and attendance stay complete.</p>
            {!!activityWixType[sessionActivity[sessionId]] && (
              <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {WIX_MANUAL_BOOKING_NOTE}
              </div>
            )}
            {slotIsFull && (
              <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                This slot is full{waitlisted.length > 0 ? ` and ${waitlisted.length} ${waitlisted.length === 1 ? 'family is' : 'families are'} on the waitlist` : ''}.
                Adding this booking raises its capacity from {currentSession?.capacity} to {(currentSession?.capacity ?? 0) + 1}
                {waitlisted.length > 0 ? ' — the new seat is yours, so waitlisted families are not offered it and keep their place in the queue.' : '.'}
              </div>
            )}
            {manualError && <div className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{manualError}</div>}
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Child / guest name <span className="text-[#FA4D8D]">*</span></label>
                <input value={manualForm.name} onChange={(e) => setManualForm({ ...manualForm, name: e.target.value })} placeholder="e.g. Mia Tan" className="h-9 w-48 rounded-lg border border-gray-300 px-3 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">Contact (optional)</label>
                <input value={manualForm.contact} onChange={(e) => setManualForm({ ...manualForm, contact: e.target.value })} placeholder="Phone or email" className="h-9 w-52 rounded-lg border border-gray-300 px-3 text-sm" />
              </div>
              <label className="flex h-9 items-center gap-2 text-sm text-gray-700">
                <Checkbox checked={manualForm.paid} onCheckedChange={(v) => setManualForm({ ...manualForm, paid: Boolean(v) })} className="data-[state=checked]:bg-[#FA4D8D]" />
                Paid outside BabyBrain
              </label>
              <button onClick={addManualBooking} disabled={savingManual || !manualForm.name.trim()} className="h-9 rounded-lg bg-[#FA4D8D] px-4 text-sm font-medium text-white disabled:opacity-50">
                {savingManual ? 'Adding…' : slotIsFull ? 'Increase the capacity and add this booking' : 'Add booking'}
              </button>
              <button onClick={() => setShowManual(false)} className="h-9 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
            </div>
            </>)}
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-6 border-b border-gray-200 mb-6 overflow-x-auto">
          {visibleTabs.map((tab) => (
            <button key={tab} onClick={() => selectTab(tab)}
              className={cn('flex items-center gap-2 text-sm font-medium pb-3 border-b-2 transition-colors',
                activeTab === tab ? 'text-[#FA4D8D] border-[#C90044]' : 'text-gray-500 border-transparent hover:text-gray-700')}>
              {tab === 'Bookings' && <CalendarDays className="w-4 h-4" />}
              {tab === 'Waitlist' && <UserPlus className="w-4 h-4" />}
              {tab === 'Attendance' && <CalendarCheck className="w-4 h-4" />}
              {tab}{tab === 'Waitlist' && waitlisted.length > 0 ? ` (${waitlisted.length})` : ''}
            </button>
          ))}
        </div>

        {loading && <RainbowLoader className="py-6" label="Loading bookings" />}

        <div className="flex flex-col gap-6 lg:flex-row">
          {/* Booking list — always on screen. On mobile the detail opens as a
              sheet over it (see mobileDetail); on lg it's the left column. */}
          <div className="w-full flex-shrink-0 lg:w-80">
            <div className="mb-4 flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={activeTab === 'Waitlist' ? 'Search waitlist...' : 'Search bookings...'}
                  className="w-full pl-10 pr-4 py-2.5 bg-white border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-pink-300" />
              </div>
              {(activeTab === 'Bookings' || activeTab === 'Waitlist') && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      aria-label={activeTab === 'Waitlist' ? 'Filter waitlist' : 'Filter bookings'}
                      className={cn(
                        'relative flex h-[42px] w-[42px] flex-shrink-0 items-center justify-center rounded-xl border bg-white text-gray-600 hover:bg-gray-50',
                        statusFilter === 'active' ? 'border-gray-200' : 'border-[#FA4D8D] text-[#FA4D8D]'
                      )}
                    >
                      <ListFilter className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44 rounded-xl border-gray-200 bg-white py-1 shadow-lg">
                    {(activeTab === 'Waitlist'
                      ? ([['active', 'On the waitlist'], ['cancelled', 'Cancelled only'], ['all', 'Both']] as const)
                      : ([['active', 'Active bookings'], ['cancelled', 'Cancelled only'], ['all', 'Active + cancelled']] as const)
                    ).map(([value, label]) => (
                      <DropdownMenuItem
                        key={value}
                        onSelect={() => { setStatusFilter(value); setSelected(0); }}
                        className="justify-between px-3 py-2 text-sm text-gray-700"
                      >
                        {label}
                        {statusFilter === value && <Check className="h-3.5 w-3.5 text-[#FA4D8D]" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            {activeTab === 'Bookings' && (
              <SessionAddOns
                sessionId={sessionId}
                seatIds={booked.map((r) => r.booking_id)}
                whoByBooking={new Map(booked.map((r) => [r.booking_id, r.parent_name ? `${r.child_name} (${r.parent_name})` : r.child_name]))}
              />
            )}
            <div className="space-y-2">
              {visibleBookings.map((b, idx) => (
                <div key={b.booking_id} id={`roster-row-${b.booking_id}`} onClick={() => { setSelected(idx); if (activeTab === 'Bookings') setMobileDetail(true); }}
                  className={cn('flex items-center gap-3 p-3 rounded-xl cursor-pointer transition-all duration-500',
                    selected === idx ? 'bg-pink-50 border border-pink-300' : 'hover:bg-gray-50 border border-transparent',
                    highlightId === b.booking_id && 'ring-2 ring-[#FA4D8D] ring-offset-2 bg-pink-100')}>
                  <div className={cn('w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0', PALETTE[idx % PALETTE.length])}>
                    {initials(b.child_name)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="font-medium text-gray-900 text-sm">{b.child_name}</span>
                    <div className="text-xs text-gray-500">
                      {[ageLabel(b.child_age_months), b.parent_name ? `Parent: ${b.parent_name}` : '']
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {b.has_medical && <span className="inline-block px-1.5 py-0.5 text-xs rounded bg-purple-300 text-purple-800">Medical Disclosure</span>}
                      {b.is_trial && <span className="inline-block px-1.5 py-0.5 text-xs rounded bg-pink-100 text-pink-800">Trial</span>}
                      {b.is_manual && <span className="inline-block px-1.5 py-0.5 text-xs rounded bg-blue-300 text-blue-800">Manual</span>}
                      {!b.is_manual && b.group_primary_name && <span className="inline-block px-1.5 py-0.5 text-xs rounded bg-blue-100 text-blue-700">With {b.group_primary_name}</span>}
                      {b.skill_level && <span className="inline-block px-1.5 py-0.5 text-xs rounded bg-orange-300 text-orange-800 capitalize">{b.skill_level}</span>}
                    </div>
                  </div>
                  {b.status === 'cancelled' ? (
                    <span className="inline-block px-2 py-0.5 text-xs rounded-full bg-red-100 text-red-700">Cancelled</span>
                  ) : (
                    <span className={cn('inline-block px-2 py-0.5 text-xs rounded-full', payBadge(b).cls)}>
                      {payBadge(b).label}
                    </span>
                  )}
                </div>
              ))}
              {!loading && rosterLoading && <LoadingRows label="Loading bookings…" count={2} />}
              {!loading && !rosterLoading && visibleBookings.length === 0 && BOUTIQUE && (
                <EmptyState
                  icon={activeTab === 'Waitlist' ? UserPlus : CalendarCheck}
                  tone={activeTab === 'Waitlist' ? 'blue' : 'purple'}
                  title={activeTab === 'Waitlist'
                    ? statusFilter === 'cancelled' ? 'No cancelled waitlist places' : 'No one on the waitlist'
                    : activeTab === 'Bookings' && statusFilter === 'cancelled'
                    ? 'No cancelled bookings'
                    : "No one's booked yet"}
                  detail="For this session."
                />
              )}
              {!loading && !rosterLoading && visibleBookings.length === 0 && !BOUTIQUE && (
                <div className="text-sm text-gray-400 px-1">
                  {activeTab === 'Waitlist'
                    ? statusFilter === 'cancelled' ? 'No cancelled waitlist places for this session.' : 'No one on the waitlist for this session.'
                    : activeTab === 'Bookings' && statusFilter === 'cancelled'
                    ? 'No cancelled bookings for this session.'
                    : 'No bookings for this session.'}
                </div>
              )}
              {activeTab === 'Bookings' && wixAttendeesLoading && (
                <div className="px-1 text-xs text-gray-400">Checking Wix for direct bookings…</div>
              )}
              {activeTab === 'Bookings' && orphanedWixAttendees.length > 0 && (
                <div className="space-y-2">
                  <div className="px-1 text-xs font-medium text-gray-500">
                    Confirmed on Wix, but with no local booking record here — either booked directly on Wix, or a BabyBrain booking that failed to save locally. Can't be edited or marked for attendance from this page.
                  </div>
                  {orphanedWixAttendees.map((a) => (
                    <div key={a.id} className="flex items-center gap-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3">
                      <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-indigo-200 text-sm font-bold text-indigo-800">
                        {initials(`${a.firstName} ${a.lastName}`.trim() || 'Wix Customer')}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-gray-900">
                          {`${a.firstName} ${a.lastName}`.trim() || 'Wix customer'}
                        </div>
                        <div className="truncate text-xs text-gray-500">
                          {[a.email, a.phone].filter(Boolean).join(' · ')}
                          {a.participants > 1 ? ` · ${a.participants} participants` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="mt-4 flex flex-col gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2">
              {/* Describes whichever list is actually shown above (booked on
                  Bookings/Attendance, waitlisted on Waitlist) — this used to
                  always read `booked.length`, so it kept saying "N bookings"
                  even on the Waitlist tab. */}
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-gray-500">
                <span className="whitespace-nowrap">
                  {listSource.length}{' '}
                  {statusFilter === 'cancelled' && activeTab !== 'Attendance' ? 'cancelled'
                    : activeTab === 'Waitlist' ? statusFilter === 'all' ? 'on the waitlist or cancelled' : 'on the waitlist'
                    : listSource.length === 1 ? 'booking' : 'bookings'}
                  {/* "2 bookings of 6", then the Full / spaces-left chip on its
                      own: the chip used to sit in the middle of the sentence
                      ("1 bookings · Full · of 1"). */}
                  {spacesLeft != null && activeTab !== 'Waitlist' && !(statusFilter === 'cancelled' && activeTab !== 'Attendance')
                    ? ` of ${wixCap}` : ''}
                </span>
                {/* The waitlist has no cap, so the session's "Full · of N"
                    readout doesn't belong beside its count: it read as
                    "2 on waitlist of 2", as if the waitlist were full. */}
                {spacesLeft != null && activeTab !== 'Waitlist' && (
                  <>
                    <span className="text-gray-300">·</span>
                    <span className={cn(
                      'whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium',
                      spacesLeft === 0 ? 'bg-red-100 text-red-600'
                        : spacesLeft <= 3 ? 'bg-amber-100 text-amber-700'
                        : 'bg-green-100 text-green-700'
                    )}>
                      {spacesLeft === 0 ? 'Full' : `${spacesLeft} ${spacesLeft === 1 ? 'space' : 'spaces'} left`}
                    </span>
                  </>
                )}
                {wixClassOverflow > 0 && (
                  <span className="text-gray-400">· {wixClassOverflow} held beyond Wix capacity</span>
                )}
              </span>
              {/* One shared chat with every parent holding a seat on this slot
                  (pending included, same set the capacity readout uses — see
                  messageableParentIds above), so the vendor can broadcast to
                  the whole session instead of messaging each parent one at a
                  time. */}
              {(activeTab === 'Waitlist' ? waitingParentIds : messageableParentIds).size > 0 && (
                <button
                  onClick={() => messageAllParents(activeTab === 'Waitlist' ? 'waitlist' : 'booked')}
                  disabled={messagingAll}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#FA4D8D] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60"
                >
                  <MessageSquare className="w-3.5 h-3.5" /> {messagingAll ? 'Opening chat…' : activeTab === 'Waitlist' ? 'Message waitlist' : 'Message parents'}
                </button>
              )}
            </div>
            {messageAllError && (
              <p className="mt-2 text-xs font-medium text-red-600">{messageAllError}</p>
            )}
          </div>

          {/* Bookings detail. Desktop: the right-hand column. Mobile: a bottom
              sheet that slides up over the list when a booking is tapped
              (mobileDetail). It's one element re-styled at the lg breakpoint —
              the detail markup isn't duplicated. */}
          {activeTab === 'Bookings' && (
            <>
              {/* Dimmer behind the mobile sheet; tap to dismiss. */}
              <div
                onClick={() => setMobileDetail(false)}
                aria-hidden="true"
                className={cn(
                  'fixed inset-0 z-40 bg-black/40 transition-opacity duration-200 lg:hidden',
                  sheetOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
                )}
              />
              <div
                style={{ transform: sheetOpen ? `translateY(${dragY}px)` : 'translateY(100%)' }}
                className={cn(
                  // Mobile: a bottom sheet. One transform channel drives both the
                  // open/close slide and the live drag offset.
                  'fixed inset-x-0 bottom-0 z-50 flex max-h-[85vh] flex-col rounded-t-2xl border-t border-gray-200 bg-white shadow-2xl',
                  // White apron below the sheet, so an upward rubber-band pull
                  // doesn't flash the page behind it.
                  "after:absolute after:inset-x-0 after:top-full after:h-16 after:bg-white after:content-['']",
                  // Ease back (no bounce) on release — a down-pull past the
                  // threshold has already triggered the close by now, so this
                  // only ever animates a short drag or a denied up-pull home.
                  dragging ? 'transition-none' : 'transition-transform duration-200 ease-out',
                  // Desktop: plain right-hand column — no transform, no sheet chrome.
                  'lg:static lg:z-auto lg:block lg:max-h-none lg:flex-1 lg:rounded-xl lg:border lg:shadow-none lg:!transform-none lg:!transition-none lg:after:hidden',
                )}
              >
                {/* Drag handle — pointer-only, above the scrolling body so it
                    stays put. Down drags the sheet 1:1 and dismisses past a
                    threshold; up is rubber-banded and springs back. */}
                <div
                  aria-hidden="true"
                  onPointerDown={onSheetGrabStart}
                  onPointerMove={onSheetGrabMove}
                  onPointerUp={onSheetGrabEnd}
                  onPointerCancel={onSheetGrabEnd}
                  className="flex shrink-0 touch-none cursor-grab justify-center py-3 active:cursor-grabbing lg:hidden"
                >
                  <div className={cn(
                    'h-1.5 rounded-full transition-all duration-150',
                    dragging ? 'w-14 bg-[#FA4D8D]' : 'w-10 bg-gray-300',
                  )} />
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setMobileDetail(false)}
                  className="absolute right-3 top-2 rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 lg:hidden"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1 lg:overflow-visible lg:p-5">
              {sel ? (
                <>
                  <div className="flex items-center gap-3 mb-5">
                    <div className="w-12 h-12 rounded-full bg-pink-100 flex items-center justify-center text-lg font-bold text-pink-600">{initials(sel.child_name)}</div>
                    <div>
                      <h3 className="font-semibold text-gray-900">{sel.child_name}</h3>
                      <p className="text-sm text-gray-500">
                        {ageLabel(sel.child_age_months)}
                        {!sel.is_manual && sel.group_primary_name && (
                          <span>{ageLabel(sel.child_age_months) ? ' · ' : ''}With {sel.group_primary_name}</span>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="space-y-4">
                    <div>
                      <div className="text-xs text-gray-500 mb-1">Payment</div>
                      <div className="text-sm text-gray-700">{payDetail(sel)}</div>
                    </div>
                    {sel.parent_name && (
                      <div>
                        <div className="text-xs text-gray-500 mb-1">Booked by</div>
                        <div className="text-sm text-gray-700">{sel.parent_name}</div>
                      </div>
                    )}
                    <div>
                      <div className="text-xs text-gray-500 mb-2">Medical Disclosure</div>
                      <div className={cn('flex items-start gap-2 px-3 py-2 rounded-lg', sel.has_medical ? 'bg-purple-50' : 'bg-gray-50')}>
                        <Shield className={cn('w-4 h-4 mt-0.5 shrink-0', sel.has_medical ? 'text-purple-600' : 'text-gray-400')} />
                        <span className={cn('text-sm whitespace-pre-wrap', sel.has_medical ? 'text-purple-700' : 'text-gray-500')}>
                          {sel.medical_disclosure || (sel.has_medical ? 'On file' : 'None provided')}
                        </span>
                      </div>
                    </div>
                    {/* Whatever this activity asked the parent for (00074) —
                        only rendered when there is an answer, so activities
                        that ask nothing don't grow an empty row. */}
                    {sel.info_response && (
                      <div>
                        <div className="text-xs text-gray-500 mb-2">Information you requested</div>
                        <div className="flex items-start gap-2 rounded-lg bg-blue-50 px-3 py-2">
                          <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
                          <span className="whitespace-pre-wrap text-sm text-blue-800">{sel.info_response}</span>
                        </div>
                      </div>
                    )}
                    <div>
                      <div className="text-xs text-gray-500 mb-2">Waivers &amp; consents</div>
                      {sel.policies_accepted > 0 ? (
                        <div className="rounded-lg bg-green-50 px-3 py-2 space-y-1.5">
                          {(policyAcceptances[sel.booking_id] ?? []).length === 0 ? (
                            <RainbowLoader size="sm" className="justify-start py-0.5" label="Loading waivers" />
                          ) : (
                            policyAcceptances[sel.booking_id].map((p) => (
                              <div key={p.policy_id} className="flex items-start gap-2">
                                <FileCheck className="w-4 h-4 mt-0.5 shrink-0 text-green-600" />
                                <div className="text-sm text-green-700">
                                  {p.policy_title}
                                  <span className="block text-xs text-green-600/80">
                                    Accepted {sgDateTime(p.accepted_at)}
                                  </span>
                                </div>
                              </div>
                            ))
                          )}
                          <button
                            type="button"
                            onClick={() => navigate('/settings?tab=policies')}
                            className="text-xs font-medium text-green-700 underline underline-offset-2 hover:text-green-800"
                          >
                            View waivers &amp; consents →
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-50">
                          <FileCheck className="w-4 h-4 text-gray-400" />
                          <span className="text-sm text-gray-500">
                            {sel.is_manual ? 'Manual booking — collected offline' : 'None on file'}
                          </span>
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="text-xs text-gray-500 mb-1">Attendance</div>
                      <div className="flex items-center gap-2">
                        <Clock className="w-4 h-4 text-yellow-500" />
                        <span className="text-sm text-gray-700 capitalize">{sel.attendance_status ?? 'Not marked'}</span>
                      </div>
                    </div>
                    {sel.child_id && (
                      <div>
                        <div className="text-xs text-gray-500 mb-1">Skill level (this session)</div>
                        <SelectField
                          value={sel.skill_level ?? ''}
                          disabled={!canManage || savingSkill}
                          onChange={(v) => setSkillLevel(sel, v)}
                          aria-label="Skill level for this session"
                          className="w-full px-3 py-2"
                        >
                          <Opt value="">Not set</Opt>
                          {['beginner', 'intermediate', 'advanced'].map((l) => (
                            <Opt key={l} value={l}>{l[0].toUpperCase() + l.slice(1)}</Opt>
                          ))}
                        </SelectField>
                      </div>
                    )}
                  </div>
                  {sel.user_id ? (
                    <button
                      onClick={() => messageParent(sel.user_id!)}
                      disabled={messaging}
                      className="flex items-center gap-2 mt-6 text-sm text-[#FA4D8D] font-medium hover:underline disabled:opacity-60"
                    >
                      <MessageSquare className="w-4 h-4" /> {messaging ? 'Opening chat…' : 'Message parent'}
                    </button>
                  ) : (
                    <button disabled className="flex items-center gap-2 mt-6 text-sm text-gray-400 cursor-not-allowed" title="Manual bookings have no parent account to message">
                      <MessageSquare className="w-4 h-4" /> Message parent
                    </button>
                  )}
                  {messageError && (
                    <p className="mt-2 text-xs font-medium text-red-600">{messageError}</p>
                  )}
                  {sel.status === 'cancelled' && outcomes[sel.booking_id] && outcomes[sel.booking_id] !== 'none' && (
                    <p className="mt-4 rounded-lg bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-800">
                      {OUTCOME_TEXT[outcomes[sel.booking_id]]}
                    </p>
                  )}
                  {sel.status === 'cancelled' && outcomes[sel.booking_id] === 'none' && ['credit', 'token', 'cash'].includes(sel.paid_via ?? '') && (
                    <p className="mt-4 rounded-lg bg-gray-50 px-3 py-2 text-xs font-medium text-gray-600">
                      Nothing was given back for this cancellation.
                    </p>
                  )}
                  {canManage && (
                    <div className="mt-3">
                      <button
                        onClick={() => issueToken(sel.booking_id)}
                        disabled={issuing || issuedFor === sel.booking_id || !!tokenStatus[sel.booking_id]}
                        className="flex items-center gap-2 text-sm font-medium text-gray-700 hover:text-gray-900 disabled:opacity-60"
                      >
                        <Gift className="w-4 h-4" />
                        {tokenStatus[sel.booking_id] === 'redeemed' ? 'Make-up token redeemed' : tokenStatus[sel.booking_id] || issuedFor === sel.booking_id ? 'Make-up token issued ✓' : issuing ? 'Issuing…' : 'Issue make-up token'}
                      </button>
                      {/* Only worth showing while a token can still be issued. */}
                      {!tokenStatus[sel.booking_id] && issuedFor !== sel.booking_id && (
                        <div className="mt-2">{expiryPicker}</div>
                      )}
                      {tokenError && <p className="mt-2 text-xs font-medium text-red-600">{tokenError}</p>}
                    </div>
                  )}

                  {/* Per-booking actions (QA 04/09). */}
                  {canManage && sel.status !== 'cancelled' && (
                    <div className="mt-6 border-t border-gray-100 pt-4">
                      {editingManual === sel.booking_id ? (
                        <div className="space-y-3">
                          <div className="text-sm font-medium text-gray-900">Edit this manual entry</div>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-gray-600">Child / guest name</label>
                            <input
                              value={manualEdit.name}
                              onChange={(e) => setManualEdit({ ...manualEdit, name: e.target.value })}
                              className="h-9 w-full rounded-lg border border-gray-300 px-3 text-sm"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-gray-600">Contact (optional)</label>
                            <input
                              value={manualEdit.contact}
                              onChange={(e) => setManualEdit({ ...manualEdit, contact: e.target.value })}
                              placeholder="Phone or email"
                              className="h-9 w-full rounded-lg border border-gray-300 px-3 text-sm"
                            />
                          </div>
                          <label className="flex items-center gap-2 text-sm text-gray-700">
                            <Checkbox
                              checked={manualEdit.paid}
                              onCheckedChange={(v) => setManualEdit({ ...manualEdit, paid: Boolean(v) })}
                              className="data-[state=checked]:bg-[#FA4D8D]"
                            />
                            Paid outside BabyBrain
                          </label>
                          <div className="flex gap-2">
                            <button
                              onClick={() => saveManualEdit(sel.booking_id)}
                              disabled={rowBusy || !manualEdit.name.trim()}
                              className="h-9 rounded-lg bg-[#FA4D8D] px-4 text-sm font-medium text-white disabled:opacity-50"
                            >
                              {rowBusy ? 'Saving…' : 'Save changes'}
                            </button>
                            <button
                              onClick={() => { setEditingManual(null); setRowError(null); }}
                              className="h-9 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : cancelFor === sel.booking_id ? (
                        <div className="space-y-3">
                          <div className="text-sm font-medium text-gray-900">Cancel {sel.child_name}&rsquo;s booking</div>
                          <p className="text-xs text-gray-500">
                            The parent is notified and the place is freed either way.
                          </p>
                          <div>
                            <label className="mb-1 block text-xs font-medium text-gray-600">Refund</label>
                            <SelectField
                              value={cancelMode}
                              onChange={(v) => setCancelMode(v as 'refund' | 'none')}
                              aria-label="Refund"
                              className="h-9 w-full px-3"
                            >
                              <Opt value="refund">Refund as package credit / make-up token</Opt>
                              <Opt value="none">No refund</Opt>
                            </SelectField>
                          </div>
                          {cancelMode === 'none' && (
                            <div className="space-y-2">
                              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                                Payment for this activity is non-refundable, if cancelled. No package credit or make-up token is returned.
                              </p>
                              <div>
                                <label className="mb-1 block text-xs font-medium text-gray-600">
                                  Reason <span className="text-[#FA4D8D]">*</span>
                                </label>
                                <textarea
                                  value={cancelReason}
                                  onChange={(e) => setCancelReason(e.target.value)}
                                  rows={2}
                                  placeholder="Why is no refund being given?"
                                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                                />
                              </div>
                            </div>
                          )}
                          <div className="flex gap-2">
                            <button
                              onClick={() => cancelBooking(sel)}
                              disabled={rowBusy || (cancelMode === 'none' && !cancelReason.trim())}
                              className="h-9 rounded-lg bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                            >
                              {rowBusy ? 'Cancelling…' : 'Confirm cancellation'}
                            </button>
                            <button
                              onClick={() => { setCancelFor(null); setRowError(null); }}
                              className="h-9 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                              Keep booking
                            </button>
                          </div>
                        </div>
                      ) : moveFor === sel.booking_id ? (
                        <div className="space-y-3">
                          <div className="text-sm font-medium text-gray-900">Move {sel.child_name}&rsquo;s booking</div>
                          <p className="text-xs text-gray-500">
                            To another session of this {moveTermSlots ? 'term' : 'class'}. Every child on the same booking moves together{sel.is_manual ? '' : ', and the parent is told'}.
                          </p>
                          {moveOptions === null ? (
                            <p className="text-xs text-gray-500">Loading sessions…</p>
                          ) : moveOptions.length === 0 ? (
                            <p className="text-xs text-gray-500">There are no other upcoming sessions of this {moveTermSlots ? 'term' : 'class'}.</p>
                          ) : (
                            <>
                              <div>
                                <label className="mb-1 block text-xs font-medium text-gray-600">New session</label>
                                <SelectField value={moveTarget} onChange={(v) => { setMoveTarget(v); setMoveRaise(false); }} aria-label="New session" className="h-9 w-full px-3">
                                  <Opt value="">Choose a session…</Opt>
                                  {moveOptions.map((o) => (
                                    <Opt key={o.id} value={o.id}>
                                      {sgDateTime(o.starts_at)}{o.capacity != null ? ` · ${o.taken}/${o.capacity}${o.taken >= o.capacity ? ' full' : ''}` : ''}
                                    </Opt>
                                  ))}
                                </SelectField>
                              </div>
                              {(() => {
                                const t = moveOptions.find((o) => o.id === moveTarget);
                                const isWixClass = activityWixType[sessionActivity[sessionId]] === 'CLASS';
                                if (!t || t.capacity == null || t.taken < t.capacity) return null;
                                return isWixClass ? (
                                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                                    That session is full, and this class&rsquo;s capacity is set in Wix. Raise it in Wix first, then move the booking.
                                  </p>
                                ) : (
                                  <label className="flex items-start gap-2 text-sm text-gray-700">
                                    <Checkbox checked={moveRaise} onCheckedChange={(v) => setMoveRaise(Boolean(v))} className="mt-0.5 data-[state=checked]:bg-[#FA4D8D]" />
                                    That session is full. Raise its capacity so this booking fits.
                                  </label>
                                );
                              })()}
                            </>
                          )}
                          <div className="flex gap-2">
                            <button
                              onClick={() => moveBooking(sel)}
                              disabled={rowBusy || !moveTarget}
                              className="h-9 rounded-lg bg-[#FA4D8D] px-4 text-sm font-medium text-white disabled:opacity-50"
                            >
                              {rowBusy ? 'Moving…' : 'Move booking'}
                            </button>
                            <button
                              onClick={() => { setMoveFor(null); setRowError(null); }}
                              className="h-9 rounded-lg border border-gray-300 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                              Keep it here
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-4">
                          {/* A manual entry is the vendor's own offline record — correct
                              it or remove it. A parent's booking is neither. */}
                          {sel.is_manual && (
                            <>
                              <button
                                onClick={() => startManualEdit(sel)}
                                className="flex items-center gap-2 text-sm font-medium text-gray-700 hover:text-gray-900"
                              >
                                <Pencil className="h-4 w-4" /> Edit entry
                              </button>
                              <button
                                onClick={() => setDeleteManualTarget(sel)}
                                disabled={rowBusy}
                                className="flex items-center gap-2 text-sm font-medium text-red-600 hover:text-red-700 disabled:opacity-60"
                              >
                                <Trash2 className="h-4 w-4" /> Delete entry
                              </button>
                            </>
                          )}
                          {(sel.status === 'confirmed' || sel.status === 'pending') && !NO_WAITLIST_WIX_TYPES.includes(activityWixType[sessionActivity[sessionId]] ?? '') && (
                            <button
                              onClick={() => openMove(sel)}
                              disabled={rowBusy}
                              className="flex items-center gap-2 text-sm font-medium text-gray-700 hover:text-gray-900 disabled:opacity-60"
                            >
                              <CalendarDays className="h-4 w-4" /> Move to another session
                            </button>
                          )}
                          <button
                            onClick={() => openCancel(sel)}
                            disabled={rowBusy}
                            className="flex items-center gap-2 text-sm font-medium text-red-600 hover:text-red-700 disabled:opacity-60"
                          >
                            <XCircle className="h-4 w-4" /> Cancel this booking
                          </button>
                        </div>
                      )}
                      {rowError && <p className="mt-2 text-xs font-medium text-red-600">{rowError}</p>}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-sm text-gray-400">Select a booking.</div>
              )}
                </div>
              </div>
            </>
          )}

          {/* Waitlist */}
          {activeTab === 'Waitlist' && (
            <div className="flex-1 bg-white rounded-xl border border-gray-200 p-5">
              <div className="flex flex-wrap items-center gap-4 mb-5 text-sm">
                {currentSessionIsWixClass && wixCap != null ? (
                  <span>
                    Capacity <strong className="text-gray-900">{wixClassOnWix}/{wixCap}</strong> on Wix
                    {wixClassOverflow > 0 && (
                      <>
                        <span className="text-gray-300"> · </span>
                        <strong className="text-gray-900">+{wixClassOverflow}</strong> on BabyBrain
                      </>
                    )}
                  </span>
                ) : (
                  // wixHeld degrades to the plain held-local count (pending
                  // included) for a non-Wix session, since wixDerived is 0
                  // when there's no wix_slot_key to trust — using it here too
                  // instead of `booked.length` keeps this in step with the
                  // same figure Dashboard/Schedule show for the identical
                  // session, not just the Wix-class branch above.
                  <span>Capacity <strong className="text-gray-900">{wixHeld}/{currentSession?.capacity ?? '∞'}</strong></span>
                )}
                <span className="text-gray-300">•</span>
                <span>Waitlist <strong className="text-gray-900">{waitlisted.length}</strong></span>
              </div>
              <div className="space-y-3">
                <h4 className="text-sm font-medium text-gray-700">Waitlist (in order)</h4>
                {messageError && <p className="text-xs font-medium text-red-600">{messageError}</p>}
                {waitlisted.map((p, idx) => (
                  <div key={p.booking_id} className="flex flex-wrap items-center gap-3 p-3 bg-gray-50 rounded-xl">
                    <span className="w-6 h-6 bg-gray-200 rounded-full flex items-center justify-center text-xs font-medium text-gray-700">{p.waitlist_position ?? idx + 1}</span>
                    <div className={cn('w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold', PALETTE[idx % PALETTE.length])}>{initials(p.child_name)}</div>
                    <div className="flex-1">
                      <div className="font-medium text-gray-900 text-sm">{p.child_name}</div>
                      <div className="text-xs text-gray-500">{[ageLabel(p.child_age_months), p.parent_name ? `Parent: ${p.parent_name}` : null].filter(Boolean).join(' · ')}</div>
                    </div>
                    {/* One family at a time, as on the Bookings tab (sheet 17 Nov). */}
                    {p.user_id && (
                      <Button size="sm" variant="outline" disabled={messaging} onClick={() => messageParent(p.user_id!)} className="rounded-lg text-xs">
                        <MessageSquare className="h-3.5 w-3.5" /> Message
                      </Button>
                    )}
                    {canManage && (
                      <div className="flex gap-2">
                        {p.waitlist_pay_invited ? (
                          <Button
                            size="sm"
                            disabled
                            className="rounded-lg text-xs bg-green-100 text-green-700 border border-green-200"
                          >
                            <Check className="h-3.5 w-3.5" /> Invited
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            disabled={promotingId === p.booking_id}
                            onClick={() => promote(p.booking_id)}
                            className="rounded-lg text-xs bg-green-500 text-white hover:bg-green-600"
                          >
                            {promotingId === p.booking_id ? 'Promoting…' : 'Promote + notify'}
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => removeBooking(p.booking_id)} className="rounded-lg text-xs bg-red-50 text-red-600 hover:bg-red-100 border border-red-200">Remove</Button>
                      </div>
                    )}
                  </div>
                ))}
                {rosterLoading && <LoadingRows label="Loading waitlist…" />}
                {!rosterLoading && waitlisted.length === 0 && <div className="text-sm text-gray-400">No one on the waitlist.</div>}
              </div>
              {/* Waitlist places that were cancelled (by the parent, by you, or because they
                  booked another way). They were never bookings, so they're listed here
                  rather than under Bookings → Cancelled. */}
              {!rosterLoading && waitlistCancelled.length > 0 && (
                <div className="mt-5 space-y-2">
                  <h4 className="text-sm font-medium text-gray-700">No longer on the waitlist</h4>
                  {waitlistCancelled.map((p, idx) => (
                    <div key={p.booking_id} className="flex items-center gap-3 rounded-xl border border-dashed border-gray-200 p-3 opacity-80">
                      <div className={cn('w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold', PALETTE[idx % PALETTE.length])}>{initials(p.child_name)}</div>
                      <div className="flex-1">
                        <div className="font-medium text-gray-900 text-sm">{p.child_name}</div>
                        <div className="text-xs text-gray-500">{ageLabel(p.child_age_months)}</div>
                      </div>
                      <span className="inline-block px-2 py-0.5 text-xs rounded-full bg-red-100 text-red-700">Cancelled</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-start gap-2 mt-5 p-3 bg-blue-50 rounded-xl">
                <Info className="w-4 h-4 text-blue-500 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-blue-700">Promoting confirms a family that already paid (package credit, make-up token, or a free session). On a paid session they haven't paid for, it sends them a "pay now" link instead — their place is confirmed once they pay.</p>
              </div>
            </div>
          )}

          {/* Attendance */}
          {activeTab === 'Attendance' && (
            <div className="flex-1 bg-white rounded-xl border border-gray-200 p-5">
              {/* The picker now reaches back over recent sessions (QA 04/09), so
                  say plainly when the roster on screen is one that already ran. */}
              {currentSessionIsPast && (
                <div className="mb-4 flex items-start gap-2 rounded-xl bg-amber-50 p-3">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <p className="text-xs text-amber-800">
                    This session has already run — you can still mark and save attendance for it.
                  </p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-5">
                <div className="flex items-center gap-2 px-3 py-1.5 bg-green-100 rounded-lg">
                  <Check className="w-4 h-4 text-green-600" /><span className="text-sm font-medium text-green-700">Present {presentCount}</span>
                </div>
                <div className="flex items-center gap-2 px-3 py-1.5 bg-red-100 rounded-lg">
                  <X className="w-4 h-4 text-red-600" /><span className="text-sm font-medium text-red-700">Absent {absentCount}</span>
                </div>
                <span className="ml-auto text-sm text-gray-700"><strong>{booked.length}</strong> booked</span>
              </div>
              {/* Absent families get a make-up token from this roster, so the
                  expiry has to be settable here too. */}
              <div className="mb-4 flex flex-wrap items-center gap-3">
                {canManage && expiryPicker}
                <div className="ml-auto shrink-0">
                  <button
                    onClick={startExport}
                    disabled={booked.length === 0}
                    className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" /> Export CSV
                  </button>
                </div>
                {tokenError && <p className="basis-full text-xs font-medium text-red-600">{tokenError}</p>}
              </div>
              <div className="border border-gray-200 rounded-xl overflow-x-auto mb-5">
                <div className={cn(ROSTER_COLS, 'px-4 py-2.5 bg-gray-50 text-xs font-medium text-gray-500')}>
                  <div>Present</div><div>Child</div><div>Status</div><div>Make-up token</div>
                </div>
                {booked.map((c) => {
                  const cur = attDraft[c.booking_id] ?? c.attendance_status;
                  const tok = tokenStatus[c.booking_id];
                  return (
                    <div key={c.booking_id} className={cn(ROSTER_COLS, 'px-4 py-3 border-t border-gray-100 items-center')}>
                      <Checkbox className="data-[state=checked]:bg-[#FA4D8D]" checked={cur === 'present'}
                        onCheckedChange={(v) => setAttDraft({ ...attDraft, [c.booking_id]: v ? 'present' : 'absent' })} />
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="w-8 h-8 flex-shrink-0 rounded-full bg-pink-300 text-pink-800 flex items-center justify-center text-xs font-bold">{initials(c.child_name)}</div>
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-gray-900 break-words">{c.child_name}</div>
                          <div className="text-xs text-gray-500">{ageLabel(c.child_age_months)}</div>
                        </div>
                      </div>
                      <span className={cn('text-sm capitalize', cur === 'present' ? 'text-green-600' : cur === 'absent' ? 'text-red-600' : 'text-gray-400')}>
                        {cur ?? 'Not marked'}
                      </span>
                      <div>
                        {tok === 'redeemed' ? (
                          <span className="inline-block px-2 py-0.5 text-xs rounded-full bg-purple-300 text-purple-800">Redeemed</span>
                        ) : tok ? (
                          <span className="inline-block px-2 py-0.5 text-xs rounded-full bg-green-300 text-green-800">Issued ✓</span>
                        ) : cur === 'absent' && canManage ? (
                          <button
                            onClick={() => issueToken(c.booking_id)}
                            disabled={issuing}
                            className="px-2.5 py-1 text-xs font-medium rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                          >
                            Add token
                          </button>
                        ) : (
                          <span className="text-sm text-gray-300">—</span>
                        )}
                      </div>
                    </div>
                  );
                })}
                {rosterLoading && <div className="p-3"><LoadingRows label="Loading attendees…" /></div>}
                {!rosterLoading && booked.length === 0 && <div className="px-4 py-6 text-center text-sm text-gray-400">No confirmed attendees.</div>}
              </div>
              {canManage && (
                <Button onClick={saveRoster} disabled={rosterSaving} className="w-full gradient-primary text-white rounded-xl hover:opacity-90 gap-2">
                  <Save className="w-4 h-4" /> {rosterSaving ? 'Saving…' : 'Save roster'}
                </Button>
              )}
              {(rosterError || rosterNotice) && (
                <p className={cn('mt-2 text-center text-sm font-medium', rosterError ? 'text-red-600' : 'text-green-700')}>
                  {rosterError ?? rosterNotice}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Only shown when this activity mandates medical disclosure — otherwise
          there's nothing to toggle and startExport() skips straight to the
          download. */}
      {exportDialogOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-lg">
            <h3 className="text-sm font-semibold text-gray-900">Include medical notes?</h3>
            <p className="mt-1 text-xs text-gray-500">
              This activity asks parents for medical disclosures. Include them as a column in the exported CSV?
            </p>
            <label className="mt-3 flex items-center gap-2 text-xs text-gray-600">
              <Checkbox
                className="data-[state=checked]:bg-[#FA4D8D]"
                checked={rememberExportChoice}
                onCheckedChange={(v) => setRememberExportChoice(!!v)}
              />
              Remember my choice for this activity
            </label>
            <div className="mt-4 flex flex-col gap-2">
              <Button onClick={() => downloadRosterCsv(true)} className="w-full gradient-primary text-white rounded-xl hover:opacity-90">
                Include medical notes
              </Button>
              <button
                onClick={() => downloadRosterCsv(false)}
                className="w-full rounded-xl border border-gray-200 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Export without medical notes
              </button>
              <button
                onClick={() => setExportDialogOpen(false)}
                className="w-full text-xs font-medium text-gray-400 hover:text-gray-600"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteManualTarget}
        onOpenChange={(open) => { if (!open) setDeleteManualTarget(null); }}
        title={deleteManualTarget ? `Delete the manual entry for ${deleteManualTarget.child_name}?` : ''}
        description="It's removed from the roster for good."
        confirmLabel="Delete"
        loading={rowBusy}
        onConfirm={() => deleteManualTarget && deleteManualBooking(deleteManualTarget)}
      />
    </div>
  );
}
