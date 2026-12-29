import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { staffLabel } from "../lib/staffLabel";
import {
  ActivityCard,
  AnimalAvatar,
  Button,
  ConfirmDialog,
  Footer,
  Icon,
  PageShell,
  useThumb,
} from "../components/ui";
import { resolveActivityImage, FALLBACK_LOGO_URL } from "../lib/activityMedia";
import { BookingPageSkeleton } from "../components/Skeletons";
import { useAuth } from "../auth/AuthProvider";
import { supabase } from "../lib/supabase";
import { cacheFetch, cacheInvalidate } from "../lib/queryCache";
import { ApiError, apiGet, apiPost } from "../lib/api";
import { pruneAnswers, type FormAnswers } from "../lib/eventForm";
import { clearBookingDraft, readBookingDraft, saveBookingDraft } from "../lib/bookingDraft";
import { cleanRpcErrorMessage } from "../lib/errors";
import { goTo, getParam, routePath, rememberLoginNext, clearLoginNext } from "../lib/nav";
import { sgDateTime, sgDay, sgTime, sgDayRange, courseStrands, bookingOpen } from "../lib/schedule";
import { enrolMonthly, useActivityMonthly, monthlyBillingLive, MONTHLY_DUE_DAY, MONTHLY_NOTICE_DAYS, lastPayDay } from "../lib/monthly";
import { BookModeChoice, TermComboPicker, TermEnrolPreview, TermPicker, TermSessionPicker, type BookMode, type PickerGroup, type TermOffer } from "../components/TermBookingPreview";
import { termsPreviewEnabled } from "../lib/termsPreview";
import { earlyDateLabel, earlyNow, flexibleOffering, liveComboQuote, liveQuote, liveSlotsClash, termsDb, useActivityTerms, useSessionTrialRemaining, useTermCredit, useTrialRemaining, withdrawalNotice, type LiveSlot } from "../lib/terms";
import { withTermSessions } from "../lib/termSessionSets";
import { usePackagesOpen } from "../lib/termHeadlines";
import { useActivityDetail, isPackOnSale, packExpiresAt, packExpiryText, isPackBestValue } from "../lib/data";
import { formatChildAge, formatAgeRange, ageInMonths } from "../lib/database.types";
import type { ActivitySession, ProviderPolicy } from "../lib/database.types";
import { AddonPersonFields } from "../components/AddonPersonFields";
import { CompanionFields } from "../components/CompanionFields";
import { buildCompanions, companionProblem, type CompanionType } from "../lib/companions";
import { anyAgeMismatch, missingAge, parseAge, rangeText } from "../lib/addonAges";
import { creditToApply, dollars, useMakeUpCredit } from "../lib/makeUpCredit";

/** One selectable row in the booking flow's "Choose your package" step. */
/** A row in booking step 4 — name and price on the left, the action on the
 *  right, as in the design. Selecting the row drives the main CTA; pack rows
 *  additionally offer "Buy pack", which goes straight to Stripe. */
function PackageOption({
  selected,
  onSelect,
  title,
  price,
  badge,
  expiry,
  infoNote,
  action,
}: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  price: string;
  badge?: string;
  /** Violet pill beside the badge — when the pack's credits expire. */
  expiry?: string;
  /** Shown under the title when the circular "i" button is toggled. */
  infoNote?: string;
  /** Shown on the right for packs you can buy outright. */
  action?: { label: string; onClick: () => void };
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  return (
    <div
      onClick={onSelect}
      role="radio"
      aria-checked={selected}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`flex cursor-pointer items-center gap-4 rounded-[12px] border-2 p-4 transition ${
        selected ? "border-[#A7D8F8] bg-[#EDF7FD]" : "border-[#DCD2D5] bg-white hover:border-[#A7D8F8]"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-black">{title}</span>
          {badge && <span className="rounded-full bg-[#FEF2D7] px-2 py-0.5 text-[10px] font-bold text-[#FFD77A]">{badge}</span>}
          {expiry && <span className="rounded-full bg-palette-purpleSoft px-2 py-0.5 text-[10px] font-bold text-palette-purpleInk">{expiry}</span>}
        </div>
        <div className="mt-0.5 flex items-center gap-2">
          <span className="text-sm font-semibold text-[#59658d]">{price}</span>
          {infoNote && (
            <button
              type="button"
              aria-label="More info"
              aria-expanded={noteOpen}
              onClick={(e) => { e.stopPropagation(); setNoteOpen((v) => !v); }}
              onKeyDown={(e) => e.stopPropagation()}
              className="bb-tap relative inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full border border-[#9AA2BD] p-0 font-serif text-[9px] font-bold not-italic leading-none text-[#9AA2BD] hover:border-baby-pink hover:text-baby-pink"
            >
              i
            </button>
          )}
        </div>
        {infoNote && noteOpen && <p role="note" className="mt-1.5 text-xs font-semibold text-[#59658d]">{infoNote}</p>}
      </div>
      {action && (
        selected ? (
          // Once picked, this isn't really a call to action any more — the
          // row's own blue border/tint already says "this one's chosen", so
          // the button steps back to match instead of staying the same loud
          // pink CTA as "Select" (QA: the two read as identical at a glance).
          // Same footprint as the button below (border, size="sm" padding),
          // so nothing shifts when it flips from one state to the other.
          <span
            className="inline-flex shrink-0 items-center gap-1.5 rounded-[11px] border border-palette-blue bg-white px-4 py-2.5 text-[13px] font-extrabold text-palette-blueInk"
          >
            <Icon name="check" className="h-3.5 w-3.5" strokeWidth={3} /> Selected
          </span>
        ) : (
          <Button
            type="button"
            variant="pink"
            size="sm"
            className="shrink-0"
            onClick={action.onClick}
          >
            {action.label}
          </Button>
        )
      )}
    </div>
  );
}

/** One of the event's own registration questions (from the vendor's Wix form). A dropdown / radio /
 *  checkbox control has fixed options and Wix rejects anything else, so those are choices, never free text. */
type EventQuestion = {
  name: string;
  label: string;
  mandatory: boolean;
  controlType?: string;
  inputType?: string;
  options?: string[];
  multi?: boolean;
};
function EventQuestionField({ q, value, remembered, onChange }: { q: EventQuestion; value: string | string[] | undefined; remembered?: boolean; onChange: (v: string | string[]) => void }) {
  const inputCls = "mt-2 w-full rounded-[10px] border border-[#FED7E4] px-3 py-2 text-sm font-semibold";
  const picked = Array.isArray(value) ? value : value ? [value] : [];
  return (
    <div className="rounded-[12px] border-2 border-[#DCD2D5] bg-white p-4">
      <p className="font-black">
        {q.label || q.name} {q.mandatory && <span className="text-baby-pink">*</span>}
      </p>
      {remembered && (
        <p className="mt-1 text-xs font-semibold text-[#7A6B72]">Filled in from your earlier booking for this child — please check it’s still right.</p>
      )}
      {q.options && q.options.length > 0 ? (
        q.multi ? (
          <div className="mt-2 space-y-2">
            {q.options.map((o) => (
              <label key={o} className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={picked.includes(o)}
                  onChange={(e) => onChange(e.target.checked ? [...picked, o] : picked.filter((x) => x !== o))}
                />
                {o}
              </label>
            ))}
          </div>
        ) : (
          <select value={picked[0] ?? ""} onChange={(e) => onChange(e.target.value)} className={inputCls}>
            <option value="">Choose…</option>
            {q.options.map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        )
      ) : q.inputType === "DATE" || q.controlType === "DATE" ? (
        <input type="date" value={picked[0] ?? ""} onChange={(e) => onChange(e.target.value)} className={inputCls} />
      ) : q.inputType === "NUMBER" ? (
        <input type="number" value={picked[0] ?? ""} onChange={(e) => onChange(e.target.value)} className={inputCls} />
      ) : (
        <input type="text" value={picked[0] ?? ""} onChange={(e) => onChange(e.target.value)} className={inputCls} placeholder="Your answer" />
      )}
    </div>
  );
}

/** How many days one ticket of this type covers, read from its name ("Single Day", "3 Day Package");
 *  null when the name doesn't say. Mirrors lib/wix/event-days.ts on the server, which is the authority. */
function ticketDaysCovered(name: string): number | null {
  const n = name.toLowerCase();
  const digits = n.match(/(\d+)\s*[- ]?\s*days?\b/);
  if (digits) return Math.max(1, Number(digits[1]));
  const words: Record<string, number> = { one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const word = n.match(/\b(one|single|two|three|four|five|six|seven|eight|nine|ten)\s*[- ]?\s*days?\b/);
  if (word) return words[word[1]];
  if (/\b(day pass|per day|daily)\b/.test(n)) return 1;
  return null;
}

export default function BookingPage() {
  const { activity, sessions: fetchedSessions, courseSpan, eventSoldOut, loading, sessionsLoading } = useActivityDetail(getParam("slug"));
  // Earliest first, whatever order the sessions arrive in (Wix slots and the
  // vendor's own slots come from different sources): the date list, the times
  // within a date, and the pre-selected default all follow this.
  const allSessions = useMemo(
    () => [...fetchedSessions].sort((x, y) => Date.parse(x.starts_at) - Date.parse(y.starts_at)),
    [fetchedSessions]
  );
  // Published terms (00243). A term's classes are real sessions, but they are
  // booked through the term (enrol, trial, single, package), never through the
  // ordinary date picker — so without a term to book they are left out.
  const loadedSpots = useMemo(() => new Map(allSessions.map((s) => [s.id, s.capacity])), [allSessions]);
  const termsFlag = termsPreviewEnabled() && !!activity && !activity.wix_service_type;
  const { terms: liveTerms, termSessionIds, closedSessionIds, termSessions } = useActivityTerms(activity?.id ?? null, termsFlag, loadedSpots);
  // A make-up token's "Use" link (&token=) books the term like any other visit: the token is a balance
  // with this vendor and is offered at checkout. It used to switch the term flow off, which hid every
  // term session and left "No upcoming sessions".
  const termEligible = termsFlag && liveTerms.length > 0;
  // With the term's later sessions (past the page's own 40 days) and without an archived term's.
  const everySession = useMemo(
    () => withTermSessions(allSessions, termSessions, closedSessionIds),
    [allSessions, termSessions, closedSessionIds]
  );
  const spotsBySession = useMemo(() => new Map(everySession.map((s) => [s.id, s.capacity])), [everySession]);
  // Term enrolment (00243): only for plain (non-Wix) classes with a published
  // term, and only when the preview flag is on. A term activity opens on the
  // whole term; trial / single / package are offered as the term allows. A
  // waitlist "book now" link says which one it was (&mode=, 00259).
  const [bookMode, setBookMode] = useState<BookMode>(() => {
    const m = getParam("mode");
    return m === "single" || m === "trial" || m === "package" || m === "dates" ? m : "term";
  });
  // The vendor's ordinary sessions that are not part of any term (e.g. free taster dates before the
  // term starts). Interim, 11 Dec: offered as "Other dates" and booked like any non-term class.
  const otherSessions = useMemo(
    () => (termEligible ? everySession.filter((s) => !termSessionIds.has(s.id)) : []),
    [termEligible, everySession, termSessionIds]
  );
  const datesMode = termEligible && bookMode === "dates" && otherSessions.length > 0;
  // The term's own booking flow is in charge (everything below that used to ask termEligible).
  const termFlow = termEligible && !datesMode;
  const sessions = useMemo(
    () => (datesMode ? otherSessions : termEligible ? everySession : everySession.filter((s) => !termSessionIds.has(s.id))),
    [datesMode, otherSessions, termEligible, everySession, termSessionIds]
  );
  // Same guaranteed-something-renders fallback as ActivityCard/ActivityRow —
  // two independent requests (different Wix thumbnail sizes), so each gets
  // its own broken-image state. Hooks, so they have to run unconditionally —
  // ahead of the loading/not-found early returns below, not after them
  // (a build-breaking rules-of-hooks violation caught by ESLint, not tsc,
  // which is how it shipped and kept shipping across several commits: no one
  // ran the actual `npm run build` locally, only `tsc --noEmit`).
  const img = activity ? resolveActivityImage(activity, activity.provider_contact) ?? FALLBACK_LOGO_URL : FALLBACK_LOGO_URL;
  const heroImg = useThumb(img, 490, 416);
  const summaryImg = useThumb(img, 224, 192);
  const { session: auth, children: kids, dataResolved } = useAuth();
  // A logged-out visitor on this page is mid-booking. Park the page as their
  // post-login destination, so signing in later from anywhere (an installed
  // iPhone app that was killed and relaunched on Home comes back with no URL)
  // returns here with the slot, not on Profile. Consumed or cleared once signed in.
  useEffect(() => {
    if (auth) clearLoginNext();
    else rememberLoginNext(`${routePath()}${window.location.search}`);
  }, [auth]);
  const redeemToken = getParam("token");
  /* "A spot has opened up" emails deep-link here with the freed slot
     (migration 00083): /book?slug=…&session=<id>. Until that slot has been
     resolved the date/time defaults below hold off, so the parent lands on the
     session the email was about rather than whichever one happens to be first. */
  const wantSessionId = getParam("session");
  // The Activity page's own "Select" pack button (App.tsx) carries the pack
  // here as ?pack=<id> rather than buying it directly — this page is the
  // only place a pack purchase can actually go through, since it's the only
  // place a slot + Provider terms can be gathered first.
  const wantPackId = getParam("pack");
  // What the parent had filled in before the login hop (see loginHref below),
  // put back once: the simple fields seed their state here, the event's ticket
  // type and answers wait for that event to load.
  const [draft] = useState(() => readBookingDraft(getParam("slug")));
  const draftEventPending = useRef(draft != null);
  useEffect(() => { clearBookingDraft(); }, []);
  const [preselectPending, setPreselectPending] = useState(Boolean(wantSessionId));
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [dateKey, setDateKey] = useState<string | null>(null);
  const [chosenCount, setCount] = useState(() => {
    const n = Number(getParam("count"));
    return Number.isInteger(n) && n >= 1 && n <= 20 ? n : 1;
  });
  // Optional names for the extra seats of a multi-child booking (00084);
  // index 0 = the 2nd child. Blank entries become "Guest" on both the
  // parent card and the vendor roster, editable later from My Bookings.
  const [guestNames, setGuestNames] = useState<string[]>(draft?.guestNames ?? []);
  const [childId, setChildId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const errRef = useRef<HTMLDivElement | null>(null);
  // Whatever's missing (slot, terms, ...) is easy to miss if the parent has
  // scrolled away from the Pay button — bring the message to them instead.
  useEffect(() => {
    if (err) errRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [err]);
  type CreditPurchase = {
    id: string; name: string; remaining: number; expires_at: string | null;
    activity_ids: string[] | null; allowed_weekday: number | null; allowed_start_time: string | null;
  };
  const [purchases, setPurchases] = useState<CreditPurchase[]>([]);
  // Whether the packs on sale here, and this parent's own pack credits, have loaded: until then
  // "Use a package" is not judged (a &mode=package link must not be bounced before they arrive).
  const [packsReady, setPacksReady] = useState(false);
  const [purchasesReady, setPurchasesReady] = useState(false);
  // When 2+ purchases are simultaneously eligible for this session (e.g. a
  // broad "any class" pack alongside an activity-restricted one), the parent
  // picks which to spend from; null defers to the oldest eligible one.
  const [selectedCreditId, setSelectedCreditId] = useState<string | null>(null);
  const [packs, setPacks] = useState<{ id: string; name: string; credits: number; price_cents: number; best_value: boolean; validity_days: number | null; expiry_date: string | null; activity_ids?: string[] | null; allowed_weekday?: number | null; allowed_start_time?: string | null }[]>([]);
  // Extra people the vendor offers on this activity, priced on top of the class (00273), and how many
  // of each the parent has ticked (with optional names). Headcount only: never uses class capacity.
  type AddonOffer = { id: string; name: string; price_cents: number; max_per_booking: number | null; min_age: number | null; max_age: number | null };
  const [addonOffers, setAddonOffers] = useState<AddonOffer[]>([]);
  const [addonQty, setAddonQty] = useState<Record<string, number>>({});
  const [addonNames, setAddonNames] = useState<Record<string, string[]>>({});
  const [addonAges, setAddonAges] = useState<Record<string, string[]>>({});
  // Companion mode (00273): the free companion(s) each ticket includes, as flat lists indexed by
  // ticket * companions-per-ticket + slot.
  const [companionNames, setCompanionNames] = useState<string[]>([]);
  const [companionAges, setCompanionAges] = useState<string[]>([]);
  // Step 4: "single" | "trial" | "credit" | "pack:<id>"
  // "trial": this session as the trial the activity offers (00298). ?trial=1 opens the page on it.
  const [payChoice, setPayWith] = useState<string>(draft?.payWith ?? (getParam("trial") === "1" ? "trial" : "single"));
  // Make-up credit (00276): the parent's make-up tokens with this vendor are a balance that pays first;
  // the card pays the rest. On by default whenever they have one, and they can untick it.
  const [spendMakeUp, setSpendMakeUp] = useState(true);
  const credit = useMakeUpCredit(auth?.user?.id);
  // Weekly repeats when paying with pack credits: "also book the next N weeks at this time" (issues sheet 3 Oct).
  const [repeatWeeks, setRepeatWeeks] = useState(0);
  // The provider's own consents / waivers / disclosures for this class, and
  // which of them the parent has ticked. QA: the vendor's "require medical
  // disclosure" switch changed nothing on the parent's side, and each vendor
  // wants their own bespoke paperwork accepted before a booking stands.
  const [policies, setPolicies] = useState<ProviderPolicy[]>([]);
  const [acceptedPolicies, setAcceptedPolicies] = useState<string[]>(draft?.acceptedPolicies ?? []);
  const [medicalNote, setMedicalNote] = useState(draft?.medicalNote ?? "");
  /* The vendor's bespoke information request (migration 00074) — e.g. an
     address when the class is hosted at the family's own condo. */
  const [infoResponse, setInfoResponse] = useState(draft?.infoResponse ?? "");
  /* An optional second question (00252), answered in the same
     bookings.info_response: see infoAnswer below. */
  const [infoResponse2, setInfoResponse2] = useState(draft?.infoResponse2 ?? "");
  /* Sessions this parent already holds a live booking on, as
     `${session_id}:${child_id}` -> that booking's status. Booking the same
     child onto the same class twice is allowed — a parent may well want two
     slots for a friend — so this only drives a confirmation step, never a
     block. A "pending" hit is not a real duplicate: it's usually an earlier
     checkout attempt that was abandoned before Stripe confirmed it, so it
     gets its own message rather than "book a second place anyway?". */
  const [existingBookings, setExistingBookings] = useState<Map<string, string>>(new Map());
  const [dupPrompt, setDupPrompt] = useState<null | { childName: string; pending: boolean; proceed: () => void }>(null);
  /** Buying a pack for a session without room for the whole party: what the parent is shown (and
   *  must OK) before Stripe — see PackWaitlistDialog. */
  const [packWaitlist, setPackWaitlist] = useState<null | {
    packageId: string; packName: string; credits: number; priceCents: number; free: number; startsAt: string;
  }>(null);

  // A Wix Event–backed activity (wix_service_type='EVENT', see
  // 00070_wix_events_as_activities.sql) reuses this whole page — the only
  // difference is what's picked (a ticket type, not a date/time — there's
  // only ever one session, the event's own occurrence) and which endpoint
  // gets called to actually purchase it.
  const isEvent = activity?.wix_service_type === "EVENT";
  // A Wix COURSE is enrolled as one whole programme, not per session — the
  // parent still sees every occurrence in the picker, but booking any of
  // them enrols in the entire run (handled server-side in resolveWixSlot).
  // These give the run's span for the added "Runs …" line and the booking
  // confirmation / My Bookings date range.
  const isCourse = activity?.wix_service_type === "COURSE";
  const isAppointment = activity?.wix_service_type === "APPOINTMENT";
  // Multi-session packs are for classes only. A Wix Event is one ticketed
  // occurrence, a COURSE is enrolled as one whole programme, and an
  // APPOINTMENT is a single one-to-one slot — one credit = one session doesn't
  // map onto any of them, so the pack step is hidden and payment stays "single".
  // Monthly billing (00268): no payment at booking. The parent enrols once, books freely and is
  // invoiced on the 1st for the month just ended. Packs and make-up tokens don't apply.
  // It is a choice (00271): the vendor OFFERS monthly billing and the parent either pays per booking as
  // usual (the default, packs and make-up tokens included) or enrols and is invoiced on the 1st. A parent
  // who is already enrolled books monthly.
  const monthlyOffered = monthlyBillingLive() && !!activity?.monthly_billing_enabled && !isEvent && !isCourse && !isAppointment;
  const monthly = useActivityMonthly(auth?.user?.id, activity?.id, monthlyOffered);
  const [monthlyChoice, setMonthlyChoice] = useState<"now" | "monthly">("now");
  const monthlyBilled = monthlyOffered && (!!monthly.enrolment || monthlyChoice === "monthly");
  const [monthlyAgree, setMonthlyAgree] = useState(false);
  const packagesNotOffered = isEvent || isCourse || isAppointment || monthlyBilled;
  // The vendor offers trials of this activity (00298): any ordinary date can be booked as one, at the trial
  // price. Not a term's own dates (the term has its trial), and not a Wix-linked class (Wix sets its price).
  const trialOffered =
    activity?.offer_trial === true && !termFlow && !packagesNotOffered && !redeemToken && !activity.wix_service_type && !activity.wix_service_id && !activity.wix_event_id;
  const payWith = payChoice === "trial" && !trialOffered ? "single" : payChoice;
  const [termId, setTermId] = useState<string | null>(null);
  // Brothers and sisters enrolled in the same checkout as the chosen child.
  const [siblingIds, setSiblingIds] = useState<string[]>([]);
  const [termSlotIdx, setTermSlotIdx] = useState(0);
  // A Flexible term (00264): the slot picked in each group, by group id.
  const [termPicks, setTermPicks] = useState<Record<string, string>>({});
  // Packs are not offered where no running term accepts package credits.
  const packagesOpen = usePackagesOpen(activity?.id);
  // Until one is picked: the soonest term that can still be joined (a running one, if it takes late
  // joiners, before next term), else the soonest.
  const liveTerm =
    liveTerms.find((t) => t.id === termId) ??
    liveTerms.find((t) => t.slots.some((s) => s.offers.term && liveQuote(t, s, activity?.booking_cutoff_minutes ?? null).joinable)) ??
    liveTerms[0] ??
    null;
  const termMode = termEligible && bookMode === "term";
  // A term trial or single books one place (book_term_class), so there is no number of tickets to choose.
  const termOneSeat = termEligible && (bookMode === "trial" || bookMode === "single");
  // A session the vendor marked as a trial (00292): one place for one child, at its own price, with no
  // pack or make-up credit. The database holds the child to their trial limit with the vendor.
  const selectedIsTrial = !!sessions.find((s) => s.id === sessionId)?.is_trial;
  // An ordinary date booked as the activity's trial (00298): the same rules, at the activity's trial price.
  const bookingTrial = payWith === "trial" && !selectedIsTrial;
  const oneChildTrial = selectedIsTrial || bookingTrial;
  const count = termOneSeat || oneChildTrial ? 1 : chosenCount;
  // Only the groups that offer the whole term can be enrolled in (00275). The quote still needs a group when
  // none does: the page then opens on whichever of trial, single or package is offered.
  const termSlots = (liveTerm?.slots ?? []).filter((s) => s.offers.term);
  const quoteSlots = termSlots.length > 0 ? termSlots : liveTerm?.slots ?? [];
  const simpleSlot = quoteSlots[Math.min(termSlotIdx, quoteSlots.length - 1)] ?? null;
  // Flexible: one slot from each group, the same pair every week (00264). Until
  // every group has a pick the quote shows each group's first slot.
  const flexTerm = !!liveTerm && liveTerm.slotMode === "flexible";
  const flexSlots = flexTerm ? liveTerm!.groups.map((g) => liveTerm!.slots.find((s) => s.id === termPicks[g.id]) ?? null) : [];
  const flexReady = flexTerm && flexSlots.length > 0 && flexSlots.every(Boolean);
  const flexShown = flexTerm
    ? liveTerm!.groups.map((g, i) => flexSlots[i] ?? liveTerm!.slots.find((s) => s.groupId === g.id)).filter((s): s is LiveSlot => !!s)
    : [];
  // Slots found full when enrolling, since the page loaded (00260).
  const [filledSlots, setFilledSlots] = useState<Set<string>>(new Set());
  // No term place left in the chosen slot (or any slot of the pair): the button
  // joins the waitlist. Not for a family the provider offered these places to
  // (&offered=1, 00261): their enrolment may go over capacity, and the server
  // checks the offer.
  const offeredFlag = getParam("offered") === "1";
  const offeredSlot = offeredFlag ? getParam("term_slot") : null;
  const termSlotFull = termMode && (flexTerm
    ? flexReady && !offeredFlag && flexSlots.some((s) => s!.spotsLeft === 0 || filledSlots.has(s!.id))
    : !!simpleSlot && simpleSlot.id !== offeredSlot && (simpleSlot.spotsLeft === 0 || filledSlots.has(simpleSlot.id)));
  // The term as it would be quoted to this parent today (the slot or pair they
  // picked, minus the classes that have already run). The server charges
  // term_quote() / term_combo_quote().
  const cutoffMins = activity?.booking_cutoff_minutes ?? null;
  const quote = termEligible && liveTerm
    ? flexTerm
      ? (flexShown.length ? liveComboQuote(liveTerm, flexShown, cutoffMins) : null)
      : simpleSlot ? liveQuote(liveTerm, simpleSlot, cutoffMins) : null
    : null;
  // For a pair, the quote's slot stands in for both.
  const termSlot = flexTerm ? (quote?.slot ?? null) : simpleSlot;
  const termUnitPrice = liveTerm?.allowSingles ? liveTerm.singlePrice : null;
  // What the vendor switched on for this term, and how many trials this child
  // has already used with the vendor (term_trial_remaining).
  const trialState = useTrialRemaining(activity?.id ?? null, childId ?? kids[0]?.id ?? null, termEligible && !!liveTerm?.allowTrial, !!auth);
  const packagesLinked =
    packs.length > 0 || purchases.some((p) => !p.activity_ids?.length || p.activity_ids.includes(activity?.id ?? ""));
  const packInfoReady = packsReady && (!auth || purchasesReady);
  const termOffer: TermOffer = {
    term: !!liveTerm?.termOffered,
    trial: !!liveTerm?.allowTrial,
    single: !!liveTerm?.allowSingles,
    // Only where a pack can actually be used on this class: one on sale for it (or for all the
    // provider's classes), or pack credits this parent already holds that cover it. The term's own
    // "Packages" switch alone offered "Use a package" at classes no pack was linked to.
    packages: !!liveTerm?.allowPackages && packagesLinked,
    trialLimit: liveTerm?.trialLimit ?? 1,
    trialUsed: trialState?.used ?? 0,
  };
  // Credit with this vendor from an earlier withdrawal (00274), spent against a whole-term enrolment.
  const termCredit = useTermCredit(activity?.id, termEligible && !!liveTerm && !!auth);
  const [useCredit, setUseCredit] = useState(true);
  // What the vendor decided about leaving before the term starts, shown beside the booking button.
  const termStartsOn = liveTerm ? liveTerm.slots.flatMap((s) => s.dates).sort()[0] : undefined;
  const withdrawNote = termEligible && liveTerm
    ? withdrawalNotice(liveTerm.withdraw, termStartsOn ? sgDay(termStartsOn) : null, activity?.provider_name ?? null)
    : null;
  // Non-cancellable once booked: always for Wix ticketed events and courses
  // (reserved inside Wix), and for any other activity where the provider has
  // turned the cancellation toggle off on the edit-activity card. Drives the
  // disclaimer on the last booking step below; the matching disabled cancel
  // button lives in BookingList (allowCancel / isEvent / isCourse).
  const nonCancellable = isEvent || isCourse || activity?.allow_cancellation === false;
  // 00099: cancellations ARE allowed, but the provider gives nothing back —
  // shown instead of (never alongside) the non-cancellable notice.
  const nonRefundableOnCancel =
    !nonCancellable && activity?.cancellation_refund_mode === "none";
  type EventTicketType = { id: string; name: string; price_cents: number; currency: string; is_free: boolean; limit_per_checkout: number | null; hidden: boolean; fee_type: string | null; fee_rate_percent: number | null; sold_out: boolean };
  const [ticketTypes, setTicketTypes] = useState<EventTicketType[]>([]);
  const [ticketTypeId, setTicketTypeId] = useState<string | null>(null);
  // Wix Events: a recurring series is one activity with a session per date, and each date is its own
  // Wix event (its own ticket types and form). The date picked decides which event this booking is for;
  // a single event has just the one.
  const eventId = isEvent
    ? sessions.find((x) => x.id === sessionId)?.wix_event_id ?? activity?.wix_event_id ?? null
    : null;
  // An RSVP-type Wix event: free, no tickets — its own endpoint, and extra guests instead of ticket quantity.
  const isRsvpEvent = isEvent && activity?.wix_registration_type === "RSVP";
  type EventInfo = {
    registration_type: string;
    form_questions: EventQuestion[];
    booking_blockers: { code: string; parentMessage: string }[];
    rsvp_allows_guests: boolean;
  };
  const [eventInfo, setEventInfo] = useState<EventInfo | null>(null);
  const [formAnswers, setFormAnswers] = useState<FormAnswers>({});
  // Answers filled in from the parent's earlier bookings for this child (see /api/wix/events/previous-answers).
  // Kept apart from what they typed so the form can say where a value came from, and so switching child can
  // take back the previous child's untouched values.
  const [remembered, setRemembered] = useState<Record<string, string>>({});
  const rememberedRef = useRef<Record<string, string>>({});
  // A multi-day Wix event (one camp, 9-12 each day) is one session per day: the parent picks the days.
  const [pickedDays, setPickedDays] = useState<string[]>([]);
  const daySessions = sessions.filter((x) => x.wix_day);
  const isMultiDay = isEvent && daySessions.length > 0;

  useEffect(() => {
    if (!activity?.provider_id) return;
    supabase
      .from("provider_policies")
      .select("id, title, body, document_url, required, activity_ids")
      .eq("provider_id", activity.provider_id)
      .eq("active", true)
      .order("sort_order")
      .then(({ data }) => {
        const rows = (data ?? []) as unknown as ProviderPolicy[];
        // A policy is provider-wide (no activities listed) or scoped to a set
        // of classes — keep it if this class is in that set.
        setPolicies(
          rows.filter((p) => !p.activity_ids || p.activity_ids.length === 0 || p.activity_ids.includes(activity.id)),
        );
      });
  }, [activity?.provider_id, activity?.id]);

  // Packs this provider sells that apply to this class (or to all of theirs).
  useEffect(() => {
    if (!activity?.provider_id) return;
    const providerId = activity.provider_id;
    // Shared cache key with ActivityDetailPage's identical query (App.tsx) —
    // Explore → listing → Book for the same provider fires this once, not twice.
    cacheFetch(`provider-packages:${providerId}`, 300_000, () =>
      supabase
        .from("packages")
        .select("id, name, credits, price_cents, activity_ids, allowed_weekday, allowed_start_time, starts_at, available_until, best_value, validity_days, expiry_date")
        .eq("provider_id", providerId)
        .eq("active", true)
        .then(({ data }) => (data ?? []) as unknown as Array<{ id: string; name: string; credits: number; price_cents: number; activity_ids: string[] | null; allowed_weekday: number | null; allowed_start_time: string | null; starts_at: string | null; available_until: string | null; best_value: boolean; validity_days: number | null; expiry_date: string | null }>)
    ).then((rows) => {
      const applicable = packagesNotOffered
        ? []
        : rows
            .filter((p) => !p.activity_ids || p.activity_ids.length === 0 || p.activity_ids.includes(activity.id))
            // Companion mode: only a pack made for this class alone is offered with it.
            .filter((p) => activity.companion_enabled !== true || (p.activity_ids?.length === 1 && p.activity_ids[0] === activity.id))
            .filter(isPackOnSale);
      setPacks(applicable);
      setPacksReady(true);
      // Arrived here with a pack already picked on the Activity page —
      // preselect it the same way the party still needs its own date/time.
      if (wantPackId && applicable.some((p) => p.id === wantPackId)) {
        setPayWith(`pack:${wantPackId}`);
      }
    });
  }, [activity?.provider_id, activity?.id, wantPackId, packagesNotOffered]);

  // The vendor's add-ons for this activity (00273). Read straight from the table, which anyone may read
  // while an add-on is active; nothing here is trusted for the price: the server prices every pick.
  useEffect(() => {
    if (!activity?.id) return;
    let cancelled = false;
    cacheFetch(`activity-addons:${activity.id}`, 120_000, () =>
      (supabase as unknown as { from: (t: string) => { select: (c: string) => { eq: (c: string, v: unknown) => { eq: (c: string, v: unknown) => { order: (c: string) => PromiseLike<{ data: unknown }> } } } } })
        .from("activity_addons")
        .select("id, name, price_cents, max_per_booking, min_age, max_age")
        .eq("activity_id", activity.id)
        .eq("active", true)
        .order("sort_order")
        .then(({ data }) => (data ?? []) as AddonOffer[])
    ).then((rows) => { if (!cancelled) setAddonOffers(rows); }).catch(() => {});
    return () => { cancelled = true; };
  }, [activity?.id]);

  // What this parent has already booked on this activity's sessions, so the
  // form can warn before putting the same child on the same class twice.
  useEffect(() => {
    if (!auth || !activity?.id) { setExistingBookings(new Map()); return; }
    supabase
      .from("bookings")
      .select("session_id, child_id, status, activity_sessions!inner(activity_id)")
      .eq("activity_sessions.activity_id", activity.id)
      .in("status", ["confirmed", "pending"])
      .then(({ data }) => {
        const rows = (data ?? []) as unknown as Array<{ session_id: string; child_id: string | null; status: string }>;
        // A child can hold both a stale "pending" row and a later "confirmed"
        // one for the same session (e.g. they abandoned checkout, then paid
        // on a later attempt) — confirmed should win so the prompt doesn't
        // call a real booking an abandoned one.
        const map = new Map<string, string>();
        for (const r of rows) {
          const key = `${r.session_id}:${r.child_id ?? ""}`;
          if (map.get(key) !== "confirmed") map.set(key, r.status);
        }
        setExistingBookings(map);
      });
  }, [auth, activity?.id]);

  useEffect(() => {
    if (!auth || !activity?.provider_id) return;
    supabase
      .from("package_purchases")
      .select("id, credits_remaining, expires_at, packages(name, activity_ids, allowed_weekday, allowed_start_time)")
      .eq("provider_id", activity.provider_id)
      // RLS also lets a provider's own staff read every purchase for that
      // provider (for the vendor portal) — without this, a parent who's
      // *also* a vendor member sees other customers' packs here as if they
      // were their own, then hits "not enough credits" at redemption
      // because ownership is (rightly) enforced there, not here.
      .eq("user_id", auth.user.id)
      .eq("status", "active")
      .gt("credits_remaining", 0)
      .order("created_at")
      .then(({ data }) => {
        const rows = (data ?? []) as unknown as Array<{
          id: string; credits_remaining: number; expires_at: string | null;
          packages: { name: string; activity_ids: string[] | null; allowed_weekday: number | null; allowed_start_time: string | null } | null;
        }>;
        setPurchases(
          rows
            .filter((r) => !r.expires_at || new Date(r.expires_at) > new Date())
            .map((r) => ({
              id: r.id,
              name: r.packages?.name ?? "Package",
              remaining: r.credits_remaining,
              expires_at: r.expires_at,
              activity_ids: r.packages?.activity_ids ?? null,
              allowed_weekday: r.packages?.allowed_weekday ?? null,
              allowed_start_time: r.packages?.allowed_start_time ?? null,
            }))
        );
        setPurchasesReady(true);
      });
  }, [auth, activity?.provider_id]);

  // 1.2: a credit is only offered when the package's restrictions match the
  // chosen class and session slot (e.g. "Monday 4:00 pm only").
  function creditMatches(p: Pick<CreditPurchase, "activity_ids" | "allowed_weekday" | "allowed_start_time">, sess: ActivitySession | null) {
    if (p.activity_ids && p.activity_ids.length > 0 && !p.activity_ids.includes(activity?.id ?? "")) return false;
    // Companion mode: only credits from a pack made for this class alone can be spent on it.
    if (activity?.companion_enabled === true && !(p.activity_ids?.length === 1 && p.activity_ids[0] === activity.id)) return false;
    if (!sess) return p.allowed_weekday == null && !p.allowed_start_time;
    const sg = new Date(sess.starts_at);
    const sgWeekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Singapore", weekday: "short" }).format(sg)
    );
    if (p.allowed_weekday != null && sgWeekday !== p.allowed_weekday) return false;
    if (p.allowed_start_time) {
      const t = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Singapore", hour: "2-digit", minute: "2-digit", hour12: false }).format(sg);
      if (t !== p.allowed_start_time.slice(0, 5)) return false;
    }
    return true;
  }
  const matchingCredits = purchases.filter((p) => creditMatches(p, selectedForCredit()));
  // Defaults to the oldest eligible purchase (first-in, first-spent) unless
  // the parent has explicitly picked a different one below; a stale pick
  // (no longer eligible after changing date/time) falls back the same way.
  const packageCredit = matchingCredits.find((p) => p.id === selectedCreditId) ?? matchingCredits[0] ?? null;
  const restrictedCredit = !packageCredit && purchases.length > 0 ? purchases[0] : null;
  function selectedForCredit() {
    return sessions.find((s) => s.id === sessionId) ?? null;
  }

  /** Later sessions of this class on the same weekday and time as the chosen one, that can still be
   *  booked for the whole party. They are what "book the next few weeks" adds when paying with pack
   *  credits, so a pack holder books a recurring class in one go instead of one date at a time. The same
   *  goes for a pack being bought now (sheet 17 Dec): its own credits, expiry and slot rules apply. */
  const buyingPack = payWith.startsWith("pack:") ? packs.find((p) => p.id === payWith.slice(5)) : undefined;
  const repeatFrom = buyingPack
    ? {
        remaining: buyingPack.credits,
        expires_at: packExpiresAt(buyingPack),
        activity_ids: buyingPack.activity_ids ?? null,
        allowed_weekday: buyingPack.allowed_weekday ?? null,
        allowed_start_time: buyingPack.allowed_start_time ?? null,
      }
    : packageCredit;
  const repeatCandidates: ActivitySession[] = (() => {
    const first = sessions.find((s) => s.id === sessionId);
    if (!first || !repeatFrom || isEvent || isCourse || isAppointment || sessionId?.startsWith("wix:")) return [];
    const cutoff = activity?.booking_cutoff_minutes;
    const sameSlot = (s: ActivitySession) =>
      sgDay(s.starts_at).split(",")[0] === sgDay(first.starts_at).split(",")[0] && sgTime(s.starts_at) === sgTime(first.starts_at);
    return sessions
      .filter((s) =>
        s.id !== first.id &&
        Date.parse(s.starts_at) > Date.parse(first.starts_at) &&
        sameSlot(s) &&
        !String(s.id).startsWith("wix:") &&
        bookingOpen(s.starts_at, s.booking_cutoff_minutes ?? cutoff) &&
        (s.capacity == null || s.capacity >= count) &&
        !s.is_trial &&
        (!repeatFrom.expires_at || Date.parse(s.starts_at) <= Date.parse(repeatFrom.expires_at)) &&
        creditMatches(repeatFrom, s))
      .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  })();
  // 26: the most later dates one pack purchase can carry (MAX_EXTRA_PACK_SESSIONS on the server).
  const maxRepeat = repeatFrom ? Math.max(0, Math.min(26, repeatCandidates.length, Math.floor(repeatFrom.remaining / count) - 1)) : 0;
  const repeatCount = payWith === "credit" || buyingPack ? Math.min(repeatWeeks, maxRepeat) : 0;

  // Group upcoming sessions by date so the user picks a date, then a time.
  // Times past their booking cut-off are left out: the server would refuse
  // them with "Bookings for this class are closed." (founder, 28 Sep).
  const byDate: Record<string, ActivitySession[]> = {};
  sessions.forEach((s) => {
    if (!bookingOpen(s.starts_at, s.booking_cutoff_minutes ?? activity?.booking_cutoff_minutes)) return;
    (byDate[sgDay(s.starts_at)] ||= []).push(s);
  });
  const dates = Object.keys(byDate);
  // "Other dates" on a term activity: the ordinary sessions still open for booking, and their price.
  const otherOpen = otherSessions.filter((s) => bookingOpen(s.starts_at, s.booking_cutoff_minutes ?? activity?.booking_cutoff_minutes));
  const otherPrices = otherOpen.map((s) => s.price).filter((p) => p != null).map(Number);
  const otherLo = otherPrices.length ? Math.min(...otherPrices) : null;
  const otherHi = otherPrices.length ? Math.max(...otherPrices) : null;
  const otherDates = otherOpen.length
    ? {
        count: otherOpen.length,
        from: otherOpen[0].starts_at,
        price: otherLo == null || otherHi == null ? null
          : otherHi === 0 ? "Free"
          : otherLo === otherHi ? `$${otherLo}`
          : otherLo === 0 ? `Free to $${otherHi}`
          : `From $${otherLo}`,
      }
    : null;

  // Span of a course run. Wix's own schedule bounds (courseSpan) when we
  // have them — `sessions` is future-only, so deriving from it understates
  // the run for a course viewed mid-way — else first/last visible session.
  const courseStart =
    isCourse
      ? courseSpan?.start ??
        (sessions.length ? sessions.reduce((m, s) => (s.starts_at < m ? s.starts_at : m), sessions[0].starts_at) : null)
      : null;
  const courseEnd =
    isCourse
      ? courseSpan?.end ??
        (sessions.length
          ? sessions.reduce((m, s) => {
              const e = s.ends_at ?? s.starts_at;
              return e > m ? e : m;
            }, sessions[0].ends_at ?? sessions[0].starts_at)
          : null)
      : null;
  const courseRange = courseStart && courseEnd ? sgDayRange(courseStart, courseEnd) : null;
  // The course's distinct weekly strands (Wed vs Thu, each its own time) and
  // the course-wide spots-left figure — a course is booked as one unit, not
  // a chosen date/time.
  const strands = isCourse ? courseStrands(sessions, courseStart) : [];
  // /api/wix/slots reports Wix's remainingCapacity as each occurrence's
  // capacity; a course is one enrolment for the whole run, so the tightest
  // occurrence is what limits the party.
  const courseSpots = isCourse
    ? sessions.reduce<number | null>((m, x) => (x.capacity == null ? m : m == null ? x.capacity : Math.min(m, x.capacity)), null)
    : null;
  // Wix Events / Wix COURSEs have no BabyBrain waitlist (00107). "Sold out" =
  // an event whose every ticket type is gone, or a course with no dates left
  // (/api/wix/slots only returns occurrences that still have room). Blocks
  // the pay button and swaps the CTA copy; never set for native / Wix CLASS.
  const soldOut = isEvent ? eventSoldOut : isCourse ? sessions.length === 0 : false;
  // The organiser's own Wix settings keep this event closed (see event-eligibility).
  const eventBlockedMessage = !isEvent
    ? null
    : eventInfo
      ? eventInfo.booking_blockers?.[0]?.parentMessage ?? null
      : (activity?.wix_event_blockers?.length ?? 0) > 0
        ? activity!.wix_event_blockers[0].parentMessage
        : null;

  useEffect(() => {
    if (!preselectPending || loading) return;
    // The slot may be gone by the time the parent opens the email — someone
    // else booked it, the vendor pulled the session, or its booking cut-off
    // has passed. Fall through to the normal default rather than leaving the
    // picker empty or pre-selecting a time the server will refuse.
    const want = sessions.find((x) => x.id === wantSessionId);
    const wantOpen = !!want && (isEvent || isCourse ||
      bookingOpen(want.starts_at, want.booking_cutoff_minutes ?? activity?.booking_cutoff_minutes));
    if (want && wantOpen) {
      setDateKey(sgDay(want.starts_at));
      setSessionId(want.id);
      if (want.wix_day) setPickedDays(draft?.pickedDays.length ? draft.pickedDays : [want.wix_day]);
    }
    setPreselectPending(false);
  }, [preselectPending, loading, sessions, wantSessionId, isEvent, isCourse, activity?.booking_cutoff_minutes, draft]);

  useEffect(() => {
    if (preselectPending) return;
    // Also when the chosen date has gone, e.g. it held only an archived term's session.
    if (dates.length && (!dateKey || (!termFlow && !byDate[dateKey]))) setDateKey(dates[0]);
  }, [dates, dateKey, preselectPending]);

  // Events skip the date/time picker entirely — there's exactly one session
  // (materialized by lib/wix/events-sync.ts), so it's auto-selected the
  // moment it loads rather than making the parent click through a picker
  // with only one option in it.
  // Events and courses aren't date/time-picked — an event has one occurrence,
  // a course is enrolled as a whole — so auto-select the (any) underlying
  // session so the booking can proceed straight to child/payment.
  useEffect(() => {
    // A course is enrolled whole, and a single-date event has nothing to choose, so the (any) session
    // is picked for them. A recurring series shows its dates; the first is pre-selected.
    if ((isEvent || isCourse) && sessions.length > 0 && !sessionId) setSessionId(sessions[0].id);
  }, [isEvent, isCourse, sessions, sessionId]);

  // The picked date's ticket types and the event's own questions. Changing date resets both: the ticket
  // types, the answers and the blockers all belong to that date's Wix event.
  useEffect(() => {
    setTicketTypes([]);
    setTicketTypeId(null);
    setFormAnswers({});
    setRemembered({});
    rememberedRef.current = {};
    setEventInfo(null);
    if (!isEvent || !eventId) return;
    let cancelled = false;
    void Promise.all([
      supabase
        .from("event_ticket_types")
        .select("id, name, price_cents, currency, is_free, limit_per_checkout, hidden, fee_type, fee_rate_percent, sold_out")
        .eq("event_id", eventId)
        .eq("hidden", false)
        .order("price_cents"),
      supabase
        .from("wix_events")
        .select("registration_type, form_questions, booking_blockers, rsvp_allows_guests")
        .eq("id", eventId)
        .maybeSingle(),
    ]).then(([types, info]) => {
      if (cancelled) return;
      setTicketTypes((types.data ?? []) as EventTicketType[]);
      setEventInfo((info.data ?? null) as EventInfo | null);
      // Back from logging in: the ticket type and answers the parent had given for this same event.
      if (draftEventPending.current && draft?.eventId === eventId) {
        draftEventPending.current = false;
        if ((types.data ?? []).some((t) => t.id === draft.ticketTypeId && !t.sold_out)) setTicketTypeId(draft.ticketTypeId);
        const questions = ((info.data?.form_questions ?? []) as EventQuestion[]);
        setFormAnswers((prev) => ({ ...prev, ...pruneAnswers(questions, draft.formAnswers) }));
      }
    });
    return () => { cancelled = true; };
  }, [isEvent, eventId, draft]);

  useEffect(() => {
    if (ticketTypes.length === 0 || ticketTypeId) return;
    // Prefer a type that still has tickets; fall back to the first one so a
    // fully sold-out event still has something selected for the "sold out"
    // messaging to read from.
    setTicketTypeId((ticketTypes.find((t) => !t.sold_out) ?? ticketTypes[0]).id);
  }, [ticketTypes, ticketTypeId]);

  // Default to an available credit — it's the cheapest option for the parent.
  // Never for a Wix Event: it's ticketed through Wix, the "Select package"
  // step isn't even shown for one, and routing its checkout through the
  // package-credit path hits an RPC that can't take an event occurrence.
  useEffect(() => {
    // Events, courses and appointments are a single whole purchase — a
    // multi-class pack (one credit = one session) doesn't map onto them, so
    // the "Select package" step is hidden and payment stays "single".
    if (packagesNotOffered) { if (payWith !== "single") setPayWith("single"); return; }
    // A trial session is paid at its own price (00292).
    if (selectedIsTrial) { if (payWith !== "single") setPayWith("single"); return; }
    // On a term a pack credit pays only in "Use a package" mode (chooseMode and the effect further
    // down pick it there). Picking it for the whole term, a trial or a single session, none of which
    // spend it, hid the make-up token box and labelled the button "Confirm with a package credit".
    if (termFlow && bookMode !== "package") { if (payWith === "credit") setPayWith("single"); return; }
    if (packageCredit && payWith === "single") setPayWith("credit");
    else if (!packageCredit && payWith === "credit") setPayWith("single");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packageCredit?.id, packagesNotOffered, termFlow, bookMode, selectedIsTrial]);

  const times = dateKey ? byDate[dateKey] ?? [] : [];
  const selected = sessions.find((s) => s.id === sessionId) ?? null;
  const bookChildId = childId ?? kids[0]?.id ?? null;
  const bookChild = kids.find((k) => k.id === bookChildId) ?? null;
  // Has this child still got a trial with the vendor (00292)? Unknown (null) never blocks: the database checks.
  const sessionTrial = useSessionTrialRemaining(activity?.id ?? null, bookChildId, selectedIsTrial || trialOffered, !!auth);
  const trialsUsedUp = sessionTrial != null && sessionTrial.used >= sessionTrial.limit;
  const trialSessionUsed = oneChildTrial && trialsUsedUp;
  const providerLabel = activity?.provider_name || "this provider";

  // Prefill the event's own questions from what this parent already told other organisers about this child
  // (allergies, school…). Best effort: no answer, or a failed call, just leaves the questions blank.
  const hasEventQuestions = (eventInfo?.form_questions.length ?? 0) > 0;
  useEffect(() => {
    if (!isEvent || !eventId || !bookChildId || !hasEventQuestions) return;
    let cancelled = false;
    apiGet<{ answers?: Record<string, string> }>(
      `/api/wix/events/previous-answers?eventId=${encodeURIComponent(eventId)}&childId=${encodeURIComponent(bookChildId)}`
    )
      .then(({ answers = {} }) => {
        if (cancelled) return;
        const before = rememberedRef.current;
        rememberedRef.current = answers;
        setRemembered(answers);
        setFormAnswers((prev) => {
          const next = { ...prev };
          // Take back the previous child's values the parent hasn't touched, then fill what is still empty.
          for (const [k, v] of Object.entries(before)) if (next[k] === v) delete next[k];
          for (const [k, v] of Object.entries(answers)) if (next[k] == null) next[k] = v;
          return next;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isEvent, eventId, bookChildId, hasEventQuestions]);

  // The server refused the answers against the event's LIVE form (the organiser changed it since this page
  // took its copy): redraw the questions from the ones it sent back so the parent can answer what it asks.
  function applyLiveQuestions(e: unknown) {
    if (!(e instanceof ApiError) || e.status !== 422) return;
    const live = (e.body as { questions?: EventQuestion[] } | null)?.questions;
    if (!Array.isArray(live)) return;
    setEventInfo((prev) => (prev ? { ...prev, form_questions: live } : prev));
    setFormAnswers((prev) => pruneAnswers(live, prev));
  }
  // Flag (not block outright) when the selected child falls outside the
  // class's stated age range — parents sometimes book ahead for a sibling or
  // a class that's a deliberate stretch, so this is a confirm-to-override
  // warning rather than a hard wall.
  const childAgeMonths = bookChild ? ageInMonths(bookChild.date_of_birth) : null;
  const childAgeMismatch =
    !!activity &&
    childAgeMonths != null &&
    (childAgeMonths < activity.age_min_months || childAgeMonths > activity.age_max_months);
  // Siblings added to a term enrolment: only children inside the age range can be ticked.
  const siblingFits = (dob: string) => {
    if (!activity) return false;
    const m = ageInMonths(dob);
    return m >= activity.age_min_months && m <= activity.age_max_months;
  };
  const termSiblings = termMode ? kids.filter((k) => k.id !== bookChildId && siblingIds.includes(k.id) && siblingFits(k.date_of_birth)) : [];
  // What each sibling pays: the term price less the vendor's sibling discount
  // (the same rounding as enrol_in_term).
  const siblingPrice =
    quote && liveTerm ? Math.round((quote.payNow * 100 * (100 - liveTerm.siblingDiscountPct)) / 100) / 100 : null;
  const termTotal = quote ? quote.payNow + (siblingPrice ?? 0) * termSiblings.length : null;
  const selectedTicketType = isEvent ? ticketTypes.find((t) => t.id === ticketTypeId) ?? null : null;
  // Inclusive of Wix's own service fee where it applies (fee_rate_percent is
  // discovered once per ticket type by lib/wix/events-sync.ts and cached —
  // see ticketPriceWithFeeCents there) so this matches the real charge
  // instead of understating it; the actual amount is still always
  // recomputed server-side from a live Wix reservation
  // (computeWixCheckoutTotal in lib/wix/client.ts) at checkout time.
  const ticketPriceCents = (t: EventTicketType) =>
    t.fee_type === "FEE_ADDED_AT_CHECKOUT" && t.fee_rate_percent != null
      // Byte-for-byte the server's addTicketFeeCents (lib/wix/client.ts) — the
      // `price * (1 + rate/100)` form drifts by a floating-point ULP
      // (3500 * 1.025 → 3587.4999999999995, rounds to 3587) and undercut the
      // real Stripe charge by a cent.
      ? Math.round(t.price_cents + (t.price_cents * t.fee_rate_percent) / 100)
      : t.price_cents;
  /* A session can carry its own price, so the same class at two venues can
     cost different amounts (migration 00074). Session first, activity as the
     fallback — the same resolution the booking trigger and the checkout route
     use, so all three agree on what this booking costs. */
  const sessionPrice = selected?.price != null ? Number(selected.price) : null;

  /* Where this booking actually happens: the activity's own address, then the
     provider's. The last mirrors search_activities' coalesce(a.address,
     p.address), so an activity that deliberately carries no address of its
     own still shows its provider's here instead of a blank. Drives the
     on-page displays as well as the /booked redirect below. */
  const displayVenue =
    activity?.address ?? activity?.provider_contact?.address ?? null;
  /* QA 24/08: "I added a teacher and studio to an activity but it doesn't show
     anywhere on the parent side — it should show on the class option, booking
     confirmation screen and they should be able to see under bookings."
     Per-session, so it only reads once a slot is chosen. */
  const displayStaff = staffLabel(selected?.teacher_name, selected?.studio) || null;
  const classPrice = isEvent
    ? selectedTicketType != null ? ticketPriceCents(selectedTicketType) / 100 : null
    : sessionPrice != null ? sessionPrice
    : activity?.price != null ? Number(activity.price) : null;
  const trialPrice = (activity?.trial_price_cents ?? 0) / 100;
  const price = bookingTrial ? trialPrice : classPrice;
  // A multi-day event: a single-day ticket is one per child per day; a package covers its days with one ticket
  // per child. (The server recomputes this from the same rule.)
  const daysPicked = isMultiDay ? pickedDays.filter((d) => daySessions.some((x) => x.wix_day === d)) : [];
  const coversDays = isMultiDay && selectedTicketType ? ticketDaysCovered(selectedTicketType.name) : null;
  const ticketCount = isMultiDay && coversDays === 1 ? count * Math.max(daysPicked.length, 1) : count;
  const total = price != null ? price * ticketCount : null;
  // Add-ons apply to an ordinary native class paid per session (a term booking can't carry them). Wix events/classes and courses price
  // people their own way, and a pack purchase books through its own route: people are added after.
  // The vendor offers additional people on this class at all (switched on, with prices).
  const addonsOffered =
    addonOffers.length > 0 && activity?.allow_additional_people === true && !termFlow && !isEvent && !isCourse && !sessionId?.startsWith("wix:");
  // Shown only when paying for the class directly: an additional person is never part of a pack, so a
  // parent who defaults to a pack credit sees the explanation below instead of the pickers.
  const addonsAvailable = addonsOffered && payWith === "single";
  const addonPicks = addonsAvailable
    ? addonOffers
        .filter((o) => (addonQty[o.id] ?? 0) > 0)
        .map((o) => ({ addon_id: o.id, quantity: addonQty[o.id], names: Array.from({ length: addonQty[o.id] }, (_, i) => (addonNames[o.id]?.[i] ?? "").trim()), ages: Array.from({ length: addonQty[o.id] }, (_, i) => parseAge(addonAges[o.id]?.[i])) }))
    : [];
  // An add-on with an age range needs an age for every person...
  const addonAgeMissing = addonsAvailable && addonOffers.some((o) => missingAge(o, addonQty[o.id] ?? 0, addonAges[o.id]));
  // ...and an age outside the add-on's range blocks payment until the person is moved to the right add-on.
  const addonAgeMismatch = addonsAvailable && anyAgeMismatch(addonOffers, addonQty, addonAges);
  // Companion mode: free people included with each ticket. Works with every way of paying, including packs.
  // Not a whole-term enrolment, which has nowhere to keep them yet.
  const companionOn = activity?.companion_enabled === true && !termMode && !isEvent && !isCourse && !sessionId?.startsWith("wix:");
  const companionSlots = Math.max(1, Math.min(4, activity?.companion_count ?? 1));
  const companionType: CompanionType = activity?.companion_type === "child" ? "child" : "adult";
  const companions = companionOn ? buildCompanions(count, companionSlots, companionNames, companionAges) : [];
  const companionIssue = companionOn ? companionProblem(companionType, count, companionSlots, companionNames, companionAges) : null;
  const addonTotal = addonPicks.reduce((sum, p) => sum + (addonOffers.find((o) => o.id === p.addon_id)?.price_cents ?? 0) * p.quantity, 0) / 100;
  /* "Best value" used to mean "cheaper per class than paying single-class
     price" — which tags *every* pack that clears that (usually low) bar, not
     the actual best one. A 5-session pack at $50/class and a 10-session pack
     at $45/class both read as "Best value" even though the 10-session is
     strictly better (QA). Only the pack(s) at the lowest per-class price
     among what's actually on offer get the auto badge now; ties (as in the
     screenshot — two packs at the same $50/class) still both show it,
     honestly, rather than picking one arbitrarily.
     A vendor can also pick this themselves per pack (packages.best_value,
     migration 00164) — e.g. to promote a mid-tier pack the maths wouldn't
     otherwise pick. Any manual pick for this provider wins outright and the
     auto-computed one steps aside entirely, so a vendor who marks one pack
     doesn't also see the "cheapest" one highlighted for a reason they never
     asked for. A provider who's never touched the new checkbox keeps
     today's auto behaviour unchanged. */
  /* Sessions can carry their own price (migration 00074), so the price on
     this page can shift as the parent picks a different date or time. Flag it
     up front, but only for classes that actually have that variation — no
     point warning about a class that always costs the same. */
  const slotDetailsVary =
    !isEvent &&
    sessions.length > 1 &&
    new Set(sessions.map((s) => (s.price == null ? "_" : String(s.price)))).size > 1;
  useEffect(() => {
    if (!isMultiDay || !coversDays || coversDays < 2) return;
    // A 5-day package for a 5-day event: nothing to choose.
    if (coversDays === daySessions.length) setPickedDays(daySessions.map((x) => x.wix_day as string));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMultiDay, coversDays, daySessions.length]);
  const ticketQuantityCap = selectedTicketType?.limit_per_checkout && selectedTicketType.limit_per_checkout > 0
    ? Math.min(selectedTicketType.limit_per_checkout, 20)
    : 6;
  // The vendor's own limits on tickets per booking (00266), for ordinary classes only: a Wix event or
  // course has its own ticket and place rules.
  const vendorMinTickets = !isEvent && !isCourse ? activity?.min_tickets_per_booking ?? 1 : 1;
  const vendorMaxTickets = !isEvent && !isCourse ? activity?.max_tickets_per_booking ?? null : null;
  const maxChildrenBase = isRsvpEvent
    ? eventInfo?.rsvp_allows_guests ? 6 : 1
    : isEvent ? (isMultiDay && selectedTicketType?.is_free ? 1 : ticketQuantityCap) : isCourse && courseSpots != null ? Math.max(1, Math.min(6, courseSpots)) : 6;
  const maxChildren = vendorMaxTickets != null ? Math.min(maxChildrenBase, vendorMaxTickets) : maxChildrenBase;
  const minChildren = Math.max(1, vendorMinTickets);
  // Spots can drop while the page is open (the slots list refreshes) — never
  // leave the party larger than what's left, nor smaller than the vendor's minimum.
  useEffect(() => { setCount((c) => Math.max(minChildren, Math.min(c, maxChildren))); }, [maxChildren, minChildren]);

  /** Login URL that returns to this exact booking: same activity, the chosen
   *  slot and party size (the picker state lives only in memory otherwise).
   *  Everything typed so far is parked in a one-shot draft for the way back. */
  function loginHref() {
    saveBookingDraft({
      slug: getParam("slug") ?? "",
      guestNames, medicalNote, infoResponse, infoResponse2, acceptedPolicies, payWith, pickedDays,
      eventId, ticketTypeId, formAnswers,
    });
    const q = new URLSearchParams(window.location.search);
    if (sessionId) q.set("session", sessionId);
    if (count > 1) q.set("count", String(count));
    return `/login?next=${encodeURIComponent(`${routePath()}?${q.toString()}`)}`;
  }

  async function pay() {
    setErr(null);
    if (!auth) {
      goTo(loginHref());
      return;
    }
    if (!sessionId) {
      setErr(isEvent || isCourse ? "This isn't ready to book yet — try again shortly." : "Please choose a date and time first.");
      return;
    }
    // Every booking belongs to a child. An empty list before the profile fetch
    // has answered only means "not loaded yet" — posting then stored the
    // booking with no child. A make-up token carries its own child.
    if (!bookChildId) {
      setErr(dataResolved ? "Add your child's profile before booking." : "Still loading your profile — try again in a moment.");
      return;
    }
    // The event's own questions (from the vendor's Wix form): every mandatory one answered.
    if (isEvent && eventInfo) {
      const unanswered = eventInfo.form_questions.find((q) => {
        if (!q.mandatory) return false;
        const a = formAnswers[q.name];
        return a == null || (Array.isArray(a) ? a.length === 0 : !a.trim());
      });
      if (unanswered) {
        setErr(`Please answer “${unanswered.label || unanswered.name}”.`);
        return;
      }
    }
    if (isMultiDay) {
      if (daysPicked.length === 0) {
        setErr("Please choose which days you're booking.");
        return;
      }
      if (coversDays && coversDays > 1 && daysPicked.length !== coversDays) {
        setErr(`${selectedTicketType?.name ?? "This ticket"} covers ${coversDays} days — please choose exactly ${coversDays}.`);
        return;
      }
    }
    if (isEvent && !isRsvpEvent && !ticketTypeId) {
      setErr("Please choose a ticket type first.");
      return;
    }
    // No BabyBrain waitlist for Wix Events / COURSEs (00107) — a stale click
    // on a sold-out event (or a sold-out ticket type within one) stops here
    // rather than 409-ing against Wix.
    if (eventBlockedMessage) {
      setErr(eventBlockedMessage);
      return;
    }
    if (soldOut || (isEvent && !isRsvpEvent && selectedTicketType?.sold_out)) {
      setErr(isEvent ? "This ticket is sold out." : "This course is currently full.");
      return;
    }
    // A ticketed Wix event has no free/comp path — the isEvent branch below
    // would ignore the token and send the parent to Stripe at full price
    // (which reads as a charge under a "this class is on the house" banner).
    // Block it with a clear message until event redemption actually exists.
    if (isEvent && redeemToken) {
      setErr("Make-up tokens can't be used for ticketed events yet. Contact the provider to arrange your place.");
      return;
    }
    // An unpaid monthly invoice blocks every new booking in this class, whichever way this one would be paid.
    if (monthlyOffered && monthly.overdue) {
      setErr(`You have an overdue payment for ${activity?.title ?? "this class"}. Pay it from your account before booking more sessions.`);
      return;
    }
    if (monthlyBilled) {
      if (redeemToken) {
        setErr("Make-up tokens can't be used while you're on monthly billing for this class.");
        return;
      }
      if (!monthly.resolved) {
        setErr("Still checking your enrolment — try again in a moment.");
        return;
      }
      if (!monthly.enrolment && !monthlyAgree) {
        setErr("Please tick the box to confirm how monthly billing works.");
        return;
      }
    }
    setBusy(true);
    let companionsFailed = false;
    let status: string | null = null;
    // Seats from a multi-child party that didn't fit and stayed on the
    // waitlist (00136) — shown on /booked alongside a non-'waitlisted'
    // status instead of the whole party reading as waitlisted.
    let wl = 0;
    if (isEvent) {
      // Wix Event ticket: a real reservation is made against Wix's own
      // inventory server-side (the authoritative availability check — there's
      // no local capacity to double-check against, see
      // app/api/wix/events/checkout). Free tickets confirm synchronously;
      // paid ones hand off to Stripe same as every other paid path here, and
      // the real Wix order isn't created until that payment is confirmed
      // (lib/wix/finalize-event-checkout.ts).
      const eventBody = {
        // The picked date's own Wix event (a series has one per date).
        eventId,
        ticketTypeId,
        quantity: count,
        childId: bookChildId,
        ...(Object.keys(formAnswers).length ? { formAnswers } : {}),
        ...(isMultiDay ? { days: daysPicked } : {}),
        // The event form reuses the class booking form's "Provider terms"
        // section — the disclosure, the ticked waivers and the answer to the
        // vendor's info request all need to survive the trip to the roster.
        ...(medicalNote.trim() ? { medicalDisclosure: medicalNote.trim() } : {}),
        ...(acceptedPolicies.length ? { policiesAccepted: acceptedPolicies } : {}),
        ...(infoAnswer ? { infoResponse: infoAnswer } : {}),
      };
      if (isRsvpEvent) {
        // RSVP-type event: no tickets or payment — the RSVP is made on Wix and recorded here at once.
        try {
          const data = await apiPost<{ status: string }>("/api/wix/events/register", {
            eventId,
            childId: bookChildId,
            count,
            guestNames: guestNames.slice(0, Math.max(0, count - 1)),
            ...(Object.keys(formAnswers).length ? { formAnswers } : {}),
            ...(medicalNote.trim() ? { medicalDisclosure: medicalNote.trim() } : {}),
            ...(acceptedPolicies.length ? { policiesAccepted: acceptedPolicies } : {}),
            ...(infoAnswer ? { infoResponse: infoAnswer } : {}),
          });
          status = data.status;
        } catch (e) {
          setBusy(false);
          console.error(e);
          applyLiveQuestions(e);
          setErr(e instanceof Error && e.message && !/failed to fetch/i.test(e.message) ? e.message : "Could not RSVP — please try again.");
          return;
        }
        setBusy(false);
      } else if (selectedTicketType?.is_free) {
        try {
          const data = await apiPost<{ status: string }>("/api/wix/events/rsvp", eventBody);
          status = data.status;
        } catch (e) {
          setBusy(false);
          console.error(e);
          // The server's reason is the useful one here: registration closed or paused, members only,
          // a question still to answer (see app/api/wix/events/rsvp + lib/wix/event-eligibility).
          applyLiveQuestions(e);
          setErr(e instanceof Error && e.message && !/failed to fetch/i.test(e.message) ? e.message : "Could not reserve this ticket — please try again.");
          return;
        }
        setBusy(false);
      } else {
        try {
          const { url } = await apiPost<{ url?: string }>("/api/wix/events/checkout", eventBody);
          if (url) {
            window.location.href = url;
            return;
          }
        } catch (e) {
          setBusy(false);
          console.error(e);
          applyLiveQuestions(e);
          setErr(e instanceof Error && e.message && !/failed to fetch/i.test(e.message) ? e.message : "Could not start payment — please try again.");
          return;
        }
        setBusy(false);
        return;
      }
    } else if (sessionId.startsWith("wix:")) {
      // Wix-linked activity: the slot lives in Wix, not activity_sessions —
      // creating the booking there (and materializing the local session) is
      // handled server-side. Paid → hand off to Stripe Checkout same as a
      // native paid class; the real Wix reservation isn't made until the
      // webhook confirms payment (see /api/wix/bookings/checkout). Free
      // stays the direct, immediate booking it always was.
      const wixBody = {
        activityId: activity?.id,
        wixSlotId: sessionId,
        childId: bookChildId,
        policiesAccepted: acceptedPolicies,
        count,
        // Make-up credit pays first; the card pays whatever it does not cover (00276).
        ...(creditApplyCents > 0 ? { useCredit: true } : {}),
        // Names for the extra seats (00084); blank -> "Guest".
        ...(count > 1
          ? { guestNames: Array.from({ length: count - 1 }, (_, i) => (guestNames[i] ?? "").trim()) }
          : {}),
        ...(medicalNote.trim() ? { medicalDisclosure: medicalNote.trim() } : {}),
        // Required by the activity when info_request_enabled, and now
        // enforced server-side on both Wix endpoints — it used to be
        // collected on this page and then never sent, so the vendor's roster
        // showed the answer blank for every Wix-linked class.
        ...(infoAnswer ? { infoResponse: infoAnswer } : {}),
      };
      if (activity?.price != null && Number(activity.price) > 0) {
        try {
          const { url } = await apiPost<{ url?: string }>("/api/wix/bookings/checkout", wixBody);
          if (url) {
            window.location.href = url;
            return;
          }
        } catch (e) {
          setBusy(false);
          console.error(e);
          setErr("Could not start payment — please try again.");
          return;
        }
        setBusy(false);
        return;
      }
      try {
        const data = await apiPost<{ id: string; status: string; waitlistedCount?: number }>("/api/wix/bookings", wixBody);
        status = data.status;
        wl = data.waitlistedCount ?? 0;
      } catch (e) {
        setBusy(false);
        console.error(e);
        setErr("Could not create the booking — please try again.");
        return;
      }
      setBusy(false);
    } else {
      // book_party (00084) inserts one bookings row per seat under a shared
      // booking_group_id. It takes the party as far as the session fits
      // (00104): overflow seats land on the waitlist and it returns 'pending'
      // as long as at least one seat needs paying. Seat 1 is the chosen child;
      // the rest carry the optional guest names.
      const guests =
        count > 1 ? Array.from({ length: count - 1 }, (_, i) => (guestNames[i] ?? "").trim()) : [];
      // First booking in a monthly class: enrol first (the database refuses a booking without it).
      if (monthlyBilled && !monthly.enrolment && activity?.id) {
        try {
          await enrolMonthly(activity.id);
        } catch (e) {
          setBusy(false);
          setErr(cleanRpcErrorMessage(e as { message: string; code?: string | null }));
          return;
        }
      }
      const seat = {
        p_session_id: sessionId,
        p_child_id: bookChildId,
        // Enforced again by the `booking_policy_gate` trigger, so a booking
        // can never exist without the provider's required consents.
        p_policies: acceptedPolicies,
        ...(medicalNote.trim() ? { p_medical: medicalNote.trim() } : {}),
        // Whatever the vendor asked for on this activity. The insert trigger
        // rejects a blank one when the request is switched on.
        ...(infoAnswer ? { p_info: infoAnswer } : {}),
      };
      // The trial goes through its own function: it is the only thing that can make one (00298).
      const { data, error } = bookingTrial
        ? await termsDb.rpc("book_activity_trial", seat).single()
        : await supabase.rpc("book_party", { ...seat, p_guest_names: guests }).single();
      if (error || !data) {
        setBusy(false);
        setErr(error ? cleanRpcErrorMessage(error) : "Could not create the booking");
        return;
      }
      const { group_id: groupId, status: partyStatus, waitlisted_count: partyWaitlisted } =
        data as { group_id: string | null; status: string; waitlisted_count: number };
      // Companions (free, 00273) are saved against the seats just made, before any hand-off to Stripe,
      // so the vendor has them whether or not the payment page is reached.
      if (companions.length > 0 && !(await saveCompanionsFor({ groupId }))) {
        setBusy(false);
        setErr("Your booking was started, but we couldn't save the companion details. Please try again.");
        return;
      }
      // Paid class → hand off to Stripe Checkout; the route charges only the
      // seats that fit and the webhook confirms just those (and computes its
      // own leftover-waitlist count for the success page). Free class stays
      // direct. 'waitlisted' means nothing fit — no payment, straight to the
      // waitlist confirmation.
      if (price != null && price > 0 && partyStatus !== "waitlisted" && !monthlyBilled) {
        try {
          const { url } = await apiPost<{ url?: string }>("/api/bookings/checkout", {
            group_id: groupId,
            session_id: sessionId,
            ...(addonPicks.length ? { addons: addonPicks } : {}),
            // Make-up credit pays first; the card pays whatever it does not cover.
            ...(creditApplyCents > 0 ? { use_credit: true } : {}),
          });
          if (url) {
            window.location.href = url;
            return;
          }
        } catch (e) {
          setBusy(false);
          console.error(e);
          setErr("Could not start payment — please try again.");
          return;
        }
      }
      setBusy(false);
      status = partyStatus ?? "pending";
      wl = partyWaitlisted ?? 0;
    }
    // Add-ons on a booking that did not go through a card checkout (a free class, a make-up token):
    // charge just the add-ons now. A paid class took them in its own checkout above.
    let addonsFailed = false;
    if (!isEvent && !sessionId.startsWith("wix:") && status !== "waitlisted") {
      const outcome = await chargeAddonsAfterBooking();
      if (outcome === "redirected") return;
      addonsFailed = outcome === "failed";
    }
    const q = new URLSearchParams({
      title: activity?.title ?? "your class",
      slug: activity?.slug ?? "",
      // So the confirmation page can open the provider chat without the activity page.
      provider: activity?.provider_id ?? "",
      pname: activity?.provider_name ?? "",
      when: isCourse && courseRange ? courseRange : selected ? sgDateTime(selected.starts_at) : "",
      status: status ?? "pending",
      start: (isCourse ? courseStart : selected?.starts_at) ?? "",
      end: (isCourse ? courseEnd : selected?.ends_at) ?? "",
      // A session can sit at a different venue from its activity (00074), so
      // the address the parent is told to go to is the session's when it has one.
      venue: displayVenue ?? "",
      staff: displayStaff ?? "",
      ...(status !== "waitlisted" && wl > 0 ? { wl: String(wl) } : {}),
      // Nothing was charged: it goes on the monthly invoice (00268).
      ...(monthlyBilled ? { monthly: "1" } : {}),
      ...(addonsFailed ? { addons: "failed" } : {}),
      ...(companionsFailed ? { companions: "failed" } : {}),
    });
    // This path can have just redeemed a make-up token — don't leave the
    // Profile tab's cached token list showing it as still unredeemed.
    if (auth?.user?.id) cacheInvalidate(`profile:tokens:${auth.user.id}`);
    goTo(`/booked?${q.toString()}`);
  }

  /** Save the companions the parent entered against the booking just made (migration 00273).
   *  `groupId` targets a party made by book_party; otherwise the parent's newest booking on the session. */
  async function saveCompanionsFor(target: { groupId?: string | null; sessionKey?: string }): Promise<boolean> {
    if (companions.length === 0) return true;
    try {
      await apiPost("/api/bookings/companions", {
        ...(target.groupId ? { group_id: target.groupId } : { session_id: target.sessionKey ?? sessionId }),
        companions,
      });
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  }

  /** Charge the ticked add-ons for a booking that was just made without a card checkout (a free class,
   *  a make-up token, a pack credit). The booking is found by session: it is the parent's newest live
   *  booking on it. "redirected" means the browser is leaving for Stripe. */
  async function chargeAddonsAfterBooking(): Promise<"none" | "redirected" | "done" | "failed"> {
    if (addonPicks.length === 0) return "none";
    setBusy(true);
    try {
      const r = await apiPost<{ url?: string; done?: boolean }>("/api/bookings/addons/checkout", {
        session_id: sessionId,
        addons: addonPicks,
        ...(spendMakeUp && !monthlyBilled && (credit.byProvider[activity?.provider_id ?? ""]?.cents ?? 0) > 0 ? { use_credit: true } : {}),
      });
      if (r.url) {
        window.location.href = r.url;
        return "redirected";
      }
      setBusy(false);
      return "done";
    } catch (e) {
      console.error(e);
      setBusy(false);
      return "failed";
    }
  }

  async function payWithPackage() {
    if (!auth) { goTo(loginHref()); return; }
    if (!sessionId) { setErr("Please choose a date and time first."); return; }
    if (!packageCredit) return;
    // 1 child = 1 credit = 1 spot — count is how many are attending.
    if (packageCredit.remaining < count) {
      setErr(`This pack only has ${packageCredit.remaining} credit${packageCredit.remaining === 1 ? "" : "s"} left — not enough for ${count} tickets.`);
      return;
    }
    setBusy(true);
    let companionsFailed = false;
    let status: string;
    // Seats that didn't fit and landed on the waitlist while the rest of the
    // party got in on this same credit purchase (00136) — every credit is
    // still spent up front regardless, see redeem_package_credit.
    let wl = 0;
    let repeatBooked = 0;
    if (sessionId.startsWith("wix:")) {
      // Wix-linked activity: the slot lives in Wix, not activity_sessions —
      // redeem_package_credit expects a real session id, so this goes
      // through a route that creates the booking in Wix first (same as the
      // free-booking path) and only then redeems the credit.
      try {
        const data = await apiPost<{ status: string; waitlistedCount?: number }>("/api/wix/bookings/redeem-package", {
          activityId: activity?.id,
          wixSlotId: sessionId,
          packagePurchaseId: packageCredit.id,
          childId: bookChildId,
          policiesAccepted: acceptedPolicies,
          count,
          ...(count > 1
            ? { guestNames: Array.from({ length: count - 1 }, (_, i) => (guestNames[i] ?? "").trim()) }
            : {}),
          ...(medicalNote.trim() ? { medicalDisclosure: medicalNote.trim() } : {}),
          ...(infoAnswer ? { infoResponse: infoAnswer } : {}),
        });
        status = data.status;
        wl = data.waitlistedCount ?? 0;
      } catch (e) {
        setBusy(false);
        console.error(e);
        setErr("Could not redeem this credit — please try again.");
        return;
      }
    } else {
      const { data, error } = await supabase
        .rpc("redeem_package_credit", {
          p_purchase_id: packageCredit.id,
          p_session_id: sessionId,
          // Was hard-coded to null server-side, which is why a class booked with
          // a pack credit showed up as "Guest" on the vendor's roster.
          p_child_id: bookChildId,
          p_policies: acceptedPolicies,
          p_quantity: count,
          // Names for the extra seats (00084); blank -> "Guest".
          ...(count > 1
            ? { p_guest_names: Array.from({ length: count - 1 }, (_, i) => (guestNames[i] ?? "").trim()) }
            : {}),
          ...(medicalNote.trim() ? { p_medical: medicalNote.trim() } : {}),
          ...(infoAnswer ? { p_info: infoAnswer } : {}),
        })
        .single();
      if (error) { setBusy(false); setErr(cleanRpcErrorMessage(error)); return; }
      const redeemed = data as { status: string; waitlisted_count: number } | null;
      status = redeemed?.status ?? "confirmed";
      wl = redeemed?.waitlisted_count ?? 0;
      if (!(await saveCompanionsFor({}))) companionsFailed = true;
      // "Also book the next N weeks": the same booking on each later session, one credit per seat each,
      // stopping at the first refusal and saying how far it got.
      for (const extra of repeatCandidates.slice(0, repeatCount)) {
        const { data: more, error: moreErr } = await supabase
          .rpc("redeem_package_credit", {
            p_purchase_id: packageCredit.id,
            p_session_id: extra.id,
            p_child_id: bookChildId,
            p_policies: acceptedPolicies,
            p_quantity: count,
            ...(count > 1
              ? { p_guest_names: Array.from({ length: count - 1 }, (_, i) => (guestNames[i] ?? "").trim()) }
              : {}),
            ...(medicalNote.trim() ? { p_medical: medicalNote.trim() } : {}),
            ...(infoAnswer ? { p_info: infoAnswer } : {}),
          })
          .single();
        if (moreErr) {
          setBusy(false);
          if (auth?.user?.id) cacheInvalidate(`profile:packages:${auth.user.id}`);
          setErr(`${repeatBooked + 1} of ${repeatCount + 1} sessions booked. ${cleanRpcErrorMessage(moreErr)} Check My Bookings for what went through.`);
          return;
        }
        repeatBooked += 1;
        wl += (more as { waitlisted_count: number } | null)?.waitlisted_count ?? 0;
        if (!(await saveCompanionsFor({ sessionKey: extra.id }))) companionsFailed = true;
      }
    }
    setBusy(false);
    let addonsFailed = false;
    if (!sessionId.startsWith("wix:") && status !== "waitlisted") {
      const outcome = await chargeAddonsAfterBooking();
      if (outcome === "redirected") return;
      addonsFailed = outcome === "failed";
    }
    const q = new URLSearchParams({
      title: activity?.title ?? "your class",
      slug: activity?.slug ?? "",
      // So the confirmation page can open the provider chat without the activity page.
      provider: activity?.provider_id ?? "",
      pname: activity?.provider_name ?? "",
      when: (isCourse && courseRange ? courseRange : selected ? sgDateTime(selected.starts_at) : "") +
        (repeatBooked > 0 ? ` and ${repeatBooked} more ${repeatBooked === 1 ? "week" : "weeks"} at the same time` : ""),
      status,
      start: (isCourse ? courseStart : selected?.starts_at) ?? "",
      end: (isCourse ? courseEnd : selected?.ends_at) ?? "",
      // A session can sit at a different venue from its activity (00074), so
      // the address the parent is told to go to is the session's when it has one.
      venue: displayVenue ?? "",
      staff: displayStaff ?? "",
      ...(status !== "waitlisted" && wl > 0 ? { wl: String(wl) } : {}),
      ...(addonsFailed ? { addons: "failed" } : {}),
      ...(companionsFailed ? { companions: "failed" } : {}),
    });
    // Just spent a package credit — don't leave the Profile tab's cached
    // packages list showing the pre-redemption remaining count.
    if (auth?.user?.id) cacheInvalidate(`profile:packages:${auth.user.id}`);
    goTo(`/booked?${q.toString()}`);
  }

  /** Buy a multi-class pack, then come back here to book with a credit.
   *  `waitlistOk`: the parent has already seen and accepted PackWaitlistDialog for this pack. */
  async function buyPack(packageId: string, waitlistOk = false) {
    if (!auth) { goTo(loginHref()); return; }
    // Reachable only via checkout() now (the row's own button just selects
    // the pack), which already requires sessionId via the CTA's disabled
    // state — this guard is defense in case that call path ever changes.
    if (!sessionId) { setErr("Please choose a date and time first."); return; }
    // Buying a pack books the selected class too, so the same paperwork applies.
    const consent = consentProblem();
    if (consent) { setErr(consent); return; }
    if (addonAgeMismatch) {
      setErr("An extra person's age doesn't match the add-on you chose. Fix the age or pick the right add-on above.");
      return;
    }
    if (childAgeMismatch) {
      setErr(`${bookChild!.name} is ${formatChildAge(bookChild!.date_of_birth)}, outside this class's ${ageText} age range. Pick a different child, or a class suited to their age.`);
      return;
    }
    const pack = packs.find((p) => p.id === packageId);
    // 1 child = 1 credit = 1 spot — the pack must cover the whole party, or
    // buying it would leave some children unbooked with no way to tell
    // which. Same shape as payWithPackage()'s existing check.
    if (pack && pack.credits < count) {
      setErr(`This pack only has ${pack.credits} credit${pack.credits === 1 ? "" : "s"} — not enough for ${count} tickets. Reduce the number of tickets or pick a pack with more credits.`);
      return;
    }
    // The chosen session hasn't room for the whole party: the pack is still bought, but the places
    // that don't fit go on the waitlist (no credit used for them, 00197). Say so plainly and ask
    // for an OK before Stripe (client, 2026-10-21). `capacity` here is the places still free.
    const chosen = selectedForCredit();
    if (!waitlistOk && pack && chosen && chosen.capacity != null && chosen.capacity < count && !isEvent && !isCourse) {
      setPackWaitlist({
        packageId, packName: pack.name, credits: pack.credits, priceCents: pack.price_cents,
        free: Math.max(0, chosen.capacity), startsAt: chosen.starts_at,
      });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      // Passing the selected session/child/party means the webhook books
      // this class (for the whole party, spending one credit per seat) with
      // the pack's own credits, not just grants them — QA: "buy a package,
      // that class should also then be booked".
      const { url } = await apiPost<{ url?: string }>("/api/customer/stripe/package", {
        package_id: packageId,
        activity_session_id: sessionId,
        ...(bookChildId ? { child_id: bookChildId } : {}),
        quantity: count,
        ...(count > 1
          ? { guest_names: Array.from({ length: count - 1 }, (_, i) => (guestNames[i] ?? "").trim()) }
          : {}),
        policies_accepted: acceptedPolicies,
        ...(companions.length ? { companions } : {}),
        ...(medicalNote.trim() ? { medical_disclosure: medicalNote.trim() } : {}),
        ...(infoAnswer ? { info_response: infoAnswer } : {}),
        ...(creditApplyCents > 0 ? { use_credit: true } : {}),
        ...(repeatCount > 0 ? { more_session_ids: repeatCandidates.slice(0, repeatCount).map((s) => s.id) } : {}),
      });
      if (url) window.location.href = url;
      else setErr("Could not start checkout — please try again.");
    } catch (e) {
      console.error(e);
      // Show the server's reason (e.g. "Bookings for this class are
      // closed.") — the same message the normal booking flow shows for the
      // same class.
      setErr(e instanceof Error && e.message ? cleanRpcErrorMessage(e.message) : "Could not start checkout — please try again.");
    } finally {
      setBusy(false);
    }
  }

  // In package mode, settle on a credit or the first pack as soon as one exists
  // (packs load after the page does), so the total and the Pay button are never
  // left showing the single-session price.
  useEffect(() => {
    if (!termEligible || bookMode !== "package" || payWith !== "single") return;
    const next = packageCredit ? "credit" : packs[0] ? `pack:${packs[0].id}` : null;
    if (next) setPayWith(next);
  }, [termEligible, bookMode, payWith, packageCredit, packs]);

  const requiredPolicies = policies.filter((p) => p.required);
  const missingPolicies = requiredPolicies.filter((p) => !acceptedPolicies.includes(p.id));
  const needsMedical = Boolean(activity?.requires_medical_disclosure);

  /* The vendor's second question, if they set one (00252). */
  const secondPrompt = activity?.info_request_enabled ? activity.info_request_prompt_2?.trim() ?? "" : "";
  /** What is stored in bookings.info_response: the answer as typed, or with a
   *  second question, both answers, each under its question, so the vendor
   *  reads them in one place on the booking. */
  const infoAnswer = secondPrompt
    ? [
        [activity?.info_request_prompt?.trim() || "Extra information", infoResponse.trim()],
        [secondPrompt, infoResponse2.trim()],
      ]
        .filter(([, answer]) => answer)
        .map(([question, answer]) => `${question}\n${answer}`)
        .join("\n\n")
    : infoResponse.trim();

  /** Everything the provider insists on before this booking can go through. */
  function consentProblem(): string | null {
    if (missingPolicies.length) {
      return `Please read and accept ${missingPolicies.map((p) => `"${p.title}"`).join(", ")} before booking.`;
    }
    if (needsMedical && !medicalNote.trim()) {
      return "This provider asks for a medical and health disclosure before the class — add it above (write \u201cnone\u201d if there is nothing to declare).";
    }
    if (activity?.info_request_enabled && !infoResponse.trim()) {
      return activity.info_request_prompt?.trim()
        ? `This provider needs an answer to: \u201c${activity.info_request_prompt.trim()}\u201d`
        : "This provider asks for some extra information before the class — add it above.";
    }
    if (secondPrompt && !infoResponse2.trim()) {
      return `This provider needs an answer to: “${secondPrompt}”`;
    }
    return null;
  }

  // Greys the Pay button out as a hint that something's still missing —
  // it stays tappable in that state (see the button below) so a tap
  // explains exactly what, rather than silently doing nothing.
  const bookingIncomplete = (termMode
    ? consentProblem() != null || (flexTerm && !flexReady)
    : !sessionId || (isMultiDay && daysPicked.length === 0) || consentProblem() != null || trialSessionUsed) || addonAgeMissing || addonAgeMismatch || companionIssue != null;

  /** Status of this child's existing booking on the chosen session, if any. */
  const existingBookingStatus = sessionId ? existingBookings.get(`${sessionId}:${bookChildId ?? ""}`) : undefined;
  /** True when this child already holds a live booking on the chosen session. */
  const alreadyBooked = existingBookingStatus != null;
  /** True when that existing booking never got past Stripe — not a real
   *  duplicate, just an abandoned checkout attempt. */
  const alreadyBookedPending = existingBookingStatus === "pending";

  /** Picking how to book (term / trial / single / package). A package booking
   *  is a single-class flow that can only be paid with credits or a pack. */
  function chooseMode(m: BookMode) {
    if (m === "package") {
      setPayWith(packageCredit ? "credit" : packs[0] ? `pack:${packs[0].id}` : "single");
    } else if (bookMode === "package") {
      setPayWith("single");
    }
    // Other dates and the term's dates are different sessions: drop the one picked in the other list.
    if ((m === "dates") !== (bookMode === "dates")) {
      setSessionId(null);
      setDateKey(null);
    }
    setBookMode(m);
  }

  // Trial, single or package on a term: one of the term's groups, then one of
  // its dates. Only sessions the page has loaded (with their spots) and that
  // are still to come can be picked.
  const loadedIds = new Set(sessions.map((s) => s.id));
  // Each mode lists only the groups that offer it (00275).
  const modeSlots = (liveTerm?.slots ?? []).filter((s) =>
    bookMode === "single" ? s.offers.single : bookMode === "trial" ? s.offers.trial : bookMode === "package" ? s.offers.package : s.offers.term);
  const oneOffGroups = modeSlots.map((s) => {
    const open = s.dates
      .map((d, i) => ({ d, id: s.sessionIds[i] }))
      .filter((x) => loadedIds.has(x.id) && Date.parse(x.d) > Date.now());
    return {
      key: s.key,
      label: s.label,
      venue: s.venue,
      dates: open.map((x) => x.d),
      // Places still free, so a full date shows it joins the waitlist (00259).
      spots: open.map((x) => spotsBySession.get(x.id) ?? null),
    };
  });
  const oneOffSlot = modeSlots[Math.min(termSlotIdx, modeSlots.length - 1)];
  const oneOffOpen = oneOffGroups[Math.min(termSlotIdx, oneOffGroups.length - 1)]?.dates ?? [];
  const oneOffPicked = sessions.find((s) => s.id === sessionId)?.starts_at ?? null;
  function pickOneOff(iso: string) {
    const i = oneOffSlot?.dates.indexOf(iso) ?? -1;
    const id = i >= 0 ? oneOffSlot!.sessionIds[i] : null;
    if (!id) return;
    setDateKey(sgDay(iso));
    setSessionId(id);
  }
  // Keep the picked session inside the chosen group (first open date otherwise).
  const firstOpen = oneOffOpen[0] ?? null;
  const pickedOpen = !!oneOffPicked && oneOffOpen.includes(oneOffPicked) && !!oneOffSlot?.sessionIds.includes(sessionId ?? "");
  useEffect(() => {
    if (termFlow && !termMode && !pickedOpen && firstOpen) pickOneOff(firstOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termFlow, termMode, pickedOpen, firstOpen]);

  // Sheet 15 Dec, row 118: the vendor's own dates outside the term are single sessions too. Where the term
  // also sells single sessions, "Single session" lists both in one picker: the term's groups, then an
  // "Other dates" group, each date at its own price. A term date books as a term single ('single'); an
  // other date books like any ordinary class ('dates').
  const singleCardShown = termOffer.single && !(termOffer.trial && termOffer.trialUsed < termOffer.trialLimit);
  const mergedSingles = termEligible && singleCardShown && otherOpen.length > 0 && (bookMode === "single" || bookMode === "dates");
  // In 'dates' mode oneOffGroups is empty (modeSlots follows bookMode), so the term's single groups are
  // rebuilt here for the picker.
  const singleGroups: PickerGroup[] =
    bookMode === "single"
      ? oneOffGroups
      : (liveTerm?.slots ?? []).filter((x) => x.offers.single).map((x) => ({
          key: x.key,
          label: x.label,
          venue: x.venue,
          // `sessions` holds only the other dates in this mode, so the term's dates are checked against all of them.
          dates: x.dates.filter((d, i) => Date.parse(d) > Date.now() && everySession.some((e) => e.id === x.sessionIds[i])),
        }));
  const otherNote = (x: ActivitySession) => {
    const p = x.price == null ? null : Number(x.price);
    const money = p == null ? null : p === 0 ? "Free" : `$${p}`;
    return [x.is_trial ? "Trial" : null, money].filter(Boolean).join(" · ") || null;
  };
  const mergedGroups: PickerGroup[] = [
    ...singleGroups,
    {
      key: "other-dates",
      label: "Other dates",
      hint: `${otherOpen.length} ${otherOpen.length === 1 ? "date" : "dates"} outside the term, each at its own price`,
      dates: otherOpen.map((x) => x.starts_at),
      spots: otherOpen.map((x) => x.capacity ?? null),
      notes: otherOpen.map(otherNote),
    },
  ];
  function pickMergedGroup(i: number) {
    if (i >= singleGroups.length) {
      if (bookMode !== "dates") chooseMode("dates");
      const first = otherOpen[0];
      if (first) { setDateKey(sgDay(first.starts_at)); setSessionId(first.id); }
      return;
    }
    if (bookMode !== "single") chooseMode("single");
    setTermSlotIdx(i);
  }
  function pickMergedDate(iso: string) {
    if (bookMode === "dates") {
      const x = otherOpen.find((o) => o.starts_at === iso);
      if (x) { setDateKey(sgDay(x.starts_at)); setSessionId(x.id); }
      return;
    }
    pickOneOff(iso);
  }
  // A "spot is available" link for a term session (/book?…&session=…&mode=…,
  // 00259): open the term and group that session belongs to, then the session.
  // Declared after the effect above so, on the render both run, this one wins.
  const wantTermResolved = useRef(false);
  useEffect(() => {
    if (wantTermResolved.current || !wantSessionId || !termEligible) return;
    const want = sessions.find((x) => x.id === wantSessionId);
    if (!want) return;
    for (const t of liveTerms) {
      const i = t.slots.findIndex((sl) => sl.sessionIds.includes(wantSessionId));
      if (i < 0) continue;
      wantTermResolved.current = true;
      setTermId(t.id);
      setTermSlotIdx(i);
      if (bookingOpen(want.starts_at, want.booking_cutoff_minutes ?? activity?.booking_cutoff_minutes)) {
        setDateKey(sgDay(want.starts_at));
        setSessionId(want.id);
      }
      return;
    }
    // One of the activity's ordinary sessions (the activity page's "One-off sessions"): open Other dates on it.
    if (otherSessions.some((x) => x.id === wantSessionId)) {
      wantTermResolved.current = true;
      setBookMode("dates");
      if (bookingOpen(want.starts_at, want.booking_cutoff_minutes ?? activity?.booking_cutoff_minutes)) {
        setDateKey(sgDay(want.starts_at));
        setSessionId(want.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantSessionId, termEligible, liveTerms, sessions, otherSessions]);
  // "A place is free" for a whole term (00260) links to its group and child:
  // /book?…&term_slot=…&mode=term&child=….
  const wantTermSlot = getParam("term_slot");
  const wantSlotResolved = useRef(false);
  useEffect(() => {
    if (wantSlotResolved.current || !wantTermSlot || !termEligible) return;
    for (const t of liveTerms) {
      const i = t.slots.findIndex((sl) => sl.id === wantTermSlot);
      if (i < 0) continue;
      wantSlotResolved.current = true;
      setTermId(t.id);
      setTermSlotIdx(i);
      return;
    }
  }, [wantTermSlot, termEligible, liveTerms]);
  // "Places are free" for a pair (00264): /book?…&term_slots=a,b&mode=term.
  const wantTermSlots = getParam("term_slots");
  const wantSlotsResolved = useRef(false);
  useEffect(() => {
    if (wantSlotsResolved.current || !wantTermSlots || !termEligible) return;
    const ids = wantTermSlots.split(",").filter(Boolean);
    for (const t of liveTerms) {
      const picks: Record<string, string> = {};
      for (const id of ids) {
        const sl = t.slots.find((x) => x.id === id);
        if (sl) picks[sl.groupId] = id;
      }
      if (Object.keys(picks).length !== ids.length) continue;
      wantSlotsResolved.current = true;
      setTermId(t.id);
      setTermPicks(picks);
      return;
    }
  }, [wantTermSlots, termEligible, liveTerms]);
  const wantChildResolved = useRef(false);
  useEffect(() => {
    const want = getParam("child");
    if (wantChildResolved.current || !want || !kids.some((k) => k.id === want)) return;
    wantChildResolved.current = true;
    setChildId(want);
  }, [kids]);

  // Packs closed at this activity while the parent sat on "Use a package".
  useEffect(() => {
    if (!packagesOpen && bookMode === "package") { setBookMode("term"); setPayWith("single"); }
  }, [packagesOpen, bookMode]);

  // A pack picked on the activity page of a term that doesn't take packs: it can only be spent on the
  // vendor's dates outside the term, so open those (sheet 11 Dec row 103). Once, and not over a picked date.
  const packToDates = useRef(false);
  useEffect(() => {
    if (packToDates.current || !wantPackId || wantSessionId || !termEligible || packagesOpen) return;
    if (bookMode !== "term" || otherSessions.length === 0) return;
    packToDates.current = true;
    setBookMode("dates");
  }, [wantPackId, wantSessionId, termEligible, packagesOpen, bookMode, otherSessions.length]);

  // A mode the term doesn't offer (or this child's trials are used up): back to
  // the whole term. A trial that's gone becomes a single session where singles
  // are on, e.g. a trial waiter who used their trial elsewhere while waiting.
  useEffect(() => {
    if (!termFlow) return;
    const o = termOffer;
    // A waitlist link can open on single or trial before this child's trial
    // count has loaded; judge it once it has.
    if (o.trial && auth && !trialState && (bookMode === "single" || bookMode === "trial")) return;
    const trialLeft = o.trial && o.trialUsed < o.trialLimit;
    const gone =
      (bookMode === "term" && !o.term) ||
      (bookMode === "single" && (!o.single || (o.trial && o.trialUsed < o.trialLimit))) ||
      (bookMode === "trial" && (!o.trial || o.trialUsed >= o.trialLimit)) ||
      (bookMode === "package" && !o.packages && packInfoReady) ||
      // "Other dates" with none left (e.g. a stale &mode=dates link), once the sessions have loaded.
      (bookMode === "dates" && !sessionsLoading);
    // Back to the whole term; when no group offers it (00275), to whatever is offered instead.
    if (gone) chooseMode(bookMode === "trial" && o.single ? "single" : o.term ? "term" : trialLeft ? "trial" : o.single ? "single" : o.packages ? "package" : "term");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termFlow, sessionsLoading, bookMode, termOffer.term, termOffer.trial, termOffer.single, termOffer.packages, termOffer.trialUsed, termOffer.trialLimit, trialState, auth, packInfoReady]);

  /** Same paperwork and age checks as a single booking; null when fine. */
  function termCheckProblem(): string | null {
    const consent = consentProblem();
    if (consent) return consent;
    if (childAgeMismatch) {
      return `${bookChild!.name} is ${formatChildAge(bookChild!.date_of_birth)}, outside this class's ${ageText} age range. Pick a different child, or a class suited to their age.`;
    }
    return null;
  }

  /** Hand a held term booking (enrolment, trial or single) to Stripe. The
   *  route prices it from the term, never from this page. */
  async function payTermGroup(groupId: string) {
    try {
      const { url } = await apiPost<{ url?: string }>("/api/terms/checkout", {
        group_id: groupId,
        // A whole term: use_credit = term credit from an earlier withdrawal, use_make_up = make-up tokens
        // for what that credit leaves. A trial or single: use_credit = make-up tokens (as before).
        ...((bookMode === "term" && termCredit && useCredit) || (termOneSeat && creditApplyCents > 0) ? { use_credit: true } : {}),
        ...(bookMode === "term" && creditApplyCents > 0 ? { use_make_up: true } : {}),
      });
      if (url) { window.location.href = url; return; }
      setBusy(false);
      setErr("Could not start payment — please try again.");
    } catch (e) {
      setBusy(false);
      setErr(e instanceof ApiError ? e.message : "Could not start payment — please try again.");
    }
  }

  /** Enrol the child in the chosen slot: enrol_in_term() holds a seat on every
   *  remaining session, then the parent pays for the lot. */
  async function enrolTerm() {
    setErr(null);
    if (!auth) { goTo(loginHref()); return; }
    if (flexTerm && !flexReady) { setErr("Pick one session from each group first."); return; }
    if (!termSlot || !quote) return;
    if (!quote.joinable) { setErr(quote.reason ?? "This term is not open for enrolment."); return; }
    const problem = termCheckProblem();
    if (problem) { setErr(problem); return; }
    if (termSlotFull) return joinTermWaitlist();
    setBusy(true);
    // A pair of slots (Flexible) or one slot (Simple); the same checkout either way.
    const slotIds = flexTerm ? flexSlots.map((s) => s!.id) : [termSlot.id];
    const enrolRpc = flexTerm ? "enrol_in_term_combo" : "enrol_in_term";
    const slotArg = flexTerm ? { p_slot_ids: slotIds } : { p_slot_id: termSlot.id };
    const { data, error } = await termsDb
      .rpc(enrolRpc, {
        ...slotArg,
        p_child_id: bookChildId,
        p_policies: acceptedPolicies,
        ...(medicalNote.trim() ? { p_medical: medicalNote.trim() } : {}),
        ...(infoResponse.trim() ? { p_info: infoResponse.trim() } : {}),
      })
      .single();
    if (error || !data) {
      setBusy(false);
      const msg = error ? cleanRpcErrorMessage(error) : "Could not enrol";
      // Filled up since the page loaded: offer the waitlist instead (00260).
      if (msg.includes("slot is full")) {
        if (flexTerm) {
          setErr("One of the sessions you picked has just filled up. Refresh the page to see which, then pick another or join the waitlist.");
        } else {
          setFilledSlots((s) => new Set(s).add(termSlot.id));
          setErr("This slot has just filled up. You can join its waitlist for free.");
        }
        return;
      }
      setErr(msg);
      return;
    }
    const groupId = (data as { group_id: string }).group_id;
    // Brothers and sisters join the same checkout (and get the sibling discount).
    for (const sib of termSiblings) {
      const { error: sibErr } = await termsDb
        .rpc(enrolRpc, {
          ...slotArg,
          p_child_id: sib.id,
          p_policies: acceptedPolicies,
          ...(medicalNote.trim() ? { p_medical: medicalNote.trim() } : {}),
          ...(infoResponse.trim() ? { p_info: infoResponse.trim() } : {}),
          p_group_id: groupId,
        })
        .single();
      if (sibErr) {
        setBusy(false);
        setErr(`Could not add ${sib.name}: ${cleanRpcErrorMessage(sibErr)}`);
        return;
      }
    }
    await payTermGroup(groupId);
  }

  /** The chosen group is full: the child (and any brothers and sisters picked)
   *  go on its waitlist, free (join_term_waitlist, 00260). */
  async function joinTermWaitlist() {
    if (!termSlot || !quote) return;
    setBusy(true);
    for (const id of [bookChildId, ...termSiblings.map((k) => k.id)]) {
      const { error } = await termsDb.rpc(flexTerm ? "join_term_combo_waitlist" : "join_term_waitlist", {
        ...(flexTerm ? { p_slot_ids: flexSlots.map((s) => s!.id) } : { p_slot_id: termSlot.id }),
        p_child_id: id,
        p_policies: acceptedPolicies,
        ...(medicalNote.trim() ? { p_medical: medicalNote.trim() } : {}),
        ...(infoResponse.trim() ? { p_info: infoResponse.trim() } : {}),
      });
      if (error) {
        setBusy(false);
        const msg = cleanRpcErrorMessage(error);
        setErr(msg.includes("A place is free") || msg.includes("Enrol now")
          ? "A place has just come free. Refresh the page to enrol."
          : msg);
        return;
      }
    }
    setBusy(false);
    goTo(`/booked?${new URLSearchParams({
      title: `${activity?.title ?? "your class"} · ${liveTerm?.name ?? "Term"}`,
      slug: activity?.slug ?? "",
      provider: activity?.provider_id ?? "",
      pname: activity?.provider_name ?? "",
      when: `${termSlot.label}${quote.joining[0] ? ` · from ${sgDay(quote.joining[0])}` : ""}`,
      status: "waitlisted",
      term: "1",
      venue: displayVenue ?? "",
    }).toString()}`);
  }

  /** A trial or single session of a term (book_term_class), then payment. */
  async function bookTermClass(kind: "trial" | "single") {
    if (!auth) { goTo(loginHref()); return; }
    if (!sessionId) { setErr("Please choose a date first."); return; }
    setBusy(true);
    const { data, error } = await termsDb
      .rpc("book_term_class", {
        p_session_id: sessionId,
        p_kind: kind,
        p_child_id: bookChildId,
        p_policies: acceptedPolicies,
        ...(medicalNote.trim() ? { p_medical: medicalNote.trim() } : {}),
        ...(infoResponse.trim() ? { p_info: infoResponse.trim() } : {}),
      })
      .single();
    if (error || !data) {
      setBusy(false);
      setErr(error ? cleanRpcErrorMessage(error) : "Could not book this session");
      return;
    }
    const d = data as { group_id: string; status: string };
    // Companions (free, 00273) are saved against the seat just made, before any hand-off to Stripe.
    if (companions.length > 0 && !(await saveCompanionsFor({ groupId: d.group_id }))) {
      setBusy(false);
      setErr("Your booking was started, but we couldn't save the companion details. Please try again.");
      return;
    }
    if (d.status === "waitlisted") {
      // The session, or its single places, are full: the child is on that
      // session's waitlist, free (00259). Nothing to pay; same page as any waitlist.
      setBusy(false);
      goTo(`/booked?${new URLSearchParams({
        title: activity?.title ?? "your class",
        slug: activity?.slug ?? "",
        provider: activity?.provider_id ?? "",
        pname: activity?.provider_name ?? "",
        when: selected ? sgDateTime(selected.starts_at) : "",
        status: "waitlisted",
        start: selected?.starts_at ?? "",
        end: selected?.ends_at ?? "",
        venue: displayVenue ?? "",
        staff: displayStaff ?? "",
      }).toString()}`);
      return;
    }
    await payTermGroup(d.group_id);
  }

  /** Route the CTA to whichever option was picked in step 4. */
  function checkout() {
    setErr(null);
    // The button is always clickable (see its comment above) so this is the
    // first thing a Pay tap with nothing chosen yet actually hits.
    if (packageUnchosen) {
      setErr("Choose a package to continue.");
      return;
    }
    if (!sessionId) {
      setErr(isEvent || isCourse ? "This isn't ready to book yet — try again shortly." : "Please choose a date and time first.");
      return;
    }
    if (trialSessionUsed) {
      setErr(`${bookChild?.name ?? "This child"} has already had their trial with ${providerLabel}. ${bookingTrial ? "Book this as a single session instead." : "Pick another date."}`);
      return;
    }
    const consent = consentProblem();
    if (consent) {
      setErr(consent);
      return;
    }
    if (companionIssue) {
      setErr(companionIssue);
      return;
    }
    if (addonAgeMissing) {
      setErr("Enter an age for each extra person so the provider knows who is coming.");
      return;
    }
    if (childAgeMismatch) {
      setErr(`${bookChild!.name} is ${formatChildAge(bookChild!.date_of_birth)}, outside this class's ${ageText} age range. Pick a different child, or a class suited to their age.`);
      return;
    }

    const go = () => {
      if (redeemToken && !termFlow) return pay();
      // A Wix Event is always bought as a ticket through Wix — package
      // credits and pack purchases don't apply, and redeem_package_credit
      // 400s on an event occurrence. Guard here too in case payWith is stale.
      if (packagesNotOffered) return pay();
      // A trial or single session of a term goes through the term, at its price.
      if (termEligible && (bookMode === "trial" || bookMode === "single")) return bookTermClass(bookMode);
      if (payWith === "credit") return payWithPackage();
      if (payWith.startsWith("pack:")) return buyPack(payWith.slice(5));
      return pay();
    };

    /* Booking the same child on the same session twice is deliberately still
       allowed — a parent may want a second slot for a friend — so this asks
       rather than blocks. QA 18/08. */
    if (alreadyBooked) {
      setDupPrompt({
        childName: bookChild?.name ?? "This child",
        pending: alreadyBookedPending,
        proceed: () => { setDupPrompt(null); go(); },
      });
      return;
    }
    return go();
  }

  // Packs on sale here, or credits the parent already has: with neither there is no pack to choose.
  const packChoices = (packagesOpen || datesMode) && (packs.length > 0 || purchases.length > 0);
  const selectedPack = buyingPack;
  // A trial or single session of a term is charged at the term's own trial /
  // single price (by /api/terms/checkout), not the activity's.
  // The price of the group the family picked (00275), not one price for the whole term.
  const trialUnit = termEligible && liveTerm && bookMode === "trial" ? oneOffSlot?.trialPrice ?? liveTerm.trialPrice : null;
  const termSingleUnit = termEligible && liveTerm && bookMode === "single" ? oneOffSlot?.singlePrice ?? liveTerm.singlePrice : null;
  // Package mode with no pack or credit picked yet (none exist, or they have not
  // loaded): the single-session price must not stand in for it.
  const packageUnchosen = termEligible && bookMode === "package" && payWith === "single";
  const termOneOffUnit = trialUnit ?? termSingleUnit;
  const shownTotal = termOneOffUnit != null ? termOneOffUnit * ticketCount : total;
  // A trial or single date with no place left: booking it joins the waitlist.
  const termOneOffSpots = termOneOffUnit != null && sessionId ? spotsBySession.get(sessionId) : undefined;
  const termOneOffFull = termOneOffSpots != null && termOneOffSpots <= 0;
  // Make-up credit with this class's vendor: applies to a single session (native or Wix-linked), to a
  // pack purchase, and to a term: its trial / single sessions and a whole-term enrolment
  // (/api/terms/checkout). Not to a pack credit, a course, a ticketed event, a monthly-billed class,
  // or a free waitlist place.
  const creditApplicable = !isEvent && !isCourse && payWith !== "credit" && !termOneOffFull && !termSlotFull && !monthlyBilled && !oneChildTrial;
  const vendorCredit = creditApplicable && activity?.provider_id ? credit.byProvider[activity.provider_id] ?? null : null;
  // Tokens the parent has with this vendor while a pack credit is picked: they are not used (see the note
  // beside the booking button).
  const packedTokens = payWith === "credit" && activity?.provider_id ? credit.byProvider[activity.provider_id] ?? null : null;
  // A whole term: credit from an earlier withdrawal (00274) pays first, as the server applies it, and
  // make-up tokens pay what it leaves.
  const termTotalCents = termMode && termTotal != null ? Math.round(termTotal * 100) : 0;
  const termCreditApplyCents = termMode && termCredit && useCredit && !termSlotFull ? creditToApply(termTotalCents, termCredit.cents) : 0;
  const baseCents = termMode
    ? termTotalCents - termCreditApplyCents
    : selectedPack ? selectedPack.price_cents : Math.round(((shownTotal ?? 0) + addonTotal) * 100);
  const creditApplyCents = spendMakeUp && vendorCredit ? creditToApply(baseCents, vendorCredit.cents) : 0;
  const cardCents = Math.max(baseCents - creditApplyCents, 0);
  const payLabel = !auth
    ? "Log in to book"
    : packageUnchosen
      ? "Choose a package"
    : termOneOffFull
      ? "Join the waitlist (free)"
    : termSlotFull
      ? `Join the waitlist${termSiblings.length > 0 ? ` for ${termSiblings.length + 1} children` : ""} (free)`
    : termMode
      ? `Enrol ${termSiblings.length > 0 ? `${termSiblings.length + 1} children` : "for the term"}${
          termTotal == null ? ""
          : (termCreditApplyCents > 0 || creditApplyCents > 0) && cardCents === 0 ? " — paid with credit"
          : ` — $${(termCreditApplyCents > 0 || creditApplyCents > 0 ? cardCents / 100 : termTotal).toFixed(2).replace(/\.00$/, "")}`}`
    : isRsvpEvent
      ? "RSVP"
    : isEvent
      ? selectedTicketType?.is_free
        ? "Reserve free ticket"
        : total != null
          ? `Get ${ticketCount > 1 ? `${ticketCount} tickets` : "ticket"} — ${selectedTicketType?.currency ?? ""} ${total.toFixed(2)}`
          : "Get ticket"
      : monthlyBilled
        ? monthly.enrolment ? "Confirm booking" : "Enrol & book"
      : payWith === "credit"
        ? addonTotal > 0 ? `Confirm with a package credit and pay $${addonTotal.toFixed(2)} for extra people` : "Confirm with a package credit"
        : selectedPack
          ? creditApplyCents > 0 && cardCents === 0
            ? "Buy pack with make-up token"
            : `Buy pack — $${(cardCents / 100).toFixed(cardCents % 100 ? 2 : 0)}`
          : shownTotal != null && shownTotal > 0
            ? creditApplyCents > 0 && cardCents === 0
              ? "Confirm with make-up token"
              : creditApplyCents > 0
                ? `Pay $${(cardCents / 100).toFixed(2)}`
                : `Pay $${(shownTotal + addonTotal).toFixed(2)}`
              : addonTotal > 0
                ? `Confirm booking and pay $${addonTotal.toFixed(2)} for extra people`
                : "Confirm booking";
  // What the summary sidebar and the "Total amount" block actually show —
  // must track payLabel's own amount, not always the single-class price.
  // Buying a pack used to bypass this page entirely (a separate "Buy pack"
  // button, own immediate purchase), so nothing here ever needed to reflect
  // a pack's price; now that it goes through this same CTA, showing the
  // single-class total while the button says "Buy pack — $500" read as a
  // straight contradiction (QA).
  // Joining a waitlist costs nothing now (00259/00260).
  const displayTotal = termSlotFull || termOneOffFull
    ? 0
    : termMode
    ? termTotal
    : packageUnchosen
      ? null
    : payWith === "credit"
      ? addonTotal
      : selectedPack
        ? selectedPack.price_cents / 100
        : shownTotal != null
          ? shownTotal + addonTotal
          : addonTotal > 0
            ? addonTotal
            : shownTotal;

  // Unlike the activity-detail page, booking needs sessions to pick a
  // default date/time immediately — wait for both phases, same as this
  // hook's old single-gate behavior, rather than flashing "no sessions" here.
  if (loading || sessionsLoading) {
    return (
      <PageShell active="/book">
        <BookingPageSkeleton />
      </PageShell>
    );
  }
  if (!activity) {
    return (
      <PageShell active="/book">
        <main className="mx-auto max-w-[1024px] px-6 py-16 text-center font-bold text-[#5a6690]">
          {/* Arrived to spend a make-up token on a class that is no longer bookable: send them back
              to the token, which lists the provider's other classes, not off to Explore without it. */}
          {redeemToken ? (
            <>This class is no longer open for booking. <a href={`/profile?tab=makeup&highlight=${encodeURIComponent(redeemToken)}`} className="text-baby-pink">Back to your make-up tokens →</a></>
          ) : (
            <>Session not found. <a href="/explore" className="text-baby-pink">Browse activities →</a></>
          )}
        </main>
      </PageShell>
    );
  }

  const ageText = formatAgeRange(activity.age_min_months, activity.age_max_months);

  return (
    <PageShell active="/book">
      <main className="mx-auto max-w-[1024px] px-6 py-7">
        <div className="mb-6 flex gap-3 text-sm font-bold"><a href="/">Home</a><span>›</span><a href="/explore">Activities</a><span>›</span><a href={`/activity?slug=${activity.slug}`}>{activity.title}</a><span>›</span><span className="text-baby-pink">Book</span></div>
        <section className="rounded-[18px] border border-[#EBE3E5] bg-white shadow-card">
          <header className="grid items-center gap-5 border-b border-[#F4EFF0] p-6 md:grid-cols-[90px_1fr_240px]">
            <span className="grid h-20 w-20 place-items-center rounded-full bg-baby-pink text-white"><Icon name="calendar" className="h-10 w-10" /></span>
            <div><h1 className="text-[34px] font-black">{isEvent ? "Get your tickets" : "Book your session"}</h1><p className="text-lg font-semibold">{isEvent ? "Pick how many tickets you need, then check out." : "Choose your preferred date, time & package."}</p></div>
            {/* The brand icon itself, rather than the confetti mascot crop that
                was lifted from the design mockup. */}
            <img src={`${import.meta.env.BASE_URL}assets/brand/logo-icon.png`} alt="" className="hidden h-24 object-contain md:block" />
          </header>
          <div className="grid gap-5 p-6 lg:grid-cols-[1fr_340px]">
            <section>
              <div className="grid gap-5 md:grid-cols-[245px_1fr]">
                <img src={heroImg.src} onError={heroImg.onError} alt={activity.title} width={245} height={208} decoding="async" className={`h-52 w-full rounded-[12px] bg-[#F3EDF0] object-contain${heroImg.isLogo ? " p-6" : ""}`} />
                <div>
                  <h2 className="text-xl font-black">{activity.title}</h2>
                  <p className="mt-2 font-semibold">{ageText}</p>
                  <div className="mt-5 space-y-3 font-semibold text-[#4a5685]">
                    {displayVenue && <p className="flex gap-2"><Icon name="pin" className="h-5 w-5 shrink-0 text-baby-lilac" /> {displayVenue}</p>}
                    {displayStaff && <p className="flex gap-2"><Icon name="user" className="h-5 w-5 shrink-0 text-baby-lilac" /> {displayStaff}</p>}
                    {activity.category_name && <p className="flex gap-2"><Icon name="music" className="h-5 w-5 text-baby-lilac" /> {[activity.category_name, activity.category_name_2].filter(Boolean).join(" · ")}</p>}
                    <p className="flex gap-2"><Icon name="star" className="h-5 w-5 text-baby-lilac" /> {activity.rating_count > 0 ? `${Number(activity.rating_avg).toFixed(1)} (${activity.rating_count} reviews)` : "New"}</p>
                  </div>
                </div>
              </div>

              {/* Term enrolment (00243), behind the terms flag (lib/termsPreview.ts). */}
              {termEligible && liveTerm && quote && (
                <div className="mt-6 space-y-6 border-t border-[#F4EFF0] pt-5">
                  <TermPicker
                    terms={liveTerms.map((t) => {
                      const dates = t.slots.flatMap((s) => s.dates).sort();
                      const counts = t.slots.map((s) => s.dates.length);
                      const early = earlyNow(t);
                      const prices = t.slots.map((s) => Math.max(0, s.price - (early?.off ?? 0)));
                      if (t.slotMode === "flexible") {
                        return { key: t.id, name: t.name, range: `${sgDay(dates[0])} to ${sgDay(dates[dates.length - 1])}`, ...flexibleOffering(t, (n) => `$${n}`) };
                      }
                      return {
                        key: t.id,
                        name: t.name,
                        sessions: Math.min(...counts) === Math.max(...counts) ? `${counts[0]} sessions` : `${Math.min(...counts)} to ${Math.max(...counts)} sessions`,
                        range: `${sgDay(dates[0])} to ${sgDay(dates[dates.length - 1])}`,
                        slots: t.slots.map((s) => ({ label: s.label, venue: s.venue })),
                        price: Math.min(...prices) === Math.max(...prices) ? `$${prices[0]}` : `From $${Math.min(...prices)}`,
                        priceNote: early ? `early price until ${earlyDateLabel(early.until)}` : undefined,
                      };
                    })}
                    selected={liveTerm.id}
                    onSelect={(id) => { setTermId(id); setTermSlotIdx(0); setTermPicks({}); }}
                  />
                  <BookModeChoice
                    termName={liveTerm.name}
                    quote={quote}
                    price={termUnitPrice}
                    trialPrice={liveTerm.allowTrial ? liveTerm.trialPrice : null}
                    mode={bookMode}
                    onModeChange={chooseMode}
                    offer={packagesOpen ? termOffer : { ...termOffer, packages: false }}
                    otherDates={otherDates}
                  />
                  {termMode && flexTerm && (
                    <TermComboPicker
                      termName={liveTerm.name}
                      childName={bookChild?.name ?? "your child"}
                      activityTitle={activity.title}
                      groups={liveTerm.groups.map((g) => ({
                        id: g.id,
                        name: g.name,
                        slots: liveTerm.slots
                          .filter((s) => s.groupId === g.id && s.offers.term)
                          .map((s) => ({
                            id: s.id, label: s.label, venue: s.venue, sessions: s.dates.length, spotsLeft: filledSlots.has(s.id) ? 0 : s.spotsLeft,
                            clashWith: liveTerm.slots.filter((o) => o.groupId !== g.id && liveSlotsClash(s, o)).map((o) => o.id),
                          })),
                      }))}
                      picks={termPicks}
                      onPick={(gid, sid) => setTermPicks((p) => {
                        // A pick in one group drops any pick in another group that runs at the same time.
                        const picked = liveTerm.slots.find((x) => x.id === sid);
                        const next = { ...p, [gid]: sid };
                        for (const [g2, id2] of Object.entries(p)) {
                          const other = liveTerm.slots.find((x) => x.id === id2);
                          if (g2 !== gid && picked && other && liveSlotsClash(picked, other)) delete next[g2];
                        }
                        return next;
                      })}
                      quote={quote}
                      minLeft={liveTerm.minLeft}
                      allowMidTerm={liveTerm.allowMidTerm}
                      reason={quote.reason}
                      offered={offeredFlag}
                    />
                  )}
                  {termMode && !flexTerm && (
                    <TermEnrolPreview
                      termName={liveTerm.name}
                      slots={termSlots}
                      onSlotChange={(i) => setTermSlotIdx(i)}
                      quote={quote}
                      minLeft={liveTerm.minLeft}
                      allowMidTerm={liveTerm.allowMidTerm}
                      reason={quote.reason}
                      childName={bookChild?.name ?? "your child"}
                      activityTitle={activity.title}
                    />
                  )}
                  {mergedSingles ? (
                    <TermSessionPicker
                      groups={mergedGroups}
                      groupIdx={datesMode ? singleGroups.length : Math.min(termSlotIdx, Math.max(0, singleGroups.length - 1))}
                      onGroupChange={pickMergedGroup}
                      selected={oneOffPicked}
                      onSelect={pickMergedDate}
                    />
                  ) : !termMode && !datesMode && (
                    <TermSessionPicker
                      groups={oneOffGroups}
                      groupIdx={termSlotIdx}
                      onGroupChange={(i) => setTermSlotIdx(i)}
                      selected={oneOffPicked}
                      onSelect={pickOneOff}
                    />
                  )}
                  {mergedSingles && datesMode && selectedIsTrial && (
                    <p className={`mt-4 flex items-start gap-2 rounded-[10px] px-4 py-2.5 text-sm font-bold ${trialSessionUsed ? "bg-[#FEF2D7] text-yellow-700" : "bg-[#FFF5F8] text-[#5a6690]"}`}>
                      <Icon name="bell" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                      {trialSessionUsed
                        ? `${bookChild?.name ?? "This child"} has already had their trial with ${providerLabel}, so this trial session can't be booked. Pick another date.`
                        : `This is a trial session, for one child. Each child can have ${sessionTrial && sessionTrial.limit > 1 ? `${sessionTrial.limit} trials` : "one trial"} with ${providerLabel}, including a term's trial. Packs and make-up credit can't be used on it.`}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-6 space-y-6 border-t border-[#F4EFF0] pt-5">
                {sessions.length === 0 ? (
                  <p className="rounded-[12px] bg-[#FFF5F8] p-4 font-semibold text-[#5a6690]">
                    {isCourse
                      ? <>This course is currently full — no dates have spaces left. Check back soon, or <a href={`/activity?slug=${activity.slug}&chat=1`} className="font-black text-baby-pink underline">Chat with provider</a> to ask about a place.</>
                      : <>No upcoming sessions scheduled yet. <a href={`/activity?slug=${activity.slug}&chat=1`} className="font-black text-baby-pink underline">Chat with provider</a> to ask when the next ones are.</>}
                  </p>
                ) : (
                  <>
                    {isCourse && (
                      <section>
                        <h3 className="mb-4 text-xl font-black">Course schedule</h3>
                        <div className="rounded-[12px] border border-[#DCD2D5] bg-[#FAF7F7] p-4">
                          <p className="text-sm font-semibold text-[#5a6690]">
                            This is a course — one booking enrols your child for the whole run, every session below.
                          </p>
                          {courseRange && <p className="mt-1 text-sm font-black text-[#34406f]">Runs {courseRange}</p>}
                          <div className="mt-4 space-y-2">
                            {strands.map((st) => (
                              <div key={st.key} className="rounded-[10px] border border-[#EBE3E5] bg-white px-3 py-2.5">
                                <p className="text-sm font-black text-[#34406f]">{st.label}</p>
                                <p className="mt-0.5 text-xs font-semibold text-[#697390]">{st.range ? `${st.range} · ` : ""}{st.note}</p>
                              </div>
                            ))}
                          </div>
                          {courseSpots != null && (
                            <p className="mt-3 text-xs font-semibold text-[#697390]">{courseSpots} {courseSpots === 1 ? "spot" : "spots"} left</p>
                          )}
                        </div>
                      </section>
                    )}
                    {isMultiDay && (
                      <section>
                        <h3 className="mb-1 text-xl font-black">Choose your days</h3>
                        <p className="mb-4 text-sm font-semibold text-[#59658d]">
                          {coversDays && coversDays > 1
                            ? `${selectedTicketType?.name} covers ${coversDays} days${coversDays === daySessions.length ? " — all of them." : ` — choose ${coversDays}.`}`
                            : "Book one day or several — pick every day you'd like."}
                        </p>
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
                          {daySessions.map((d) => {
                            const on = daysPicked.includes(d.wix_day as string);
                            const locked = !!coversDays && coversDays > 1 && coversDays === daySessions.length;
                            return (
                              <button
                                key={d.id}
                                type="button"
                                disabled={locked}
                                onClick={() => {
                                  setSessionId(d.id);
                                  setPickedDays((prev) => (prev.includes(d.wix_day as string) ? prev.filter((x) => x !== d.wix_day) : [...prev, d.wix_day as string]));
                                }}
                                className={`rounded-[10px] border px-3 py-4 text-sm font-bold ${on ? "border-baby-pink bg-[#FEEBF2] text-baby-cta" : "border-[#DCD2D5] bg-white"} ${locked ? "cursor-default" : ""}`}
                                aria-pressed={on}
                              >
                                <span className="block whitespace-nowrap">{sgDay(d.starts_at)}</span>
                                <span className="mt-1 block text-xs font-semibold text-[#697390]">{sgTime(d.starts_at)} – {sgTime(d.ends_at)}</span>
                              </button>
                            );
                          })}
                        </div>
                        {coversDays !== 1 && !(coversDays && coversDays > 1) && daySessions.length > 1 && (
                          <button type="button" onClick={() => setPickedDays(daySessions.map((x) => x.wix_day as string))} className="mt-3 text-sm font-black text-baby-cta underline">
                            Select all {daySessions.length} days
                          </button>
                        )}
                      </section>
                    )}
                    {!termFlow && !mergedSingles && (!isEvent || (sessions.length > 1 && !isMultiDay)) && !isCourse && dates.length === 0 && (
                      <p className="rounded-[12px] bg-[#FFF5F8] p-4 font-semibold text-[#5a6690]">
                        Bookings for the upcoming sessions are closed. <a href={`/activity?slug=${activity.slug}&chat=1`} className="font-black text-baby-pink underline">Chat with provider</a> to ask about a place.
                      </p>
                    )}
                    {!termFlow && !mergedSingles && (!isEvent || (sessions.length > 1 && !isMultiDay)) && !isCourse && dates.length > 0 && (
                      <>
                        <section>
                          <h3 className="mb-4 text-xl font-black">1. Choose a date</h3>
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-5">
                            {/* Split "Tue, 25 Aug" into two fixed lines rather than
                                letting it wrap naturally — a plain text wrap broke
                                differently per weekday's width, so cards ended up
                                one or two lines tall depending on which day it was. */}
                            {dates.map((d) => {
                              const [weekday, dayMonth] = d.split(", ");
                              return (
                                <button key={d} onClick={() => { setDateKey(d); setSessionId(isEvent && byDate[d].length === 1 ? byDate[d][0].id : null); }} className={`rounded-[10px] border px-3 py-4 text-sm font-bold ${d === dateKey ? "border-baby-pink bg-[#FEEBF2] text-baby-cta" : "border-[#DCD2D5] bg-white"}`}>
                                  <span className="block whitespace-nowrap">{weekday},</span>
                                  <span className="block whitespace-nowrap">{dayMonth}</span>
                                  <span className="mt-2 block text-xs font-semibold text-[#697390]">{byDate[d].length} {byDate[d].length === 1 ? "time" : "times"}</span>
                                  {byDate[d].some((s) => s.is_trial) && <span className="mt-1 block text-xs font-black text-baby-cta">Trial</span>}
                                </button>
                              );
                            })}
                          </div>
                        </section>
                        <section>
                          <h3 className="mb-4 text-xl font-black">2. Choose a time</h3>
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-5">
                            {times.map((s) => (
                              <button key={s.id} onClick={() => setSessionId(s.id)} className={`rounded-[10px] border px-3 py-4 font-bold ${s.id === sessionId ? "border-baby-pink bg-[#FEEBF2] text-baby-cta" : "border-[#DCD2D5] bg-white"}`}>
                                <span className="block whitespace-nowrap">{sgTime(s.starts_at)}</span>
                                <span className="mt-2 block text-xs font-semibold text-[#697390]">{s.capacity != null ? `${s.capacity} spots` : "Available"}</span>
                                {s.is_trial && <span className="mt-1 block text-xs font-black text-baby-cta">Trial</span>}
                              </button>
                            ))}
                          </div>
                          {slotDetailsVary && (
                            <p className="mt-4 flex items-start gap-2 rounded-[10px] bg-[#FEF2D7] px-4 py-2.5 text-sm font-bold text-yellow-600">
                              <Icon name="bell" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                              This class runs at more than one venue or price — the date and time you pick may change the venue or price shown in your booking summary.
                            </p>
                          )}
                          {selectedIsTrial && (
                            <p className={`mt-4 flex items-start gap-2 rounded-[10px] px-4 py-2.5 text-sm font-bold ${trialSessionUsed ? "bg-[#FEF2D7] text-yellow-700" : "bg-[#FFF5F8] text-[#5a6690]"}`}>
                              <Icon name="bell" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                              {trialSessionUsed
                                ? `${bookChild?.name ?? "This child"} has already had their trial with ${providerLabel}, so this trial session can't be booked. Pick another date.`
                                : `This is a trial session, for one child. Each child can have ${sessionTrial && sessionTrial.limit > 1 ? `${sessionTrial.limit} trials` : "one trial"} with ${providerLabel}, including a term's trial. Packs and make-up credit can't be used on it.`}
                            </p>
                          )}
                        </section>
                      </>
                    )}
                    {/* Events skip straight to a ticket-type picker — there's
                        only ever one occurrence (auto-selected above), so
                        "date/time" is nothing to choose. Only shown when
                        there's more than one type; a single type is
                        auto-selected silently. */}
                    {isEvent && !isRsvpEvent && ticketTypes.length > 1 && (
                      <section>
                        <h3 className="mb-4 text-xl font-black">Choose your ticket</h3>
                        <div className="space-y-3">
                          {ticketTypes.map((t) => (
                            <PackageOption
                              key={t.id}
                              selected={ticketTypeId === t.id}
                              onSelect={() => { if (!t.sold_out) setTicketTypeId(t.id); }}
                              title={t.name}
                              price={t.is_free ? "Free" : `${t.currency} ${(ticketPriceCents(t) / 100).toFixed(2)}`}
                              badge={t.sold_out ? "Sold out" : undefined}
                            />
                          ))}
                        </div>
                      </section>
                    )}
                    {isEvent && eventInfo && eventInfo.form_questions.length > 0 && (
                      <section>
                        <h3 className="mb-4 text-xl font-black">A few questions from the organiser</h3>
                        <div className="space-y-3">
                          {eventInfo.form_questions.map((q) => (
                            <EventQuestionField
                              key={q.name}
                              q={q}
                              value={formAnswers[q.name]}
                              remembered={remembered[q.name] !== undefined && formAnswers[q.name] === remembered[q.name]}
                              onChange={(v) => setFormAnswers((prev) => ({ ...prev, [q.name]: v }))}
                            />
                          ))}
                        </div>
                      </section>
                    )}
                    {kids.length > 1 && (
                      <section>
                        <h3 className="mb-4 text-xl font-black">{termMode ? "Who's this term for?" : "Who's this session for?"}</h3>
                        <div className="flex flex-wrap gap-2">
                          {kids.map((k) => (
                            <button
                              key={k.id}
                              type="button"
                              onClick={() => setChildId(k.id)}
                              className={`flex items-center gap-2 rounded-[10px] border px-3 py-2 text-sm font-bold ${bookChildId === k.id ? "border-baby-pink bg-[#FEEBF2] text-baby-cta" : "border-[#DCD2D5] bg-white"}`}
                            >
                              <AnimalAvatar seed={k.avatar_seed ?? k.name} kind="child" gender={k.gender} className="h-6 w-6" /> {k.name}
                            </button>
                          ))}
                        </div>
                      </section>
                    )}
                    {termMode && liveTerm && kids.length > 1 && (
                      <section>
                        <h3 className="mb-1 text-lg font-black">Enrolling brothers or sisters too?</h3>
                        <p className="mb-3 text-sm font-semibold text-[#59658d]">
                          Add them to the same checkout
                          {liveTerm.siblingDiscountPct > 0 && siblingPrice != null
                            ? ` — ${liveTerm.siblingDiscountPct}% off, $${siblingPrice.toFixed(2).replace(/\.00$/, "")} each.`
                            : "."}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {kids.filter((k) => k.id !== bookChildId).map((k) => {
                            const fits = siblingFits(k.date_of_birth);
                            const on = fits && siblingIds.includes(k.id);
                            return (
                              <button
                                key={k.id}
                                type="button"
                                disabled={!fits}
                                aria-pressed={on}
                                title={fits ? undefined : `${k.name} is outside this class's ${ageText} age range`}
                                onClick={() => setSiblingIds((ids) => (ids.includes(k.id) ? ids.filter((x) => x !== k.id) : [...ids, k.id]))}
                                className={`flex items-center gap-2 rounded-[10px] border px-3 py-2 text-sm font-bold disabled:opacity-50 ${on ? "border-baby-pink bg-[#FEEBF2] text-baby-cta" : "border-[#DCD2D5] bg-white"}`}
                              >
                                <AnimalAvatar seed={k.avatar_seed ?? k.name} kind="child" gender={k.gender} className="h-6 w-6" />
                                {on ? "✓ " : "+ "}{k.name}
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    )}
                    {childAgeMismatch && bookChild && (
                      <p className="flex items-start gap-2 rounded-[10px] bg-[#FEF2D7] px-4 py-2.5 text-sm font-bold text-yellow-600">
                        <Icon name="bell" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        {bookChild.name} is {formatChildAge(bookChild.date_of_birth)}, outside this class's {ageText} age range — you won't be able to confirm this booking with them selected.
                      </p>
                    )}
                    {!termMode && alreadyBooked && !childAgeMismatch && (
                      <p className="flex items-start gap-2 rounded-[10px] bg-[#FEF2D7] px-4 py-2.5 text-sm font-bold text-yellow-600">
                        <Icon name="bell" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        {alreadyBookedPending
                          ? <span>{bookChild?.name ?? "This child"} has an earlier attempt to book this session that was never paid for — pick up where you left off below, or check your <a href="/profile?tab=bookings" className="underline">bookings</a> for it.</span>
                          : <span>{bookChild?.name ?? "This child"} is already booked on this session — you can book again if you need a second place, and we&rsquo;ll check first.</span>}
                      </p>
                    )}
                    {!termMode && !termOneSeat && !oneChildTrial && (
                    <section>
                      <h3 className="mb-2 text-xl font-black">{isMultiDay || isCourse ? "Number of children" : isEvent ? "Number of tickets" : "Number of tickets/passes"}</h3>
                      <div className="inline-grid grid-cols-3 overflow-hidden rounded-[10px] border border-[#DCD2D5] text-xl font-black">
                        <button type="button" onClick={() => setCount((c) => Math.max(minChildren, c - 1))} className="h-12 w-12">-</button>
                        <span className="grid h-12 w-14 place-items-center">{count}</span>
                        <button type="button" onClick={() => setCount((c) => Math.min(maxChildren, c + 1))} className="h-12 w-12">+</button>
                      </div>
                      {(vendorMinTickets > 1 || vendorMaxTickets != null) && (
                        <p className="mt-2 text-sm font-semibold text-[#59658d]">
                          {vendorMinTickets > 1 && vendorMaxTickets != null
                            ? `This activity is booked in groups of ${vendorMinTickets} to ${vendorMaxTickets} tickets.`
                            : vendorMinTickets > 1
                            ? `This activity needs at least ${vendorMinTickets} tickets per booking.`
                            : `This activity allows up to ${vendorMaxTickets} ${vendorMaxTickets === 1 ? "ticket" : "tickets"} per booking.`}
                        </p>
                      )}
                    </section>
                    )}
                    {!termMode && (!isEvent || isRsvpEvent) && !isCourse && count > 1 && (
                      <section>
                        <h3 className="mb-2 text-lg font-black">Names <span className="text-sm font-semibold text-[#59658d]">(optional)</span></h3>
                        <p className="mb-3 text-sm font-semibold text-[#59658d]">
                          {bookChild?.name ?? "Your child"} takes the first place. Name the {count - 1 === 1 ? "guest" : "guests"} if you like — otherwise they show as &ldquo;Guest&rdquo; to you and the provider. You can edit these later from My Bookings.
                        </p>
                        <div className="space-y-2">
                          {Array.from({ length: count - 1 }).map((_, i) => (
                            <input
                              key={i}
                              value={guestNames[i] ?? ""}
                              maxLength={80}
                              autoComplete="off"
                              autoCapitalize="words"
                              onChange={(e) => setGuestNames((xs) => { const n = [...xs]; n[i] = e.target.value; return n; })}
                              placeholder="Guest name"
                              className="w-full rounded-[10px] border border-[#FED7E4] px-3 py-2 text-sm font-semibold"
                            />
                          ))}
                        </div>
                      </section>
                    )}
                    {companionOn && (
                      <CompanionFields
                        type={companionType}
                        slots={companionSlots}
                        tickets={count}
                        ticketLabels={Array.from({ length: count }, (_, s) => (s === 0 ? bookChild?.name ?? "" : (guestNames[s - 1] ?? "").trim()))}
                        names={companionNames}
                        ages={companionAges}
                        onName={(i, v) => setCompanionNames((l) => { const next = [...l]; next[i] = v; return next; })}
                        onAge={(i, v) => setCompanionAges((l) => { const next = [...l]; next[i] = v; return next; })}
                      />
                    )}
                    {addonsOffered && !addonsAvailable && (
                      <section>
                        <h3 className="mb-2 text-lg font-black">Add additional guests <span className="text-sm font-semibold text-[#59658d]">(optional)</span></h3>
                        <p className="rounded-[10px] bg-[#FFF5F8] p-3 text-sm font-semibold text-[#59658d]">
                          {activity?.provider_name?.trim() || "The provider"} lets you add people to this booking at an extra price, but not {bookingTrial ? "on a trial" : "when you pay with a pack or a pack credit"}.
                          To add someone, pay for this class directly.
                        </p>
                        <button
                          type="button"
                          onClick={() => setPayWith("single")}
                          className="mt-2 rounded-[10px] border border-[#FED7E4] px-4 py-2 text-sm font-bold text-baby-cta hover:bg-[#FFF5F8]"
                        >
                          Pay for this class instead
                        </button>
                      </section>
                    )}
                    {addonsAvailable && (
                      <section>
                        <h3 className="mb-2 text-lg font-black">Add additional guests <span className="text-sm font-semibold text-[#59658d]">(optional)</span></h3>
                        <div className="space-y-3">
                          {addonOffers.map((o) => {
                            const cap = Math.min(o.max_per_booking ?? 10, 10);
                            const qty = addonQty[o.id] ?? 0;
                            return (
                              <div key={o.id} className="rounded-[12px] border border-[#DCD2D5] bg-white p-3">
                                <div className="flex items-center justify-between gap-3">
                                  <span className="min-w-0">
                                    <span className="block font-black">{o.name}</span>
                                    <span className="text-sm font-semibold text-[#59658d]">{o.price_cents > 0 ? `+$${(o.price_cents / 100).toFixed(2)} each` : "No extra charge"}{rangeText(o) ? ` · ${rangeText(o)}` : ""}</span>
                                  </span>
                                  <div className="inline-grid shrink-0 grid-cols-3 overflow-hidden rounded-[10px] border border-[#DCD2D5] text-lg font-black">
                                    <button type="button" aria-label={`Remove one ${o.name}`} disabled={qty <= 0} onClick={() => setAddonQty((m) => ({ ...m, [o.id]: Math.max(0, (m[o.id] ?? 0) - 1) }))} className="h-10 w-10 disabled:opacity-30">-</button>
                                    <span className="grid h-10 w-10 place-items-center">{qty}</span>
                                    <button type="button" aria-label={`Add one ${o.name}`} disabled={qty >= cap} onClick={() => setAddonQty((m) => ({ ...m, [o.id]: Math.min(cap, (m[o.id] ?? 0) + 1) }))} className="h-10 w-10 disabled:opacity-30">+</button>
                                  </div>
                                </div>
                                {qty > 0 && (
                                  <AddonPersonFields
                                    offer={o}
                                    offers={addonOffers}
                                    qty={qty}
                                    names={addonNames[o.id]}
                                    ages={addonAges[o.id]}
                                    onName={(i, v) => setAddonNames((m) => { const list = [...(m[o.id] ?? [])]; list[i] = v; return { ...m, [o.id]: list }; })}
                                    onAge={(i, v) => setAddonAges((m) => { const list = [...(m[o.id] ?? [])]; list[i] = v; return { ...m, [o.id]: list }; })}
                                  />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}
                    {/* Step 4: how to pay for the class — a single drop-in, an
                        unused credit from a pack, or buying a pack now. Not
                        applicable to a Wix Event ticket — payment is always a
                        single purchase (see the isEvent branch in pay()). */}
                    {/* The provider's own paperwork. Each vendor writes their
                        own consents, waivers and disclosures, so this section
                        only appears when they have some. */}
                    {(policies.length > 0 || needsMedical) && (
                      <section>
                        {/* Step number tracks how many steps came before:
                            class = date, time, children; a course is one
                            "Course schedule" step + children, with no package
                            step, so its Provider terms is always step 3. The
                            package step (when present) comes after terms, not
                            before — see "5. Select package" below. */}
                        <h3 className="mb-2 text-xl font-black">Provider terms</h3>
                        <p className="mb-4 text-sm font-semibold text-[#59658d]">
                          {activity?.provider_name?.trim() || "This provider"} asks you to read and accept the following before the class.
                        </p>
                        <div className="space-y-3">
                          {policies.map((p) => {
                            const on = acceptedPolicies.includes(p.id);
                            return (
                              <label
                                key={p.id}
                                className={`flex cursor-pointer gap-3 rounded-[12px] border-2 p-4 transition ${on ? "border-[#A7D8F8] bg-[#EDF7FD]" : "border-[#DCD2D5] bg-white hover:border-[#A7D8F8]"}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={on}
                                  onChange={() =>
                                    setAcceptedPolicies((xs) => (on ? xs.filter((x) => x !== p.id) : [...xs, p.id]))
                                  }
                                  className="mt-1 h-4 w-4 shrink-0 accent-[#FA5D93]"
                                />
                                <span className="min-w-0">
                                  <span className="block font-black">
                                    {p.title}
                                    {p.required ? <span className="ml-1 text-baby-pink">*</span> : (
                                      <span className="ml-2 rounded-full bg-[#F4EFF0] px-2 py-0.5 text-[10px] font-bold text-[#6D748D]">Optional</span>
                                    )}
                                  </span>
                                  {p.body && (
                                    <span className="mt-1 block whitespace-pre-wrap text-sm font-semibold leading-6 text-[#4a5685]">{p.body}</span>
                                  )}
                                  {p.document_url && (
                                    <a
                                      href={p.document_url}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className="mt-1 inline-flex items-center gap-1 text-sm font-black text-palette-blue underline"
                                    >
                                      <Icon name="open" className="h-3.5 w-3.5" /> Read the full document
                                    </a>
                                  )}
                                </span>
                              </label>
                            );
                          })}
                          {/* Whatever this vendor asks for on this activity —
                              an address when they host at your condo, say.
                              The wording is theirs (migration 00074). */}
                          {activity?.info_request_enabled && (
                            <div className="rounded-[12px] border-2 border-[#DCD2D5] bg-white p-4">
                              <p className="font-black">
                                {activity.info_request_prompt?.trim() || "The provider needs some extra information"}{" "}
                                <span className="text-baby-pink">*</span>
                              </p>
                              <textarea
                                value={infoResponse}
                                onChange={(e) => setInfoResponse(e.target.value)}
                                rows={3}
                                className="mt-2 w-full rounded-[10px] border border-[#FED7E4] px-3 py-2 text-sm font-semibold"
                                placeholder="Your answer"
                              />
                              {secondPrompt && (
                                <>
                                  <p className="mt-4 font-black">
                                    {secondPrompt} <span className="text-baby-pink">*</span>
                                  </p>
                                  <textarea
                                    value={infoResponse2}
                                    onChange={(e) => setInfoResponse2(e.target.value)}
                                    rows={3}
                                    className="mt-2 w-full rounded-[10px] border border-[#FED7E4] px-3 py-2 text-sm font-semibold"
                                    placeholder="Your answer"
                                  />
                                </>
                              )}
                            </div>
                          )}
                          {needsMedical && (
                            <div className="rounded-[12px] border-2 border-[#DCD2D5] bg-white p-4">
                              <p className="font-black">Medical &amp; health disclosure <span className="text-baby-pink">*</span></p>
                              <p className="mt-1 text-sm font-semibold text-[#59658d]">
                                Anything the provider should know — allergies, conditions, medication. Write &ldquo;none&rdquo; if there is nothing to declare.
                              </p>
                              <textarea
                                value={medicalNote}
                                onChange={(e) => setMedicalNote(e.target.value)}
                                rows={3}
                                className="mt-2 w-full rounded-[10px] border border-[#FED7E4] px-3 py-2 text-sm font-semibold"
                                placeholder="e.g. mild peanut allergy — carries an EpiPen"
                              />
                            </div>
                          )}
                        </div>
                      </section>
                    )}

                    {monthlyOffered && !redeemToken && (
                      <section>
                        <h3 className="mb-2 text-xl font-black">{monthly.overdue ? "Payment overdue" : monthly.enrolment ? "Monthly billing" : "How would you like to pay?"}</h3>
                        {monthly.overdue ? (
                          <p className="rounded-[12px] bg-[#FDECEC] p-4 text-sm font-bold text-[#B42318]">
                            Your invoice for this class was due {lastPayDay(monthly.overdue.dueAt)} and hasn&apos;t been paid, so you can&apos;t book more sessions until it is.{" "}
                            <a href="/profile?tab=monthly" className="underline">Pay it now</a>
                          </p>
                        ) : (
                          <div className="space-y-3">
                            {!monthly.enrolment && (
                              <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="How to pay">
                                {([
                                  ["now", "Pay now", "Pay for this session when you book. Packs and make-up tokens work as usual."],
                                  ["monthly", "Monthly billing", "Pay nothing now. We invoice you on the 1st of next month for the sessions you booked."],
                                ] as const).map(([key, title, note]) => (
                                  <label key={key} className={`flex cursor-pointer items-start gap-2.5 rounded-[12px] border p-4 ${monthlyChoice === key ? "border-baby-cta bg-[#FEEBF2]" : "border-[#EBE3E5] bg-white"}`}>
                                    <input type="radio" name="monthly-choice" className="mt-1 h-4 w-4 accent-[#C90044]" checked={monthlyChoice === key} onChange={() => setMonthlyChoice(key)} />
                                    <span><span className="block font-black">{title}</span><span className="mt-0.5 block text-sm font-semibold text-[#59658d]">{note}</span></span>
                                  </label>
                                ))}
                              </div>
                            )}
                            {monthlyBilled && (
                              <div className="rounded-[12px] bg-[#F4F0FA] p-4 text-sm font-semibold text-[#3f4b78]">
                                <ul className="list-disc space-y-1 pl-5">
                                  <li>You pay nothing now. Book as many sessions as you like this month.</li>
                                  <li>On the 1st of next month we invoice you for the sessions you had, at {price != null ? `$${price.toFixed(2).replace(/\.00$/, "")}` : "the session price"} each.</li>
                                  <li>Pay by the end of the {MONTHLY_DUE_DAY}th. If it isn&apos;t paid by then you can&apos;t book more sessions until it is.</li>
                                  <li>To go back to paying per booking, give {MONTHLY_NOTICE_DAYS} days&apos; notice from your account. Sessions in that time are still billed.</li>
                                </ul>
                                {monthly.enrolment ? (
                                  <p className="mt-3 font-black text-palette-green"><Icon name="check" className="mr-1 inline h-4 w-4" /> You&apos;re on monthly billing — this session will be added to your monthly invoice.</p>
                                ) : (
                                  <label className="mt-3 flex cursor-pointer items-start gap-2.5 font-black">
                                    <input type="checkbox" className="mt-1 h-4 w-4 accent-[#C90044]" checked={monthlyAgree} onChange={(e) => setMonthlyAgree(e.target.checked)} />
                                    <span>I understand how monthly billing works and want to enrol.</span>
                                  </label>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Step 5: how to pay for the class — a single drop-in, an
                        unused credit from a pack, or buying a pack now. Not
                        applicable to a Wix Event ticket — payment is always a
                        single purchase (see the isEvent branch in pay()).
                        Comes after Provider terms: buying (or using) a pack
                        books a real seat, so the same slot + terms gating the
                        main CTA already enforces for a single-class booking
                        must apply here too — see checkout()/buyPack(). */}
                    {/* Only when there is a pack to buy here or pack credits of the parent's own: with
                        neither, "Select package" offered nothing but "Single session". */}
                    {!termMode && !packagesNotOffered && !selectedIsTrial && (trialOffered || packChoices) && (!termFlow || (termOffer.packages && bookMode === "package")) && (
                      <section>
                        <h3 className="mb-2 text-xl font-black">{trialOffered ? "Choose how to book" : "Select package"}</h3>
                        <p className="mb-4 text-sm font-semibold text-[#59658d]">
                          {trialOffered
                            ? `Try it first at the trial price, pay for this session on its own${packChoices ? ", or use a multi-session pack" : ""}.`
                            : "Pay for this session on its own, or use a multi-session pack."}
                        </p>
                        <div className="space-y-3">
                          {trialOffered && (
                            <PackageOption
                              selected={payWith === "trial"}
                              onSelect={() => setPayWith("trial")}
                              title="Trial"
                              price={`${trialPrice > 0 ? `$${trialPrice.toFixed(2)}` : "Free"} · ${
                                trialsUsedUp
                                  ? `${bookChild?.name ?? "this child"} has already had their trial`
                                  : (sessionTrial?.limit ?? activity.trial_limit ?? 1) > 1
                                    ? `up to ${sessionTrial?.limit ?? activity.trial_limit} per child`
                                    : "one per child"
                              }`}
                            />
                          )}
                          {!(termFlow && bookMode === "package") && (
                            <PackageOption
                              selected={payWith === "single"}
                              onSelect={() => setPayWith("single")}
                              title={trialUnit != null ? "Trial session" : "Single session"}
                              price={termOneOffUnit != null ? `$${(termOneOffUnit * count).toFixed(2)}` : classPrice != null ? `$${(classPrice * (bookingTrial ? chosenCount : count)).toFixed(2)}` : "Price on enquiry"}
                            />
                          )}
                          {packChoices && packageCredit && matchingCredits.length === 1 && (
                            <PackageOption
                              selected={payWith === "credit"}
                              onSelect={() => setPayWith("credit")}
                              title={
                                count > 1
                                  ? `Use ${count} package credits — ${packageCredit.remaining} left`
                                  : `Use a package credit — ${packageCredit.remaining} left`
                              }
                              price="No charge"
                            />
                          )}
                          {/* 2+ purchases apply to this session (e.g. a broad
                              "any class" pack and an activity-restricted one)
                              — let the parent choose which to spend instead
                              of always silently taking the oldest. */}
                          {packChoices && matchingCredits.length > 1 && matchingCredits.map((p) => (
                            <PackageOption
                              key={p.id}
                              selected={payWith === "credit" && packageCredit?.id === p.id}
                              onSelect={() => { setSelectedCreditId(p.id); setPayWith("credit"); }}
                              title={
                                count > 1
                                  ? `${p.name} — use ${count} credits (${p.remaining} left)`
                                  : `${p.name} — use a credit (${p.remaining} left)`
                              }
                              price="No charge"
                            />
                          ))}
                          {/* Picking a pack only selects it — the row's own
                              button now just mirrors that ("Select" /
                              "Selected"), it no longer buys anything by
                              itself (that used to bypass the main CTA's slot
                              + Provider terms gating entirely). The actual
                              purchase happens from the bottom "Buy pack — $X"
                              CTA via checkout() -> buyPack(), same gated path
                              as every other payWith option. Selecting a pack
                              always replaces whatever payWith held before, so
                              only one pack can ever be the thing about to be
                              bought — it does not limit how many *separate*
                              packages a parent may already own. */}
                          {packChoices && packs.map((p) => (
                            <PackageOption
                              key={p.id}
                              selected={payWith === `pack:${p.id}`}
                              onSelect={() => setPayWith(`pack:${p.id}`)}
                              title={p.name}
                              price={`${p.credits} ${p.credits === 1 ? "session" : "sessions"} · $${(p.price_cents / 100).toFixed(0)}`}
                              expiry={packExpiryText(p)}
                              infoNote="Please note each session needs to be booked"
                              badge={isPackBestValue(packs, p, classPrice) ? "Best value" : undefined}
                              action={{ label: "Select", onClick: () => setPayWith(`pack:${p.id}`) }}
                            />
                          ))}
                        </div>
                        {bookingTrial && (
                          <p className={`mt-3 flex items-start gap-2 rounded-[10px] px-4 py-2.5 text-sm font-bold ${trialsUsedUp ? "bg-[#FEF2D7] text-yellow-700" : "bg-[#FFF5F8] text-[#5a6690]"}`}>
                            <Icon name="bell" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                            {trialsUsedUp
                              ? `${bookChild?.name ?? "This child"} has already had their trial with ${providerLabel}. Choose another way to book.`
                              : `A trial is for one child. Each child can have ${(sessionTrial?.limit ?? 1) > 1 ? `${sessionTrial!.limit} trials` : "one trial"} with ${providerLabel}. Packs and make-up credit can't be used on it.`}
                          </p>
                        )}
                        {(payWith === "credit" || buyingPack) && maxRepeat > 0 && (
                          <div className="mt-3 rounded-[10px] border border-[#EBE3E5] bg-[#FBF8FA] p-3">
                            <label className="block text-sm font-black" htmlFor="repeat-weeks">Book more weeks in one go</label>
                            <select
                              id="repeat-weeks"
                              value={repeatCount}
                              onChange={(e) => setRepeatWeeks(Number(e.target.value))}
                              className="mt-2 h-11 w-full rounded-[10px] border border-[#DCD2D5] bg-white px-3 font-semibold"
                            >
                              <option value={0}>Just this session</option>
                              {Array.from({ length: maxRepeat }, (_, i) => i + 1).map((n) => (
                                <option key={n} value={n}>
                                  This session and the next {n} at {sgTime(selected?.starts_at ?? repeatCandidates[0].starts_at)} (uses {(n + 1) * count} credits)
                                </option>
                              ))}
                            </select>
                            <p className="mt-1.5 text-xs font-semibold text-[#59658d]">
                              {repeatCount > 0
                                ? `Books ${sgDay(selected?.starts_at ?? "")} and ${repeatCandidates.slice(0, repeatCount).map((x) => sgDay(x.starts_at)).join(", ")}.`
                                : buyingPack
                                  ? "This pack can cover the same class on later weeks too. Any credits left stay on your pack."
                                  : "Your credits can cover the same class on later weeks too."}
                            </p>
                          </div>
                        )}
                        {packChoices && restrictedCredit && !packageCredit && (
                          <p className="mt-3 rounded-[10px] bg-[#F4F0FA] p-3 text-xs font-bold text-[#C7B1E6]">
                            You have package credits with this provider, but they can't be used for this{" "}
                            {restrictedCredit.activity_ids && restrictedCredit.activity_ids.length > 0 && !restrictedCredit.activity_ids.includes(activity?.id ?? "") ? "activity" : "session slot"} — check your package's designated activity or weekly slot.
                          </p>
                        )}
                      </section>
                    )}
                  </>
                )}
              </div>
            </section>

            <aside className={`rounded-[16px] border border-[#EBE3E5] bg-white p-5 shadow-card lg:sticky lg:top-[90px] lg:self-start lg:max-h-[calc(100dvh-106px)] lg:overflow-y-auto bb-slim-scroll`}>
              <h2 className="text-xl font-black">Booking summary</h2>
              <div className="mt-5 flex gap-4">
                <img src={summaryImg.src} onError={summaryImg.onError} alt="" width={112} height={96} loading="lazy" decoding="async" className={`h-24 w-28 rounded-[10px] bg-[#F3EDF0] object-contain${summaryImg.isLogo ? " p-3" : ""}`} />
                <div><h3 className="font-black">{activity.title}</h3><p className="mt-1 text-sm font-semibold">{ageText}</p>{activity.category_name && <div className="mt-2 flex flex-wrap gap-1.5">{[activity.category_name, activity.category_name_2].filter((n): n is string => !!n).map((n) => <span key={n} className="inline-block rounded-full bg-[#FEEBF2] px-3 py-1 text-xs font-bold text-baby-cta">{n}</span>)}</div>}</div>
              </div>
              <div className="mt-5 space-y-4 font-semibold text-[#3f4b78]">
                <p className="flex gap-2"><Icon name="calendar" className="h-5 w-5 shrink-0 text-baby-lilac" /> {termMode && quote ? `Term · ${quote.slot.label} · ${quote.left} sessions from ${sgDay(quote.joining[0])}` : selected ? sgDateTime(selected.starts_at) : "Select a date & time"}</p>
                {displayVenue && <p className="flex gap-2"><Icon name="pin" className="h-5 w-5 shrink-0 text-baby-lilac" /> {displayVenue}</p>}
                <p className="flex gap-2"><Icon name="user" className="h-5 w-5 shrink-0 text-baby-lilac" /> {termMode ? `${[bookChild?.name ?? "1 child", ...termSiblings.map((k) => k.name)].join(", ")}, ${ageText}` : <>{count} {isCourse || isMultiDay ? (count === 1 ? "child" : "children") : (count === 1 ? "ticket" : "tickets")}, {ageText}</>}</p>
              </div>
              <div className="my-5 border-t border-[#F4EFF0]" />
              <p className="flex justify-between text-lg font-black"><span>{monthlyBilled ? "On your monthly invoice" : "Total"}</span><span className="text-baby-pink">{displayTotal != null ? `$${displayTotal.toFixed(2)}` : "Price on enquiry"}</span></p>
              {(creditApplyCents > 0 || termCreditApplyCents > 0) && (
                <>
                  {termCreditApplyCents > 0 && (
                    <p className="mt-2 flex justify-between text-sm font-bold text-[#3f4b78]"><span>Term credit</span><span>−{dollars(termCreditApplyCents)}</span></p>
                  )}
                  {creditApplyCents > 0 && (
                    <p className="mt-2 flex justify-between text-sm font-bold text-[#3f4b78]"><span>Make-up token ({vendorCredit?.name})</span><span>−{dollars(creditApplyCents)}</span></p>
                  )}
                  <p className="mt-2 flex justify-between text-lg font-black"><span>To pay</span><span className="text-baby-pink">{dollars(cardCents)}</span></p>
                </>
              )}
            </aside>
          </div>
        </section>
        <section className="mt-5 grid items-center gap-5 rounded-[16px] border border-[#EBE3E5] bg-white p-6 shadow-card md:grid-cols-[1fr_360px]">
          <div>
            <div className="flex items-center gap-5"><span className="grid h-16 w-16 place-items-center rounded-full bg-[#FEEBF2] text-baby-cta"><Icon name="lock" className="h-8 w-8" /></span><p><span className="block font-bold">{monthlyBilled ? "Added to your monthly invoice" : "Total amount"}</span><strong className="text-3xl">{displayTotal != null ? `$${(creditApplyCents > 0 || termCreditApplyCents > 0 ? cardCents / 100 : displayTotal).toFixed(2)}` : "—"}</strong></p></div>
            {termMode && termCredit && !termSlotFull && termTotal != null && termTotal > 0 && (
              <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-[10px] bg-[#EDF7FD] px-3.5 py-2.5 text-sm font-bold text-[#34406f]">
                <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} className="mt-1 h-4 w-4 accent-[#FA4D8D]" />
                <span>
                  Use my ${(termCredit.cents / 100).toFixed(2)} credit{activity?.provider_name ? ` with ${activity.provider_name}` : ""}
                  {termCredit.expiresAt ? ` (valid until ${sgDay(termCredit.expiresAt)})` : ""}.
                  {useCredit ? (cardCents > 0 ? ` You'll pay ${dollars(cardCents)} by card.` : " Nothing to pay by card.") : ""}
                </span>
              </label>
            )}
            {err && (
              <div ref={errRef} role="alert" className="mt-3 flex items-start gap-2 rounded-[10px] bg-palette-purpleSoft px-3.5 py-2.5 text-sm font-bold text-palette-purpleInk">
                <Icon name="bell" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{err}</span>
              </div>
            )}
          </div>
          {/* A pack credit and make-up tokens never pay for the same session: with a pack credit picked
              the token box goes, so say why, and how to use the tokens instead. */}
          {payWith === "credit" && !monthlyBilled && packedTokens && packedTokens.cents > 0 && (
            <p className="mb-3 flex items-start gap-2 rounded-[10px] bg-[#FEF2D7] px-4 py-3 text-sm font-bold text-[#7a5a00]">
              <Icon name="gift" className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>
                You're booking with a package credit, so your {dollars(packedTokens.cents)} of make-up tokens with {packedTokens.name} stays in your balance. Only one of them pays for a session.
                {!(termFlow && bookMode === "package") ? " Choose “Single session” above to pay with tokens instead." : ""}
              </span>
            </p>
          )}
          {vendorCredit && baseCents > 0 && (
            <label className="mb-3 flex cursor-pointer items-start gap-3 rounded-[10px] bg-[#FEF2D7] px-4 py-3 text-sm font-bold text-[#7a5a00]">
              <input type="checkbox" className="mt-0.5 h-5 w-5 flex-shrink-0 accent-[#FA4D8D]" checked={spendMakeUp} onChange={(e) => setSpendMakeUp(e.target.checked)} />
              <span>
                <Icon name="gift" className="mr-1 inline h-4 w-4" />
                Use my make-up tokens with {vendorCredit.name} — {dollars(vendorCredit.cents)} available
                {spendMakeUp && creditApplyCents > 0 && (
                  <span className="mt-0.5 block font-semibold">
                    {dollars(creditApplyCents)} will be used{cardCents > 0 ? ` and you pay ${dollars(cardCents)} by card.` : ". Nothing to pay by card."}
                  </span>
                )}
              </span>
            </label>
          )}
          {activity?.bookings_paused ? (
            /* 1.1: the vendor has paused bookings for this activity */
            <div className="rounded-[12px] bg-amber-50 p-4 text-center font-bold text-palette-yellow">
              <Icon name="bell" className="mr-2 inline h-5 w-5" /> Bookings for this activity are temporarily paused by the provider. Please check back later or enquire with them directly.
            </div>
          ) : eventBlockedMessage ? (
            <div className="rounded-[12px] bg-[#FAF7F7] p-4 text-center font-bold text-[#6D7486]">
              <Icon name="calendar" className="mr-2 inline h-5 w-5" /> {eventBlockedMessage}
            </div>
          ) : soldOut ? (
            /* Wix Event / Wix COURSE with nothing left to book — no waitlist
               here (00107), so the parent is told plainly rather than sent
               into a checkout that would fail against Wix. */
            <div className="rounded-[12px] bg-[#FAF7F7] p-4 text-center font-bold text-[#6D7486]">
              <Icon name="calendar" className="mr-2 inline h-5 w-5" />
              {isEvent
                ? "This event is sold out."
                : <>This course is currently full. Check back soon, or <a href={`/activity?slug=${activity.slug}&chat=1`} className="font-black text-baby-pink underline">Chat with provider</a> to ask about a place.</>}
            </div>
          ) : (
            // Greyed out (not `disabled`) while a slot or required terms are
            // still missing — a real `disabled` button swallows the tap
            // silently, which is exactly the "nothing happens when I hit Pay"
            // bug this guards against. It stays tappable in that dimmed state
            // so checkout() can surface a friendly message via the alert
            // above explaining what's left, instead of just sitting there.
            <Button type="button" size="lg" onClick={termMode ? enrolTerm : checkout} disabled={busy} className={busy || bookingIncomplete ? "opacity-60" : ""}>
              <Icon name="lock" className="h-5 w-5" /> {busy ? "Confirming…" : payLabel}
            </Button>
          )}
          {/* One grid item so the section's gap-5 sits above this block, not
              between the two lines — they hug each other instead. */}
          {(nonCancellable || nonRefundableOnCancel || withdrawNote || (displayTotal != null && displayTotal > 0)) && (
            <div className="space-y-0.5 text-center md:col-span-2">
              {/* The vendor's withdrawal policy for this term (00274). A no-refund term says so plainly,
                  right under the button, before the parent pays. */}
              {termMode && !termSlotFull && withdrawNote && (
                <p
                  role="note"
                  className={`mx-auto mb-1.5 max-w-[640px] rounded-[10px] px-3.5 py-2.5 text-left text-sm ${
                    withdrawNote.tone === "none"
                      ? "border border-[#F4C7D5] bg-[#FEEBF2] font-bold text-[#9B1844]"
                      : "bg-[#F4EFF0] font-semibold text-[#4a5685]"
                  }`}
                >
                  <strong>{withdrawNote.title}.</strong> {withdrawNote.text}
                </p>
              )}
              {nonCancellable && !(termMode && withdrawNote) && (
                <p className="text-xs font-bold text-[#6D748D]">* This activity is non-cancellable once booked.</p>
              )}
              {nonRefundableOnCancel && !(termMode && withdrawNote) && (
                <p className="text-xs font-bold text-[#6D748D]">* Payment for this activity is non-refundable, if cancelled.</p>
              )}
              {displayTotal != null && displayTotal > 0 && !monthlyBilled && (
                <p className="text-xs font-semibold text-[#6D748D]">Secure and encrypted payment via Stripe</p>
              )}
            </div>
          )}
        </section>
      </main>
      {dupPrompt && (
        <ConfirmDialog
          title={dupPrompt.pending ? "Finish this booking?" : "Already booked on this session"}
          copy={
            dupPrompt.pending
              ? `Your previous attempt to book this slot for ${dupPrompt.childName} was abandoned before payment went through. Continue to complete the payment and confirm the space.`
              : `${dupPrompt.childName} already has a place on this session. Book a second place anyway?`
          }
          confirmLabel={dupPrompt.pending ? "Continue to payment" : "Yes, book again"}
          cancelLabel="Cancel"
          onConfirm={dupPrompt.proceed}
          onClose={() => setDupPrompt(null)}
        />
      )}
      {packWaitlist && (
        <PackWaitlistDialog
          {...packWaitlist}
          places={count}
          className={activity?.title ?? "This class"}
          onConfirm={() => { const id = packWaitlist.packageId; setPackWaitlist(null); void buyPack(id, true); }}
          onClose={() => setPackWaitlist(null)}
        />
      )}
      <Footer />
    </PageShell>
  );
}

/**
 * Shown before Stripe when a parent buys a pack for a session that hasn't room for everyone they're
 * booking (client, 2026-10-21). The pack is still bought; places that don't fit go on the waitlist
 * with no credit used for them (00197). When a place opens, everyone waiting is emailed and whoever
 * books first gets it (00204) — so this never promises the place. Payment only goes ahead on OK.
 */
export function PackWaitlistDialog({
  packName, credits, priceCents, free, places, startsAt, className, onConfirm, onClose,
}: {
  packName: string; credits: number; priceCents: number; free: number; places: number;
  startsAt: string; className: string; onConfirm: () => void; onClose: () => void;
}) {
  const full = free <= 0;
  const booked = Math.min(free, places);
  const waiting = places - booked;
  const creditsLeft = credits - booked;
  const when = sgDateTime(startsAt);
  const title = full ? "This session is full" : `Only ${free} of your ${places} places ${free === 1 ? "is" : "are"} free`;
  const Row = ({ icon, children }: { icon: "clock" | "mail" | "check" | "calendar"; children: React.ReactNode }) => (
    <li className="flex items-start gap-2.5">
      <Icon name={icon} className="mt-0.5 h-4 w-4 flex-shrink-0 text-[#FA4D8D]" />
      <span>{children}</span>
    </li>
  );
  return createPortal(
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => { e.stopPropagation(); onClose(); }}
    >
      <div
        className="max-h-[90vh] w-full max-w-[400px] overflow-y-auto rounded-[16px] bg-white p-6 shadow-card"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="grid h-12 w-12 place-items-center rounded-full bg-[#FCEFF4] text-[#FA4D8D]">
          <Icon name="clock" className="h-6 w-6" />
        </span>
        <h2 className="mt-3 text-lg font-black">{title}</h2>
        <p className="mt-1.5 text-sm font-semibold leading-6 text-[#59658d]">
          {full
            ? <>{className} on {when} has no places left, so buying this pack won&rsquo;t get you into it right away.</>
            : <>{className} on {when} has {free} {free === 1 ? "place" : "places"} left.</>}
        </p>
        <ul className="mt-4 space-y-2.5 text-sm font-semibold leading-6 text-[#34406f]">
          {!full && (
            <Row icon="check">
              <b className="font-black">{booked} {booked === 1 ? "place is" : "places are"} booked</b> now, using {booked} {booked === 1 ? "credit" : "credits"}.
            </Row>
          )}
          <Row icon="clock">
            {full ? "You'll join the " : `The other ${waiting === 1 ? "place joins" : `${waiting} places join`} the `}
            <b className="font-black">waitlist</b>{full ? " for this session" : ""}. <b className="font-black">No credit is used</b> for {full ? "it" : waiting === 1 ? "it" : "them"}: {full && creditsLeft > 1 ? "all " : ""}{creditsLeft} {creditsLeft === 1 ? "credit stays" : "credits stay"} in your pack.
          </Row>
          <Row icon="mail">
            If a place opens up, we&rsquo;ll <b className="font-black">email you</b>. Places go to whoever books first, so book it with a credit as soon as you can.
          </Row>
          <Row icon="calendar">
            Meanwhile, you can use your credits to book <b className="font-black">any other session that has space</b>.
          </Row>
        </ul>
        <p className="mt-4 rounded-[10px] bg-[#FCEFF4] px-3 py-2 text-sm font-bold text-[#72243E]">
          You&rsquo;ll pay ${(priceCents / 100).toFixed(0)} now for &ldquo;{packName}&rdquo;.
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <Button type="button" className="w-full justify-center" onClick={onConfirm}>OK, continue to payment</Button>
          <Button type="button" variant="outline" className="w-full justify-center" onClick={onClose}>Choose another time</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
