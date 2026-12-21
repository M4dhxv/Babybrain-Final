import { useEffect, useSyncExternalStore } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/auth/AuthProvider';
import { publishedSlotUpdate } from './termSlotUpdate';

/**
 * Term enrolment (migration 00243).
 *
 * Terms and their slots live in Supabase (terms, term_slots); publishing runs
 * publish_term(), which writes the term's sessions as ordinary
 * activity_sessions rows, so a published term's classes show on the schedule
 * and to parents like any other session. The "Offer this activity as a term"
 * switch is activities.terms_enabled.
 *
 * Gated: the Terms tab, the switch and the calendar overlay only show when the
 * preview flag is on (dev build, a build pointed at the test database, or
 * `?terms=preview` once, which is remembered). That keeps a push to main from
 * exposing half a feature to vendors.
 */

const FLAG_KEY = 'bb_terms_preview';

// The term tables are newer than the generated Database types.
const db = supabase as unknown as SupabaseClient;

// The babybrain-test Supabase project. A build pointed at it (the test site and
// its previews) has the preview on by default, so admins testing there need no
// special link. Production builds are always on (launched 2026-12).
const TEST_SUPABASE_REF = 'imlfhepnucytyajxpoum';

export function termsPreviewEnabled(): boolean {
  try {
    if (import.meta.env.DEV) return true;
    // Terms are launched: production is always on (a stale `?terms=off` from testing cannot hide them).
    const testBuild = String(import.meta.env.VITE_SUPABASE_URL ?? '').includes(TEST_SUPABASE_REF);
    if (!testBuild) return true;
    // `?terms=` may sit before the hash (/vendor?terms=preview#/activities) or
    // inside the hash route (/vendor#/activities?terms=preview); read both.
    const inHash = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('terms');
    const p = new URLSearchParams(window.location.search).get('terms') ?? inHash;
    if (p === 'preview') window.localStorage.setItem(FLAG_KEY, '1');
    if (p === 'off') window.localStorage.setItem(FLAG_KEY, '0');
    const stored = window.localStorage.getItem(FLAG_KEY);
    // Test site: on unless `?terms=off` was used on this device.
    return stored !== '0';
  } catch {
    return false;
  }
}

/** A list of slots a parent picks one from (Flexible terms). A Simple term has exactly one. */
export type TermGroup = { id: string; name: string };

/** How parents choose (00264): 'simple' = one list of slots, pick one;
 *  'flexible' = several groups, pick one slot from each and keep that pair every week. */
export type SlotMode = 'simple' | 'flexible';

/** What a family gets back when they withdraw before a term starts (00274). */
export type WithdrawMode = 'money' | 'credit' | 'none';

export type TermSlot = {
  id: string;
  /** The group this slot belongs to. */
  groupId: string;
  /** 0 = Sunday … 6 = Saturday. The session repeats on each of these days. */
  days: number[];
  time: string; // HH:MM
  duration: number; // mins
  /** '' = same venue as the activity. */
  locationId: string;
  capacity: number;
  /** yyyy-mm-dd of the first session (or first on/after, per `days`). */
  start: string;
  weeks: number;
  /** Run for exactly this many sessions (skipped dates don't count, so a
   *  holiday pushes the end out). null = run for `weeks` weeks instead. */
  count: number | null;
  /** Dates (yyyy-mm-dd) with no session — a public holiday, a school break. */
  skip: string[];
  /** This slot's own full-term price; null = the term's price. */
  price: number | null;
  /** Most seats single-session bookings may take on one session; null = no limit. */
  singleCap: number | null;
  /** When true each weekday can have its own start time and length
   *  (`dayTimes`, keyed by weekday 0-6); otherwise `time`/`duration` apply to all. */
  perDay: boolean;
  dayTimes: Record<string, { time: string; duration: number }>;
  /* What this group offers, its prices and its booking policy (00275). Each group is set on its own;
     the term-level flags and prices are derived from the groups when a term is saved. */
  offerTerm: boolean;
  offerSingle: boolean;
  offerTrial: boolean;
  offerPackage: boolean;
  /** What one single / trial session of THIS group costs (dollars). Only used while that offer is on. */
  singlePrice: number;
  trialPrice: number;
  /** Booking policy for this group's sessions. `custom` false = the activity's own settings. */
  policy: SlotPolicy;
};

/** A group's booking policy (00275), stamped onto its sessions. */
export type SlotPolicy = {
  custom: boolean;
  allowCancellation: boolean;
  cancellationCutoffHours: number;
  refundMode: 'refund' | 'none';
  allowRescheduling: boolean;
  rescheduleCutoffHours: number;
  /** Minutes before a session starts that booking closes. */
  bookingCutoffMinutes: number;
};

export const DEFAULT_SLOT_POLICY: SlotPolicy = {
  custom: false,
  allowCancellation: true,
  cancellationCutoffHours: 24,
  refundMode: 'refund',
  allowRescheduling: true,
  rescheduleCutoffHours: 24,
  bookingCutoffMinutes: 15,
};

/**
 * The rules a group's offers must satisfy; the same ones the database enforces (00275). Returns what is
 * wrong, in plain words, or null.
 */
export function slotOffersProblem(s: Pick<TermSlot, 'offerTerm' | 'offerSingle' | 'offerTrial' | 'offerPackage'>): string | null {
  if (!(s.offerTerm || s.offerSingle || s.offerTrial || s.offerPackage)) {
    return 'A group has to offer at least one way in: the whole term, single sessions, a trial or package credits.';
  }
  if (s.offerTrial && !(s.offerTerm || s.offerSingle)) {
    return 'A trial needs the whole term or single sessions switched on too, so a child is not left with nowhere to go after it.';
  }
  return null;
}

export type Term = {
  id: string;
  activityId: string;
  name: string;
  price: number;
  allowMidTerm: boolean;
  /** Stop taking enrolments once this many sessions are left. */
  minLeft: number;
  reduce: boolean;
  /** Fixed SGD taken off for every session that has already run. */
  reduceBy: number;
  /** Early price (00278): what the term costs until `earlyUntil` (a Singapore date, YYYY-MM-DD, the whole day). Both or neither. */
  earlyPrice: number | null;
  earlyUntil: string | null;
  /** The database this term was read from has the early-price columns (00278), so they are saved with it. */
  earlyKnown: boolean;
  allowSingles: boolean;
  singlePrice: number;
  /** Trial session: one session at an intro price, limited per child. Can be on
   *  together with `allowSingles`; once a child has used their trials, only
   *  single sessions are offered to them. */
  allowTrial: boolean;
  trialPrice: number;
  /** Most trial sessions one child may take with this vendor. */
  trialLimit: number;
  /** How the limit counts (00295, sheet 11 Dec row 115): 'ever' = once per child with this vendor, shared
   *  with every term and trial session; 'term' = afresh in this term. */
  trialScope: 'ever' | 'term';
  /** The database has trial_scope (00295), so it is saved. */
  trialScopeKnown: boolean;
  /** Parents with a package can book individual sessions of this term with credits. */
  allowPackages: boolean;
  /** Taken off the 2nd and later child a parent enrols in this term (00244). */
  siblingDiscountPct: number;
  /** The term this one was copied from, for re-enrolment priority (00244). */
  previousTermId: string | null;
  /** While in the future, only families from the previous term can enrol. */
  priorityUntil: string | null;
  /**
   * What happens when a parent withdraws BEFORE the term starts (00274). `withdrawSet` false = an older
   * term with no policy: the activity's own cancellation settings still apply. After the term starts a
   * parent can't withdraw online whatever this says.
   */
  withdrawSet: boolean;
  withdrawAllowed: boolean;
  /** money = what they paid less Stripe's fee (processed by hand; no longer offered for new terms); credit = make-up credit for any of the vendor's activities (00286); none = no refund. */
  withdrawMode: WithdrawMode;
  /** How long a credit lasts. */
  creditDays: number;
  slotMode: SlotMode;
  groups: TermGroup[];
  slots: TermSlot[];
  status: 'draft' | 'published';
};

/** Fill fields that terms saved by earlier versions of the preview lack. */
export function normalizeTerm(t: Term): Term {
  const groups = t.groups?.length ? t.groups : [{ id: t.slots[0]?.groupId || newId(), name: DEFAULT_GROUP_NAME }];
  const slots = t.slots.map((s) => ({
    ...s,
    groupId: s.groupId && groups.some((g) => g.id === s.groupId) ? s.groupId : groups[0].id,
    count: s.count ?? null,
    skip: s.skip ?? [],
    price: s.price ?? null,
    singleCap: s.singleCap ?? null,
    perDay: s.perDay ?? false,
    dayTimes: s.dayTimes ?? {},
    // A group saved before 00275 follows its term's old term-wide settings.
    offerTerm: s.offerTerm ?? true,
    offerSingle: s.offerSingle ?? t.allowSingles ?? false,
    offerTrial: s.offerTrial ?? t.allowTrial ?? false,
    offerPackage: s.offerPackage ?? t.allowPackages ?? true,
    singlePrice: s.singlePrice ?? t.singlePrice ?? 0,
    trialPrice: s.trialPrice ?? t.trialPrice ?? 0,
    policy: { ...DEFAULT_SLOT_POLICY, ...(s.policy ?? {}) },
  }));
  // The term-level flags and prices are what the groups add up to (the database keeps them as the outer
  // bound and the default a group inherits).
  const priceOf = (list: number[], fallback: number) => (list.length ? Math.min(...list) : fallback);
  return {
    ...t,
    allowSingles: slots.some((s) => s.offerSingle),
    singlePrice: priceOf(slots.filter((s) => s.offerSingle).map((s) => s.singlePrice), t.singlePrice ?? 0),
    allowTrial: slots.some((s) => s.offerTrial),
    trialPrice: priceOf(slots.filter((s) => s.offerTrial).map((s) => s.trialPrice), t.trialPrice ?? 0),
    allowPackages: slots.some((s) => s.offerPackage),
    slotMode: t.slotMode ?? 'simple',
    groups,
    trialLimit: t.trialLimit ?? 1,
    trialScope: t.trialScope ?? 'ever',
    trialScopeKnown: t.trialScopeKnown ?? false,
    siblingDiscountPct: t.siblingDiscountPct ?? 0,
    previousTermId: t.previousTermId ?? null,
    priorityUntil: t.priorityUntil ?? null,
    withdrawSet: t.withdrawSet ?? false,
    withdrawAllowed: t.withdrawAllowed ?? false,
    withdrawMode: t.withdrawMode ?? 'none',
    creditDays: t.creditDays ?? 365,
    slots,
  };
}

/** Start time and length for the slot's session on a given weekday (0 = Sunday). */
export function dayTimeFor(
  slot: Pick<TermSlot, 'time' | 'duration' | 'perDay' | 'dayTimes'>,
  dow: number,
): { time: string; duration: number } {
  const own = slot.perDay ? slot.dayTimes?.[String(dow)] : undefined;
  return own ?? { time: slot.time, duration: slot.duration };
}

/* ── the provider's terms, loaded from Supabase and shared by every screen ── */

type SlotRow = {
  id: string;
  group_id: string | null;
  position: number;
  location_id: string | null;
  capacity: number;
  single_cap: number | null;
  price_cents: number | null;
  pattern: Partial<Pick<TermSlot, 'days' | 'time' | 'duration' | 'start' | 'weeks' | 'count' | 'skip' | 'perDay' | 'dayTimes'>>;
  /* 00275: what the group offers and its own policy; null = follow the term, then the activity. */
  offer_term?: boolean | null;
  offer_single?: boolean | null;
  offer_trial?: boolean | null;
  offer_package?: boolean | null;
  single_price_cents?: number | null;
  trial_price_cents?: number | null;
  allow_cancellation?: boolean | null;
  cancellation_cutoff_hours?: number | null;
  cancellation_refund_mode?: 'refund' | 'none' | null;
  allow_rescheduling?: boolean | null;
  reschedule_cutoff_hours?: number | null;
  booking_cutoff_minutes?: number | null;
};

type TermRow = {
  id: string;
  activity_id: string;
  name: string;
  price_cents: number;
  allow_mid_term: boolean;
  min_left: number;
  reduce_enabled: boolean;
  reduce_by_cents: number;
  early_price_cents?: number | null;
  early_price_until?: string | null;
  allow_singles: boolean;
  single_price_cents: number;
  allow_trial: boolean;
  trial_price_cents: number;
  trial_limit: number;
  trial_scope?: 'ever' | 'term';
  allow_packages: boolean;
  sibling_discount_pct: number | null;
  previous_term_id: string | null;
  priority_until: string | null;
  withdraw_allowed?: boolean | null;
  withdraw_refund_mode?: WithdrawMode | null;
  credit_valid_days?: number | null;
  status: 'draft' | 'published' | 'archived';
  slot_mode: SlotMode | null;
  term_slot_groups: { id: string; name: string; position: number }[] | null;
  term_slots: SlotRow[];
};

const toDollars = (cents: number) => cents / 100;
const toCents = (dollars: number) => Math.round(dollars * 100);

function fromRow(r: TermRow): Term {
  return normalizeTerm({
    id: r.id,
    activityId: r.activity_id,
    name: r.name,
    price: toDollars(r.price_cents),
    allowMidTerm: r.allow_mid_term,
    minLeft: r.min_left,
    reduce: r.reduce_enabled,
    reduceBy: toDollars(r.reduce_by_cents),
    earlyPrice: r.early_price_cents != null ? toDollars(r.early_price_cents) : null,
    earlyUntil: r.early_price_until ?? null,
    earlyKnown: 'early_price_cents' in r,
    allowSingles: r.allow_singles,
    singlePrice: toDollars(r.single_price_cents),
    allowTrial: r.allow_trial,
    trialPrice: toDollars(r.trial_price_cents),
    trialLimit: r.trial_limit,
    trialScope: r.trial_scope ?? 'ever',
    trialScopeKnown: 'trial_scope' in r,
    allowPackages: r.allow_packages,
    siblingDiscountPct: r.sibling_discount_pct ?? 0,
    previousTermId: r.previous_term_id,
    priorityUntil: r.priority_until,
    withdrawSet: r.withdraw_allowed != null,
    withdrawAllowed: r.withdraw_allowed === true,
    withdrawMode: r.withdraw_refund_mode ?? 'none',
    creditDays: r.credit_valid_days ?? 365,
    status: r.status === 'published' ? 'published' : 'draft',
    slotMode: r.slot_mode ?? 'simple',
    groups: [...(r.term_slot_groups ?? [])].sort((a, b) => a.position - b.position).map((g) => ({ id: g.id, name: g.name })),
    slots: [...(r.term_slots ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((s) => ({
        id: s.id,
        groupId: s.group_id ?? '',
        days: s.pattern.days ?? [],
        time: s.pattern.time ?? '09:00',
        duration: s.pattern.duration ?? 45,
        locationId: s.location_id ?? '',
        capacity: s.capacity,
        start: s.pattern.start ?? '',
        weeks: s.pattern.weeks ?? 1,
        count: s.pattern.count ?? null,
        skip: s.pattern.skip ?? [],
        price: s.price_cents != null ? toDollars(s.price_cents) : null,
        singleCap: s.single_cap,
        perDay: s.pattern.perDay ?? false,
        dayTimes: s.pattern.dayTimes ?? {},
        // A group with no setting of its own follows its term (normalizeTerm fills these in).
        offerTerm: s.offer_term ?? true,
        offerSingle: s.offer_single ?? r.allow_singles,
        offerTrial: s.offer_trial ?? r.allow_trial,
        offerPackage: s.offer_package ?? r.allow_packages,
        singlePrice: toDollars(s.single_price_cents ?? r.single_price_cents),
        trialPrice: toDollars(s.trial_price_cents ?? r.trial_price_cents),
        policy: {
          ...DEFAULT_SLOT_POLICY,
          custom: [s.allow_cancellation, s.cancellation_cutoff_hours, s.cancellation_refund_mode, s.allow_rescheduling, s.reschedule_cutoff_hours, s.booking_cutoff_minutes].some((v) => v != null),
          allowCancellation: s.allow_cancellation ?? DEFAULT_SLOT_POLICY.allowCancellation,
          cancellationCutoffHours: s.cancellation_cutoff_hours ?? DEFAULT_SLOT_POLICY.cancellationCutoffHours,
          refundMode: s.cancellation_refund_mode ?? DEFAULT_SLOT_POLICY.refundMode,
          allowRescheduling: s.allow_rescheduling ?? DEFAULT_SLOT_POLICY.allowRescheduling,
          rescheduleCutoffHours: s.reschedule_cutoff_hours ?? DEFAULT_SLOT_POLICY.rescheduleCutoffHours,
          bookingCutoffMinutes: s.booking_cutoff_minutes ?? DEFAULT_SLOT_POLICY.bookingCutoffMinutes,
        },
      })),
  });
}

const termFields = (t: Term) => ({
  activity_id: t.activityId,
  name: t.name.trim() || 'Untitled term',
  price_cents: toCents(t.price),
  allow_mid_term: t.allowMidTerm,
  min_left: Math.max(1, t.minLeft),
  reduce_enabled: t.reduce,
  reduce_by_cents: toCents(t.reduceBy),
  // Only sent once there is something to say, or the database is known to have the columns (00278), so a term
  // saved without an early price still works against a database that has not had that migration yet.
  ...(t.earlyKnown || t.earlyPrice != null
    ? {
        early_price_cents: t.earlyPrice != null && t.earlyUntil ? toCents(t.earlyPrice) : null,
        early_price_until: t.earlyPrice != null && t.earlyUntil ? t.earlyUntil : null,
      }
    : {}),
  // What the term allows is what its groups add up to (00275): the database keeps these as the outer bound.
  allow_singles: t.slots.some((s) => s.offerSingle),
  single_price_cents: toCents(Math.min(...t.slots.filter((s) => s.offerSingle).map((s) => s.singlePrice), t.slots.some((s) => s.offerSingle) ? Infinity : t.singlePrice)),
  allow_trial: t.slots.some((s) => s.offerTrial),
  trial_price_cents: toCents(Math.min(...t.slots.filter((s) => s.offerTrial).map((s) => s.trialPrice), t.slots.some((s) => s.offerTrial) ? Infinity : t.trialPrice)),
  trial_limit: Math.min(10, Math.max(1, t.trialLimit)),
  // 00295: only sent once the database has the column, or when the vendor chose "each term".
  ...(t.trialScopeKnown || t.trialScope === 'term' ? { trial_scope: t.trialScope } : {}),
  allow_packages: t.slots.some((s) => s.offerPackage),
  sibling_discount_pct: Math.min(100, Math.max(0, Math.round(t.siblingDiscountPct || 0))),
  previous_term_id: t.previousTermId,
  // The withdrawal policy (00274) is only sent once the vendor has chosen one, so a term saved
  // without it works against a database that has not had that migration yet.
  ...(t.withdrawSet
    ? {
        withdraw_allowed: t.withdrawAllowed,
        withdraw_refund_mode: t.withdrawAllowed ? t.withdrawMode : null,
        credit_valid_days: Math.min(1825, Math.max(1, Math.round(t.creditDays || 365))),
      }
    : {}),
});

const groupRow = (termId: string, g: TermGroup, position: number) => ({ id: g.id, term_id: termId, name: g.name.trim() || 'Group', position });

const slotRow = (termId: string, s: TermSlot, position: number) => ({
  id: s.id,
  term_id: termId,
  group_id: s.groupId,
  position,
  location_id: s.locationId || null,
  capacity: Math.max(1, s.capacity),
  single_cap: s.singleCap,
  price_cents: s.price != null ? toCents(s.price) : null,
  pattern: {
    days: s.days, time: s.time, duration: s.duration, start: s.start, weeks: s.weeks,
    count: s.count, skip: s.skip ?? [], perDay: s.perDay, dayTimes: s.dayTimes ?? {},
  },
  // 00275: what this group offers and what it costs, always written out in full.
  offer_term: s.offerTerm,
  offer_single: s.offerSingle,
  offer_trial: s.offerTrial,
  offer_package: s.offerPackage,
  single_price_cents: toCents(s.singlePrice),
  trial_price_cents: toCents(s.trialPrice),
  // ...and its booking policy: all null = the activity's own settings.
  allow_cancellation: s.policy.custom ? s.policy.allowCancellation : null,
  cancellation_cutoff_hours: s.policy.custom && s.policy.allowCancellation ? Math.max(0, Math.round(s.policy.cancellationCutoffHours)) : null,
  cancellation_refund_mode: s.policy.custom && s.policy.allowCancellation ? s.policy.refundMode : null,
  allow_rescheduling: s.policy.custom ? s.policy.allowRescheduling : null,
  reschedule_cutoff_hours: s.policy.custom && s.policy.allowRescheduling ? Math.max(0, Math.round(s.policy.rescheduleCutoffHours)) : null,
  booking_cutoff_minutes: s.policy.custom ? Math.max(0, Math.min(20160, Math.round(s.policy.bookingCutoffMinutes))) : null,
});

const NO_TERMS: Term[] = [];
let cache: Term[] = NO_TERMS;
let loadedFor: string | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Reload this provider's terms (drafts and published; archived ones are gone). */
export async function refreshTerms(providerId: string = loadedFor ?? ''): Promise<void> {
  if (!providerId) return;
  const { data, error } = await db
    .from('terms')
    .select('*, term_slots(*), term_slot_groups(*)')
    .eq('provider_id', providerId)
    .neq('status', 'archived')
    .order('created_at');
  if (error) throw error;
  if (loadedFor !== providerId) loadedFor = providerId;
  cache = ((data ?? []) as TermRow[]).map(fromRow);
  notify();
}

export function useTerms(): Term[] {
  const { provider } = useAuth();
  const providerId = provider?.id ?? null;
  useEffect(() => {
    if (!providerId || loadedFor === providerId || loading) return;
    loadedFor = providerId;
    cache = NO_TERMS;
    loading = refreshTerms(providerId)
      .catch((e) => { console.error('Could not load terms', e); loadedFor = null; })
      .finally(() => { loading = null; });
  }, [providerId]);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => cache,
    () => cache,
  );
}

/** Save a term and its slots. A draft's slots are replaced wholesale; a
 *  published term's days, times and venues are fixed (the database refuses
 *  changes), so seats, prices, offers and booking policy are updated
 *  (publishedSlotUpdate).
 *  Saving with status 'published' over a draft publishes it, which writes its
 *  sessions. Throws with the database's message on failure. */
export async function saveTerm(t: Term): Promise<void> {
  if (!loadedFor) throw new Error('Your business is still loading. Try again in a moment.');
  const before = cache.find((x) => x.id === t.id);
  const published = before?.status === 'published';
  // The mode is chosen on a draft. Going to Flexible has to come first (a
  // second group is refused on a Simple term); going back to Simple has to come
  // last (it is refused while there are still two groups).
  const toFlexible = !published && t.slotMode === 'flexible';
  const modeNow = toFlexible ? { slot_mode: 'flexible' } : {};
  if (!before) {
    const { error } = await db.from('terms').insert({ id: t.id, provider_id: loadedFor, status: 'draft', ...termFields(t), ...modeNow });
    if (error) throw error;
  } else {
    const { error } = await db.from('terms').update({ ...termFields(t), ...modeNow }).eq('id', t.id);
    if (error) throw error;
  }

  if (published) {
    const known = new Set(before.slots.map((s) => s.id));
    if (t.slots.some((s) => !known.has(s.id))) {
      throw new Error('Slots can\u2019t be added to a published term. Start a new term for a new slot.');
    }
    // Days, times and venue (00283): moved on the upcoming sessions in one go, so each family gets
    // one email for the whole term. First, so a refused change saves nothing else.
    const where = (s: TermSlot) => JSON.stringify([slotRow(t.id, s, 0).pattern, s.locationId || null]);
    const was = new Map(before.slots.map((s) => [s.id, where(s)]));
    const moved = t.slots.filter((s) => was.get(s.id) !== where(s));
    if (moved.length) {
      const { error } = await db.rpc('edit_published_term', {
        p_term_id: t.id,
        p_slots: moved.map((s) => ({ id: s.id, pattern: slotRow(t.id, s, 0).pattern, location_id: s.locationId || null })),
      });
      if (error) throw error;
    }
    for (const g of t.groups) {
      const { error } = await db.from('term_slot_groups').update({ name: g.name.trim() || 'Group' }).eq('id', g.id);
      if (error) throw error;
    }
    const wasSlot = new Map(before.slots.map((s) => [s.id, slotRow(t.id, s, 0)]));
    for (const s of t.slots) {
      const { error } = await db
        .from('term_slots')
        .update(publishedSlotUpdate(wasSlot.get(s.id)!, slotRow(t.id, s, 0)))
        .eq('id', s.id);
      if (error) {
        // The database can refuse one group (e.g. turning enrolment off with families in it) after
        // the rest was saved, so show what is really stored.
        await refreshTerms().catch(() => {});
        throw error;
      }
    }
  } else {
    const groups = t.slotMode === 'simple' ? t.groups.slice(0, 1) : t.groups;
    const slots = t.slots.map((s) => (groups.some((g) => g.id === s.groupId) ? s : { ...s, groupId: groups[0].id }));
    // Groups first (slots point at them), then slots, then drop the groups that went.
    const { error: gErr } = await db.from('term_slot_groups').upsert(groups.map((g, i) => groupRow(t.id, g, i)));
    if (gErr) throw gErr;
    const keep = slots.map((s) => s.id);
    let del = db.from('term_slots').delete().eq('term_id', t.id);
    if (keep.length) del = del.not('id', 'in', `(${keep.join(',')})`);
    const { error: delErr } = await del;
    if (delErr) throw delErr;
    if (slots.length) {
      const { error } = await db.from('term_slots').upsert(slots.map((s, i) => slotRow(t.id, s, i)));
      if (error) throw error;
    }
    const keepG = groups.map((g) => g.id);
    const { error: delG } = await db.from('term_slot_groups').delete().eq('term_id', t.id).not('id', 'in', `(${keepG.join(',')})`);
    if (delG) throw delG;
    if (t.slotMode === 'simple') {
      const { error } = await db.from('terms').update({ slot_mode: 'simple' }).eq('id', t.id);
      if (error) throw error;
    }
    if (t.status === 'published') {
      const { error } = await db.rpc('publish_term', { p_term_id: t.id });
      if (error) {
        await refreshTerms();
        throw error;
      }
    }
  }
  await refreshTerms();
}

/** A draft is deleted. A published term (00295, sheet 15 Dec row 117) has every session still to come
 *  cancelled, as cancelling each class would (families are told and get make-up credit, one token for a
 *  whole-term place), and is then archived. */
export async function deleteTerm(id: string): Promise<{ how: 'deleted' } | { how: 'cancelled'; sessions: number; bookings: number }> {
  const t = cache.find((x) => x.id === id);
  if (t?.status === 'published') {
    const { data, error } = await db.rpc('vendor_delete_term', { p_term_id: id });
    if (error) throw error;
    await refreshTerms();
    const r = (data ?? {}) as { sessions?: number; bookings?: number };
    return { how: 'cancelled', sessions: Number(r.sessions ?? 0), bookings: Number(r.bookings ?? 0) };
  }
  const { error } = await db.from('terms').delete().eq('id', id);
  if (error) throw error;
  await refreshTerms();
  return { how: 'deleted' };
}

/** What deleting a published term would cancel: its sessions still to come, and the families booked on them. */
export async function termDeleteImpact(term: Pick<Term, 'slots'>): Promise<{ sessions: number; families: number }> {
  const slotIds = term.slots.map((s) => s.id);
  if (slotIds.length === 0) return { sessions: 0, families: 0 };
  const { data: sessions, error } = await db
    .from('activity_sessions')
    .select('id')
    .in('term_slot_id', slotIds)
    .gt('starts_at', new Date().toISOString())
    .neq('status', 'cancelled');
  if (error) throw error;
  const ids = ((sessions ?? []) as { id: string }[]).map((x) => x.id);
  if (ids.length === 0) return { sessions: 0, families: 0 };
  const { data: seats, error: e2 } = await db
    .from('bookings')
    .select('user_id, guest_name')
    .in('session_id', ids)
    .in('status', ['pending', 'confirmed', 'waitlisted']);
  if (e2) throw e2;
  const families = new Set(((seats ?? []) as { user_id: string | null; guest_name: string | null }[]).map((b) => b.user_id ?? `guest:${b.guest_name}`));
  return { sessions: ids.length, families: families.size };
}

/* ── a published term's sessions, as the schedule screens see them ── */

/** Which of an activity's upcoming sessions belong to a term: session id -> term slot id. Archived
 *  terms' sessions are included. Throws on a failed read, so a caller never treats a term's session
 *  as an ordinary one by mistake. */
export async function termSessionSlots(activityId: string): Promise<Map<string, string>> {
  const { data, error } = await db
    .from('activity_sessions')
    .select('id, term_slot_id')
    .eq('activity_id', activityId)
    .not('term_slot_id', 'is', null)
    .gte('starts_at', new Date().toISOString());
  if (error) throw error;
  return new Map(((data ?? []) as { id: string; term_slot_id: string }[]).map((r) => [r.id, r.term_slot_id]));
}

/** Cancel one session of a published term (skip_term_class, 00256): families booked on it are told
 *  and compensated, and the date comes out of the term. */
export async function skipTermSession(sessionId: string): Promise<void> {
  const { error } = await db.rpc('skip_term_class', { p_session_id: sessionId });
  if (error) throw error;
  await refreshTerms();
}

/* ── pure helpers ── */

export const newId = () => crypto.randomUUID();

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n: number) => String(n).padStart(2, '0');
const toYmd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};

type DateRule = Pick<TermSlot, 'days' | 'start' | 'weeks'> & { skip?: string[]; count?: number | null };

/** Sanity ceilings only — a term is as long as the vendor says. */
export const MAX_TERM_SESSIONS = 200;
export const MAX_TERM_WEEKS = 104;

/** Every date the slot's pattern falls on, skipped or not, in order. By weeks,
 *  it runs for that many weeks. By sessions, it runs until that many
 *  non-skipped sessions have been placed (skipped dates are still listed so they
 *  can be switched back on). */
export function slotPatternDates(slot: DateRule): string[] {
  if (!slot.start || slot.days.length === 0) return [];
  const skip = slot.skip ?? [];
  const count = slot.count != null && slot.count > 0 ? Math.min(slot.count, MAX_TERM_SESSIONS) : null;
  const span = count != null ? 7 * (MAX_TERM_SESSIONS + 10) : Math.max(1, Math.min(slot.weeks, MAX_TERM_WEEKS)) * 7;
  const out: string[] = [];
  const first = parseYmd(slot.start);
  let live = 0;
  for (let i = 0; i < span; i++) {
    const d = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
    if (!slot.days.includes(d.getDay())) continue;
    const ymd = toYmd(d);
    out.push(ymd);
    if (!skip.includes(ymd)) {
      live++;
      if (count != null && live >= count) break;
    }
  }
  return out;
}

/** Every session date (yyyy-mm-dd) of a slot, in order, minus the skipped ones. */
export function slotDates(slot: DateRule): string[] {
  const skip = slot.skip ?? [];
  return slotPatternDates(slot).filter((d) => !skip.includes(d));
}

export const DEFAULT_GROUP_NAME = 'Choose your slot';

/** True when parents pick one slot from each of several groups. */
export const isFlexible = (term: Pick<Term, 'slotMode' | 'groups'>) => term.slotMode === 'flexible' && term.groups.length > 1;

/** The price a parent pays before any mid-term reduction. In a Flexible term it
 *  is the term's one price for the whole combination (a slot's own price is
 *  ignored); otherwise a slot may carry its own. */
export const slotPrice = (term: Pick<Term, 'price' | 'slotMode' | 'groups'>, slot: Pick<TermSlot, 'price'>) =>
  isFlexible(term) ? term.price : slot.price ?? term.price;

const clock12 = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`;
};

/** "Tue 1:30 pm", or "Mon 4:00 pm + Wed 5:30 pm" when one slot repeats on several days. */
export function slotLabel(s: Pick<TermSlot, 'days' | 'time' | 'duration' | 'perDay' | 'dayTimes'>): string {
  const days = [...s.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (days.length === 0) return 'No day yet';
  if (s.perDay || days.length === 1) return days.map((d) => `${DAY_NAMES[d]} ${clock12(dayTimeFor(s, d).time)}`).join(' + ');
  return `${days.map((d) => DAY_NAMES[d]).join(' + ')} ${clock12(s.time)}`;
}

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Do two slots ever run at the same time? */
export function slotsClash(a: TermSlot, b: TermSlot): boolean {
  return a.days.some((d) => {
    if (!b.days.includes(d)) return false;
    const x = dayTimeFor(a, d);
    const y = dayTimeFor(b, d);
    return minutesOf(x.time) < minutesOf(y.time) + y.duration && minutesOf(y.time) < minutesOf(x.time) + x.duration;
  });
}

/** Sessions one family gets in a Flexible term: one slot from each group. */
export function comboSessions(term: Term): number {
  return term.groups.reduce((n, g) => {
    const first = term.slots.find((sl) => sl.groupId === g.id);
    return n + (first ? slotDates(first).length : 0);
  }, 0);
}

export type TermStatusKey = 'draft' | 'upcoming' | 'running' | 'closed' | 'ended';

/** Where a term is in its life: not yet published, not started, taking
 *  joiners, running but closed to joiners, or over. */
export function termStatus(term: Term, now: Date = new Date()): { key: TermStatusKey; label: string } {
  if (term.status === 'draft') return { key: 'draft', label: 'Draft' };
  const all = term.slots.flatMap((s) => slotDates(s));
  if (all.length === 0) return { key: 'draft', label: 'Draft' };
  all.sort();
  const today = toYmd(now);
  if (today < all[0]) return { key: 'upcoming', label: 'Upcoming' };
  if (today > all[all.length - 1]) return { key: 'ended', label: 'Ended' };
  const first = term.slots[0] ? slotDates(term.slots[0]) : [];
  const passed = first.filter((d) => d < today).length;
  const open = term.allowMidTerm && passed <= lastJoinableAfter(term, first.length);
  return open ? { key: 'running', label: 'Running' } : { key: 'closed', label: 'Closed to joiners' };
}

/** Placeholder enrolment numbers for the list (no real data yet). */
export function termStats(term: Term) {
  let enrolled = 0;
  let seatsLeft = 0;
  let revenue = 0;
  for (const s of term.slots) {
    const { termSeats } = mockSeats(s.id, 1, s.capacity, s.singleCap);
    enrolled += termSeats;
    seatsLeft += Math.max(0, s.capacity - termSeats);
    revenue += termSeats * slotPrice(term, s);
  }
  return { enrolled, seatsLeft, revenue };
}

/** What a parent pays if they join after `passed` sessions have run. `off` is the early price's discount, if one
 *  is running (earlyOffNow). */
export function priceAfter(term: Pick<Term, 'price' | 'reduce' | 'reduceBy'>, passed: number, off = 0): number {
  const base = Math.max(0, term.price - off);
  return term.reduce ? Math.max(0, base - term.reduceBy * passed) : base;
}

/** What the term's early price takes off right now, in dollars, and its last day; null when there is none or its
 *  last day (the whole of it, Singapore time) has passed. Mirrors term_early_discount() in 00278. */
export function earlyOffNow(term: Pick<Term, 'price' | 'earlyPrice' | 'earlyUntil'>, now = Date.now()): { off: number; until: string } | null {
  if (term.earlyPrice == null || !term.earlyUntil) return null;
  const endsAt = Date.parse(`${term.earlyUntil}T00:00:00+08:00`) + 86_400_000;
  const off = Math.max(0, term.price - term.earlyPrice);
  return now < endsAt && off > 0 ? { off, until: term.earlyUntil } : null;
}

/** How many sessions can have run while the term still takes new joiners. */
export function lastJoinableAfter(term: Pick<Term, 'allowMidTerm' | 'minLeft'>, total: number): number {
  return term.allowMidTerm ? Math.max(0, total - Math.max(1, term.minLeft)) : 0;
}

export const fmtShort = (ymd: string) =>
  parseYmd(ymd).toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short' });

export const fmtRange = (dates: string[]) =>
  dates.length === 0
    ? ''
    : dates.length === 1
      ? fmtShort(dates[0])
      : `${fmtShort(dates[0])} to ${fmtShort(dates[dates.length - 1])}`;

export function blankTerm(activityId: string, defaults: { price?: number | null; capacity?: number | null; locationId?: string | null }): Term {
  const next = new Date();
  next.setDate(next.getDate() + ((6 - next.getDay() + 7) % 7 || 7)); // coming Saturday
  const groupId = newId();
  return {
    id: newId(),
    activityId,
    name: '',
    slotMode: 'simple',
    groups: [{ id: groupId, name: DEFAULT_GROUP_NAME }],
    price: defaults.price != null ? Math.round(defaults.price * 10) : 0,
    allowMidTerm: true,
    minLeft: 3,
    reduce: true,
    reduceBy: defaults.price != null ? Math.round(defaults.price) : 0,
    earlyPrice: null,
    earlyUntil: null,
    earlyKnown: false,
    allowSingles: false,
    singlePrice: defaults.price != null ? Math.round(defaults.price) : 0,
    allowTrial: false,
    trialPrice: defaults.price != null ? Math.round(defaults.price / 2) : 0,
    trialLimit: 1,
    trialScope: 'ever',
    trialScopeKnown: false,
    allowPackages: true,
    siblingDiscountPct: 0,
    previousTermId: null,
    priorityUntil: null,
    // A new term starts with the strictest choice: no withdrawals. The vendor decides in "Withdrawing".
    withdrawSet: true,
    withdrawAllowed: false,
    withdrawMode: 'none',
    creditDays: 365,
    slots: [
      {
        id: newId(),
        groupId,
        days: [next.getDay()],
        time: '09:00',
        duration: 45,
        locationId: defaults.locationId ?? '',
        capacity: defaults.capacity ?? 10,
        start: toYmd(next),
        weeks: 10,
        count: null,
        skip: [],
        price: null,
        singleCap: null,
        perDay: false,
        dayTimes: {},
        // A new group offers the whole term and package credits; the vendor switches on the rest.
        offerTerm: true,
        offerSingle: false,
        offerTrial: false,
        offerPackage: true,
        singlePrice: defaults.price != null ? Math.round(defaults.price) : 0,
        trialPrice: defaults.price != null ? Math.round(defaults.price / 2) : 0,
        policy: { ...DEFAULT_SLOT_POLICY },
      },
    ],
    status: 'draft',
  };
}

/* ── calendar overlay ── */

export type TermSession = {
  id: string;
  activity_id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  capacity: number;
  /** Seats held by children enrolled for the whole term / the rest of it. */
  termSeats: number;
  /** Seats taken by single-session bookings on this one session. */
  singleSeats: number;
  locationId: string | null;
  termName: string;
  sessionNo: number;
  sessionOf: number;
  termId: string;
  slotId: string;
  /** yyyy-mm-dd of this session. */
  ymd: string;
  published: boolean;
};

const hash = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
};

/** Placeholder seat numbers — deterministic so the demo doesn't flicker.
 *  `singleCap` is the vendor's limit on seats singles may take. */
export function mockSeats(slotId: string, sessionNo: number, capacity: number, singleCap: number | null = null) {
  const termSeats = Math.min(capacity, Math.max(1, Math.round(capacity * (0.55 + (hash(slotId) % 25) / 100))));
  const room = capacity - termSeats;
  let singleSeats = room > 0 ? hash(slotId + sessionNo) % (Math.min(room, 3) + 1) : 0;
  if (singleCap != null) singleSeats = Math.min(singleSeats, Math.max(0, singleCap));
  return { termSeats, singleSeats };
}

export function termSessionsBetween(
  terms: Term[],
  activityTitles: Map<string, string>,
  from: Date,
  to: Date,
): TermSession[] {
  const out: TermSession[] = [];
  for (const t of terms) {
    // A published term's classes are real activity_sessions rows (publish_term)
    // and show on the schedule with their real bookings; only drafts, which have
    // no sessions yet, are drawn from their pattern.
    if (t.status === 'published') continue;
    const title = activityTitles.get(t.activityId);
    if (title === undefined) continue;
    for (const s of t.slots) {
      const dates = slotDates(s);
      dates.forEach((ymd, i) => {
        const { time, duration } = dayTimeFor(s, parseYmd(ymd).getDay());
        const starts = new Date(`${ymd}T${time}:00+08:00`);
        if (starts < from || starts > to) return;
        const ends = new Date(starts.getTime() + duration * 60000);
        const seats = { termSeats: 0, singleSeats: 0 };
        out.push({
          id: `term:${t.id}:${s.id}:${ymd}`,
          activity_id: t.activityId,
          title,
          starts_at: starts.toISOString(),
          ends_at: ends.toISOString(),
          capacity: s.capacity,
          ...seats,
          locationId: s.locationId || null,
          termName: t.name || 'Untitled term',
          sessionNo: i + 1,
          sessionOf: dates.length,
          termId: t.id,
          slotId: s.id,
          ymd,
          published: t.status === 'published',
        });
      });
    }
  }
  return out;
}

/* ── per-activity switch: does this activity offer terms at all? ──
 *
 * Off by default. While it is off the activity's Terms tab is frozen; while it
 * is on, the activity's own price and capacity are frozen (a term carries its
 * own price and seats per slot). Stored as activities.terms_enabled (00243). */

const NO_ENABLED: Record<string, boolean> = {};
let enabledCache: Record<string, boolean> = NO_ENABLED;
let enabledFor: string | null = null;
const enabledListeners = new Set<() => void>();

async function loadEnabled(providerId: string) {
  const { data, error } = await db.from('activities').select('id, terms_enabled').eq('provider_id', providerId);
  if (error) throw error;
  enabledCache = Object.fromEntries(((data ?? []) as { id: string; terms_enabled: boolean }[]).map((a) => [a.id, !!a.terms_enabled]));
  enabledListeners.forEach((l) => l());
}

export function useTermsEnabledMap(): Record<string, boolean> {
  const { provider } = useAuth();
  const providerId = provider?.id ?? null;
  useEffect(() => {
    if (!providerId || enabledFor === providerId) return;
    enabledFor = providerId;
    enabledCache = NO_ENABLED;
    loadEnabled(providerId).catch((e) => { console.error('Could not load term switches', e); enabledFor = null; });
  }, [providerId]);
  return useSyncExternalStore(
    (cb) => {
      enabledListeners.add(cb);
      return () => enabledListeners.delete(cb);
    },
    () => enabledCache,
    () => enabledCache,
  );
}

/** Turn "Offer this activity as a term" on or off. The database refuses to
 *  turn it off under a published term that still has sessions to run. */
export async function setTermsEnabled(activityId: string, on: boolean): Promise<void> {
  if ((enabledCache[activityId] ?? false) === on) return;
  const { error } = await db.from('activities').update({ terms_enabled: on }).eq('id', activityId);
  if (error) throw error;
  enabledCache = { ...enabledCache, [activityId]: on };
  enabledListeners.forEach((l) => l());
}

/** True while the activity has a published term that has not ended — the
 *  switch can't be turned off under it. */
export function hasLiveTerm(terms: Term[], activityId: string): boolean {
  return terms.some((t) => t.activityId === activityId && t.status === 'published' && termStatus(t).key !== 'ended');
}

/* ── the price an activity leads with while it offers terms ──
 *
 * Mirrors term_headline_prices (migration 00243) and the parent app's
 * lib/termHeadlines.ts: the trial session price if a term has a trial session, else
 * the single-session price if a term sells single sessions, else the lowest term
 * price. Here every term that has not ended counts, drafts included, so a vendor
 * sees what parents will see once it is published. */

export type Headline = { kind: 'trial' | 'single' | 'term'; price: number };

export function termHeadline(terms: Term[], activityId: string): Headline | null {
  const live = terms.filter((t) => t.activityId === activityId && termStatus(t).key !== 'ended');
  if (live.length === 0) return null;
  const trial = live.filter((t) => t.allowTrial).map((t) => t.trialPrice);
  if (trial.length > 0) return { kind: 'trial', price: Math.min(...trial) };
  const single = live.filter((t) => t.allowSingles).map((t) => t.singlePrice);
  if (single.length > 0) return { kind: 'single', price: Math.min(...single) };
  // While an early price is running, the card leads with it (as term_headline_prices does, 00278).
  const prices = live.flatMap((t) => {
    const off = earlyOffNow(t)?.off ?? 0;
    return t.slots.map((s) => Math.max(0, slotPrice(t, s) - off));
  });
  return prices.length > 0 ? { kind: 'term', price: Math.min(...prices) } : null;
}

/** Cheapest and dearest full-term price across the activity's live terms. */
export function termPriceRange(terms: Term[], activityId: string): { min: number; max: number } | null {
  const prices = terms
    .filter((t) => t.activityId === activityId && termStatus(t).key !== 'ended')
    .flatMap((t) => t.slots.map((s) => slotPrice(t, s)));
  return prices.length > 0 ? { min: Math.min(...prices), max: Math.max(...prices) } : null;
}

const headlineMoney = (n: number) => `$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;

/** The card's price line. */
export function headlineLabel(h: Headline): string {
  return h.kind === 'trial'
    ? `Trial session ${headlineMoney(h.price)}`
    : h.kind === 'single'
      ? `Single session ${headlineMoney(h.price)}`
      : `Term from ${headlineMoney(h.price)}`;
}

/** The activity page's big price and the words after it. */
export function headlineParts(h: Headline): { prefix: string; amount: string; unit: string } {
  return {
    prefix: h.kind === 'term' ? 'From ' : '',
    amount: headlineMoney(h.price),
    unit: h.kind === 'trial' ? 'trial session' : h.kind === 'single' ? 'per session' : 'per term',
  };
}

/* ── packages and terms ──
 *
 * An activity is closed to packages when it has terms switched on and none of
 * its terms that are still running accept package credits: packs can't be spent on
 * its term sessions, only on its ordinary dates outside the term (sheet 11 Dec row
 * 103). Mirrors activity_packages_closed (00275). */
export function packagesClosedActivityIds(terms: Term[], enabled: Record<string, boolean>): Set<string> {
  const byActivity = new Map<string, Term[]>();
  for (const t of terms) {
    if (!enabled[t.activityId] || termStatus(t).key === 'ended') continue;
    byActivity.set(t.activityId, [...(byActivity.get(t.activityId) ?? []), t]);
  }
  const closed = new Set<string>();
  for (const [id, list] of byActivity) if (!list.some((t) => t.allowPackages)) closed.add(id);
  return closed;
}

/* ── running a published term (00244) ── */

export type RosterRow = {
  enrolment_id: string;
  /** Ties together the enrolments of one Flexible combination (00264). */
  combo_id: string | null;
  slot_id: string;
  child_name: string;
  child_dob: string | null;
  parent_name: string | null;
  parent_email: string | null;
  /** The parent's account, for "Message" on the roster (sheet 7 Dec, row 108). Read from term_enrolments. */
  user_id: string | null;
  price_cents: number;
  sessions: number;
  sessions_left: number;
  joined_session_no: number | null;
  paid: boolean;
  status: 'enrolled' | 'unpaid' | 'withdrawn';
  enrolled_at: string;
};

export type SlotStats = {
  slot_id: string;
  enrolled: number;
  unpaid: number;
  places_left: number | null;
  one_off_bookings: number;
  revenue_cents: number;
};

export async function fetchTermRoster(termId: string): Promise<RosterRow[]> {
  const { data, error } = await db.rpc('term_roster', { p_term_id: termId });
  if (error) throw error;
  const { data: links } = await db.from('term_enrolments').select('id, combo_id, user_id').eq('term_id', termId);
  const byId = new Map(((links ?? []) as { id: string; combo_id: string | null; user_id: string | null }[]).map((l) => [l.id, l]));
  return ((data ?? []) as RosterRow[]).map((r) => ({
    ...r,
    combo_id: byId.get(r.enrolment_id)?.combo_id ?? null,
    user_id: byId.get(r.enrolment_id)?.user_id ?? null,
  }));
}

/** Move a family to another slot of the same group; their remaining sessions
 *  move with them. Returns how many sessions moved. */
export async function swapTermSlot(enrolmentId: string, newSlotId: string): Promise<number> {
  const { data, error } = await db.rpc('vendor_swap_term_slot', { p_enrolment_id: enrolmentId, p_new_slot_id: newSlotId });
  if (error) throw error;
  return Number(data ?? 0);
}

export async function fetchTermSlotStats(termId: string): Promise<SlotStats[]> {
  const { data, error } = await db.rpc('term_slot_stats', { p_term_id: termId });
  if (error) throw error;
  return (data ?? []) as SlotStats[];
}

/** Take a child off a term: their sessions still to come are cancelled. */
export async function vendorWithdraw(enrolmentId: string, refund: 'refund' | 'none', reason: string): Promise<number> {
  const { data, error } = await db.rpc('vendor_withdraw_from_term', {
    p_enrolment_id: enrolmentId, p_refund_mode: refund, p_reason: reason.trim() || null,
  });
  if (error) throw error;
  return Number(data ?? 0);
}

/** Hold the new term for the previous term's families for `days`, and tell them. */
export async function openReenrolment(termId: string, days = 7): Promise<number> {
  const { data, error } = await db.rpc('open_reenrolment', { p_term_id: termId, p_days: days });
  if (error) throw error;
  await refreshTerms();
  return Number(data ?? 0);
}

/* ── the term waitlist (00259-00261) ── */

/** Someone waiting on a term: for a place in a group ('term'), or for one
 *  trial, single or pack session of it (`session_id` set). */
export type TermWaitRow = {
  kind: 'term' | 'single' | 'trial' | 'package' | 'makeup';
  id: string;
  slot_id: string;
  session_id: string | null;
  session_starts_at: string | null;
  child_name: string;
  child_dob: string | null;
  parent_name: string | null;
  parent_email: string | null;
  status: 'waiting' | 'holding' | 'offered';
  queue_position: number | null;
  joined_at: string;
  /** A family waiting for a whole Flexible combination: the slots in it (00264). */
  combo_id?: string | null;
  combo_slot_ids?: string[] | null;
};

export type TermWaitCount = { slot_id: string; waiting: number; session_waiting: number; free_places: number };

export async function fetchTermWaitlist(termId: string): Promise<TermWaitRow[]> {
  const { data, error } = await db.rpc('term_waitlist_roster', { p_term_id: termId });
  if (error) throw error;
  const { data: links } = await db.from('term_waitlist').select('id, combo_id, combo_slot_ids').eq('term_id', termId).not('combo_id', 'is', null);
  const combo = new Map(((links ?? []) as { id: string; combo_id: string; combo_slot_ids: string[] }[]).map((l) => [l.id, l]));
  return ((data ?? []) as TermWaitRow[]).map((r) => ({ ...r, combo_id: combo.get(r.id)?.combo_id ?? null, combo_slot_ids: combo.get(r.id)?.combo_slot_ids ?? null }));
}

export async function fetchTermWaitlistCounts(termId: string): Promise<TermWaitCount[]> {
  const { data, error } = await db.rpc('term_waitlist_counts', { p_term_id: termId });
  if (error) throw error;
  return (data ?? []) as TermWaitCount[];
}

/** A personal offer of a term place to one waiting family; it may go over capacity. */
export async function offerTermPlace(entryId: string): Promise<void> {
  const { error } = await db.rpc('vendor_offer_term_place', { p_entry_id: entryId });
  if (error) throw error;
}

/** Offer a freed trial or single session seat to one family, as "Promote" does. */
export async function offerSessionPlace(bookingId: string): Promise<void> {
  const { error } = await db.rpc('promote_waitlist_entry', { p_booking_id: bookingId });
  if (error) throw error;
}

/** Tell everyone waiting on a group about a free place nobody announced. */
export async function tellTermWaitlist(slotId: string): Promise<number> {
  const { data, error } = await db.rpc('vendor_tell_term_waitlist', { p_slot_id: slotId });
  if (error) throw error;
  return Number(data ?? 0);
}

export async function removeFromTermWaitlist(entryId: string, reason: string): Promise<void> {
  const { error } = await db.rpc('vendor_remove_from_term_waitlist', { p_entry_id: entryId, p_reason: reason.trim() || null });
  if (error) throw error;
}

/** A draft of the next term: same groups, prices and rules, each group starting
 *  on its first day after this term's last session. */
export function nextTermFrom(t: Term): Term {
  const last = t.slots.flatMap((s) => slotDates(s)).sort().pop();
  const after = last ? parseYmd(last) : new Date();
  const groupIds = new Map(t.groups.map((g) => [g.id, newId()]));
  return {
    ...structuredClone(t),
    id: newId(),
    name: `${t.name} (next)`,
    status: 'draft',
    previousTermId: t.id,
    priorityUntil: null,
    // An early price belongs to the term it was set on; its date would already be past.
    earlyPrice: null,
    earlyUntil: null,
    groups: t.groups.map((g) => ({ ...g, id: groupIds.get(g.id)! })),
    slots: t.slots.map((s) => {
      const d = new Date(after);
      for (let i = 1; i <= 7; i++) {
        d.setDate(after.getDate() + i);
        if (s.days.includes(d.getDay())) break;
      }
      return { ...structuredClone(s), id: newId(), groupId: groupIds.get(s.groupId) ?? s.groupId, start: toYmd(d), skip: [] };
    }),
  };
}

/* ── Singapore public holidays, for "Skip public holidays" ──
 * The observed day off (a Sunday holiday moves to Monday). Source: MOM's
 * published list; add the next year's dates when MOM announces them. */
export const SG_PUBLIC_HOLIDAYS: Record<string, string> = {
  '2026-01-01': "New Year's Day",
  '2026-02-17': 'Chinese New Year',
  '2026-02-18': 'Chinese New Year',
  '2026-03-21': 'Hari Raya Puasa',
  '2026-04-03': 'Good Friday',
  '2026-05-01': 'Labour Day',
  '2026-05-27': 'Hari Raya Haji',
  '2026-05-31': 'Vesak Day',
  '2026-06-01': 'Vesak Day (observed)',
  '2026-08-09': 'National Day',
  '2026-08-10': 'National Day (observed)',
  '2026-11-08': 'Deepavali',
  '2026-11-09': 'Deepavali (observed)',
  '2026-12-25': 'Christmas Day',
  '2027-01-01': "New Year's Day",
};

/** The slot's dates that fall on a public holiday. */
export function publicHolidaysIn(slot: DateRule): string[] {
  return slotPatternDates(slot).filter((d) => d in SG_PUBLIC_HOLIDAYS);
}

/**
 * What a parent reads beside the booking button about leaving a term (00274). A copy of
 * withdrawalNotice() in the parent app's lib/terms.ts: keep the two wordings in step.
 * `tone` 'none' is the no-refund disclaimer. Null when no policy is set.
 */
export function withdrawalNotice(
  p: { set: boolean; allowed: boolean; mode: WithdrawMode | null; creditDays: number },
  startLabel: string | null,
  providerName: string | null
): { tone: 'info' | 'none'; title: string; text: string } | null {
  if (!p.set) return null;
  const who = providerName || 'the provider';
  const until = startLabel ? ` until the term starts on ${startLabel}` : ' until the term starts';
  if (!p.allowed) {
    return {
      tone: 'none',
      title: 'No withdrawals, no refund',
      text: `You can't withdraw from this term once paid, it is non-refundable. If something changes, contact ${who}.`,
    };
  }
  if (p.mode === 'none') {
    return {
      tone: 'none',
      title: 'No refund',
      text: `You can withdraw${until}, but payment for this term is non-refundable: you won't get money or credit back.`,
    };
  }
  if (p.mode === 'credit') {
    return {
      tone: 'info',
      title: 'Withdrawing',
      // 00286: issued as make-up credit, spendable on any of the provider's activities.
      text: `You can withdraw${until}. You'll get a credit for what you paid, to spend on any activity with ${who}, valid for ${p.creditDays} days. It isn't refunded to your original payment method.`,
    };
  }
  return {
    tone: 'info',
    title: 'Withdrawing',
    text: `You can withdraw${until}. You'll get back what you paid less the payment-processing fee Stripe keeps. Refunds are processed by hand, so allow some time.`,
  };
}

/* ── Withdrawals under a term's policy (00274) ── */

export type TermWithdrawal = {
  id: string;
  enrolmentId: string;
  termId: string;
  termName: string;
  childName: string | null;
  outcome: WithdrawMode;
  status: 'refund_due' | 'refund_done' | 'credit_issued' | 'no_refund' | 'nothing_paid';
  /** Dollars paid in cash, and the credit handed back. */
  paid: number;
  credit: number;
  /** Credit withdrawals only: when the credit runs out. */
  creditExpiresAt: string | null;
  /** Make-up tokens the family had spent on the term, back in their balance with you (00285). */
  makeUp: number;
  /** Money refunds only, once processed: what the processor kept, and what went back. */
  fee: number | null;
  refund: number | null;
  createdAt: string;
  processedAt: string | null;
};

type WithdrawalDbRow = {
  id: string; enrolment_id: string; term_id: string; outcome: WithdrawMode; status: TermWithdrawal['status'];
  paid_cents: number; credit_cents: number; fee_cents: number | null; refund_cents: number | null;
  created_at: string; processed_at: string | null;
  terms: { name: string } | null; children: { name: string } | null;
  term_credits: { expires_at: string } | null;
  make_up_cents?: number;
  /** 00286: the make-up credit lot a 'credit' withdrawal issued. */
  make_up_tokens?: { expires_at: string | null } | null;
};

const WITHDRAWAL_COLS =
  'id, enrolment_id, term_id, outcome, status, paid_cents, credit_cents, fee_cents, refund_cents, created_at, processed_at, terms(name), children(name), term_credits(expires_at)';

/** Who has withdrawn from these terms, newest first. Reading is limited by the database to the vendor's own team. */
export async function fetchTermWithdrawals(termIds: string[]): Promise<TermWithdrawal[]> {
  if (termIds.length === 0) return [];
  const read = (cols: string) =>
    db.from('term_withdrawals').select(cols).in('term_id', termIds).order('created_at', { ascending: false });
  let { data, error } = await read(`${WITHDRAWAL_COLS}, make_up_cents, make_up_tokens(expires_at)`);
  // A database without 00286 has no make_up_token_id, and one without 00285 no make_up_cents: read the rest.
  if (error) ({ data, error } = await read(`${WITHDRAWAL_COLS}, make_up_cents`));
  if (error) ({ data, error } = await read(WITHDRAWAL_COLS));
  if (error) throw error;
  return ((data ?? []) as unknown as WithdrawalDbRow[]).map((r) => ({
    id: r.id,
    enrolmentId: r.enrolment_id,
    termId: r.term_id,
    termName: r.terms?.name ?? 'Term',
    childName: r.children?.name ?? null,
    outcome: r.outcome,
    status: r.status,
    paid: toDollars(r.paid_cents),
    credit: toDollars(r.credit_cents),
    creditExpiresAt: r.make_up_tokens?.expires_at ?? r.term_credits?.expires_at ?? null,
    makeUp: toDollars(r.make_up_cents ?? 0),
    fee: r.fee_cents != null ? toDollars(r.fee_cents) : null,
    refund: r.refund_cents != null ? toDollars(r.refund_cents) : null,
    createdAt: r.created_at,
    processedAt: r.processed_at,
  }));
}

/**
 * Record that a money refund has been processed by hand: `feeDollars` is what the payment processor
 * kept; the family is told they were refunded the rest. This does NOT move any money.
 */
export async function markTermRefund(withdrawalId: string, feeDollars: number, note?: string): Promise<void> {
  const { error } = await db.rpc('vendor_mark_term_refund', {
    p_withdrawal_id: withdrawalId,
    p_fee_cents: toCents(feeDollars),
    p_note: note?.trim() || null,
  });
  if (error) throw error;
}

// ---- Adding a family by hand (00288, sheet 4 Dec row 76) ----

export type FoundParent = { parentId: string; parentName: string | null; children: { id: string; name: string; dob: string | null }[] };

/** The parent whose account email is exactly `email` (any case), with their children, or null. */
export async function findParentByEmail(providerId: string, email: string): Promise<FoundParent | null> {
  const { data, error } = await db.rpc('vendor_find_parent', { p_provider: providerId, p_email: email.trim() });
  if (error) throw error;
  const r = ((data ?? []) as { parent_id: string; parent_name: string | null; children: FoundParent['children'] }[])[0];
  return r ? { parentId: r.parent_id, parentName: r.parent_name, children: r.children ?? [] } : null;
}

/**
 * Enrol a family in a whole term: one slot, or one slot from each group. `paid` true: paid outside
 * BabyBrain, enrolled now. false: the parent is emailed a link to enrol and pay (even when full).
 */
export async function vendorEnrolInTerm(slotIds: string[], parentId: string, childId: string | null, paid: boolean): Promise<'enrolled' | 'offered'> {
  const { data, error } = await db.rpc('vendor_enrol_in_term', { p_slot_ids: slotIds, p_parent_id: parentId, p_child_id: childId, p_paid: paid });
  if (error) throw error;
  return data as 'enrolled' | 'offered';
}

/** A child's age from their date of birth: "18 mo" under two, else "3 yr". */
export const ageOf = (dob: string | null) => {
  if (!dob) return null;
  const b = new Date(dob);
  const now = new Date();
  const m = (now.getFullYear() - b.getFullYear()) * 12 + now.getMonth() - b.getMonth();
  return m < 24 ? `${m} mo` : `${Math.floor(m / 12)} yr`;
};

/** Who a withdrawn place belonged to, so the vendor can tell families apart (sheet 7 Dec row 97). */
export type WithdrawnFamily = { childName: string; childAge: string | null; parentName: string | null };

/**
 * The child (name, age) and parent of every enrolment on these terms, withdrawn ones included, keyed by
 * enrolment id. Vendors cannot read the children table directly (so a withdrawal's own child lookup comes
 * back empty), but the term roster (term_roster, security definer) gives them their own families.
 */
export async function fetchWithdrawnFamilies(termIds: string[]): Promise<Map<string, WithdrawnFamily>> {
  const rosters = await Promise.all(
    termIds.map((id) => db.rpc('term_roster', { p_term_id: id }).then(({ data }) => (data ?? []) as RosterRow[])),
  );
  const out = new Map<string, WithdrawnFamily>();
  for (const r of rosters.flat()) {
    out.set(r.enrolment_id, { childName: r.child_name, childAge: ageOf(r.child_dob), parentName: r.parent_name });
  }
  return out;
}

// ---- Withdrawals with no record of their own (issues 4 Dec) ----

/** A place that ended early without a term_withdrawals record: the provider withdrew the family (the
 *  roster's Withdraw), or the family withdrew from a term with no withdrawal policy of its own. */
export type OtherWithdrawal = {
  key: string;
  termName: string;
  childName: string | null;
  /** The family's enrolments (two for a Flexible pair), to look them up in the roster. */
  enrolmentIds: string[];
  byProvider: boolean;
  /** Make-up credit the family got back for the cancelled sessions (new tokens or returned credit), in cents. */
  creditCents: number;
  sessionsCancelled: number;
  sessionsTotal: number;
};

type OwEnrolment = { id: string; combo_id: string | null; price_cents: number; children: { name: string } | null; terms: { name: string } | null };
type OwSeat = { id: string; term_enrolment_id: string; status: string; payment_status: string; cancelled_by: string | null; activity_sessions: { starts_at: string } | null };

export async function fetchOtherWithdrawals(termIds: string[], recordedEnrolments: Set<string>): Promise<OtherWithdrawal[]> {
  if (termIds.length === 0) return [];
  const { data: ens, error } = await db
    .from('term_enrolments')
    .select('id, combo_id, price_cents, children(name), terms(name)')
    .in('term_id', termIds);
  if (error || !ens?.length) return [];
  const enrolments = ens as unknown as OwEnrolment[];
  const { data: seatRows } = await db
    .from('bookings')
    .select('id, term_enrolment_id, status, payment_status, cancelled_by, activity_sessions(starts_at)')
    .in('term_enrolment_id', enrolments.map((e) => e.id));
  const seats = (seatRows ?? []) as unknown as OwSeat[];
  const now = new Date().toISOString();

  // A pair of slots (00264 combo_id) is one family's place.
  const places = new Map<string, OwEnrolment[]>();
  for (const e of enrolments) places.set(e.combo_id ?? e.id, [...(places.get(e.combo_id ?? e.id) ?? []), e]);

  const found: { key: string; first: OwEnrolment; list: OwEnrolment[]; cancelled: OwSeat[]; total: number }[] = [];
  for (const [key, list] of places) {
    if (list.some((e) => recordedEnrolments.has(e.id))) continue; // already listed from term_withdrawals
    const own = seats.filter((x) => list.some((e) => e.id === x.term_enrolment_id) && x.activity_sessions);
    const live = own.filter((x) => x.status !== 'cancelled');
    if (live.some((x) => x.activity_sessions!.starts_at > now)) continue; // still enrolled
    const paidOnce = list.some((e) => e.price_cents === 0) || own.some((x) => x.payment_status === 'paid');
    if (!paidOnce) continue; // an abandoned checkout, not a withdrawal
    const lastLive = live.map((x) => x.activity_sessions!.starts_at).sort().pop() ?? '';
    const cancelled = own.filter((x) => x.status === 'cancelled' && x.activity_sessions!.starts_at > lastLive);
    // Same rule as the parent's Bookings: one cancelled last class is a cancelled class, not a withdrawal.
    if (live.length > 0 ? cancelled.length < 2 : cancelled.length === 0) continue;
    found.push({ key, first: list[0], list, cancelled, total: own.length });
  }
  if (found.length === 0) return [];

  // What came back: new make-up tokens for the cancelled sessions, plus make-up credit that had paid for
  // them and went back to the family's balance (make_up_token_spends 'returned', 00276).
  const ids = found.flatMap((f) => f.cancelled.map((x) => x.id));
  const [{ data: toks }, { data: spends }] = await Promise.all([
    db.from('make_up_tokens').select('origin_booking_id, amount_cents').in('origin_booking_id', ids),
    db.from('make_up_token_spends').select('booking_id, amount_cents').in('booking_id', ids).eq('status', 'returned'),
  ]);
  const credit = new Map<string, number>();
  for (const t of (toks ?? []) as { origin_booking_id: string; amount_cents: number }[]) credit.set(t.origin_booking_id, (credit.get(t.origin_booking_id) ?? 0) + (t.amount_cents ?? 0));
  for (const t of (spends ?? []) as { booking_id: string; amount_cents: number }[]) credit.set(t.booking_id, (credit.get(t.booking_id) ?? 0) + (t.amount_cents ?? 0));

  return found.map((f) => ({
    key: f.key,
    termName: f.first.terms?.name ?? 'Term',
    childName: f.first.children?.name ?? null,
    enrolmentIds: f.list.map((e) => e.id),
    byProvider: f.cancelled.some((x) => x.cancelled_by != null),
    creditCents: f.cancelled.reduce((n, x) => n + (credit.get(x.id) ?? 0), 0),
    sessionsCancelled: f.cancelled.length,
    sessionsTotal: f.total,
  }));
}
