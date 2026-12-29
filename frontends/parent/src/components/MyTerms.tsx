import { useCallback, useEffect, useState } from "react";
import { apiPost, ApiError } from "../lib/api";
import { cleanRpcErrorMessage } from "../lib/errors";
import { sgDateTime, sgDay } from "../lib/schedule";
import { slotLabel, termsDb, withdrawalNotice, type WithdrawPolicy } from "../lib/terms";

/**
 * The parent's term enrolments (00243 / 00244), one card each, on the Bookings
 * tab. A term's seats are ordinary bookings sharing the enrolment's
 * booking_group_id; the page leaves those groups out of its session list
 * (`groupIds`) so a 20-session term is one card, not a card listing the child
 * 20 times.
 */

export type MyTerm = {
  id: string;
  groupId: string;
  termName: string;
  activityTitle: string;
  slug: string;
  childId: string | null;
  childName: string;
  priceCents: number;
  total: number;
  attended: number;
  left: number;
  next: string | null;
  last: string | null;
  status: "enrolled" | "unpaid" | "withdrawn" | "finished";
  /** A Flexible term (00264): the weekly slots of this child's pair. Empty for a Simple term. */
  slotLabels: string[];
  /** The vendor's withdrawal policy for this term (00274). */
  withdraw: WithdrawPolicy;
  /** What happened when the family withdrew under that policy; null if they have not. */
  outcome: MyTermOutcome | null;
  /** Every session of this child's place, in date order (sheet 3 Dec, row 90). */
  sessions: { startsAt: string; cancelled: boolean }[];
};

/** The result of a withdrawal under a term's policy (term_withdrawals, 00274). */
export type MyTermOutcome = {
  status: "refund_due" | "refund_done" | "credit_issued" | "no_refund" | "nothing_paid";
  paidCents: number;
  feeCents: number | null;
  refundCents: number | null;
  /** Credit handed back, with when it runs out. */
  creditCents: number;
  creditExpires: string | null;
  /** Make-up tokens spent on the term, back in the family's balance (00285). */
  makeUpCents: number;
  /** The credit went to the family's make-up balance (00286), not a term-only credit. */
  creditAsMakeUp?: boolean;
};

type WithdrawalRow = {
  enrolment_id: string;
  status: MyTermOutcome["status"];
  paid_cents: number;
  fee_cents: number | null;
  refund_cents: number | null;
  credit_cents: number;
  /** 00285; missing on a database without it. */
  make_up_cents?: number;
  term_credits: { expires_at: string } | null;
  /** 00286: a 'credit' withdrawal's make-up credit lot. */
  make_up_token_id?: string | null;
  make_up_tokens?: { expires_at: string | null } | null;
};

/** A place on a full term group's waitlist (00260), from my_term_waitlist(). */
export type MyTermWait = {
  id: string;
  status: "waiting" | "holding";
  slot_id: string;
  term_name: string;
  activity_title: string;
  slug: string;
  child_id: string | null;
  child_name: string | null;
  next_session: string | null;
  sessions_left: number;
  price_cents: number;
  joinable: boolean;
  free_places: number;
  /** The child has since got into another group of the same term. */
  enrolled_elsewhere: boolean;
  /** The provider offered this family a place, which may go over capacity (00261). */
  vendor_offered?: boolean;
  /** Waiting for a whole pair of slots (00264): the slots, and their names. */
  combo_id?: string | null;
  combo_slot_ids?: string[] | null;
  slot_labels?: string[];
};

type Row = {
  id: string;
  combo_id: string | null;
  term_slots: { pattern: Parameters<typeof slotLabel>[0] } | null;
  booking_group_id: string;
  child_id: string | null;
  price_cents: number;
  children: { name: string } | null;
  terms: {
    name: string;
    withdraw_allowed: boolean | null;
    withdraw_refund_mode: "money" | "credit" | "none" | null;
    credit_valid_days: number | null;
    activities: { title: string; slug: string } | null;
  } | null;
  bookings: { status: string; payment_status: string; activity_sessions: { starts_at: string } | null }[];
  /** Every enrolment id folded into this card (a pair of slots is one card). */
  ids?: string[];
};

/** One card's withdrawal result: the sum over its enrolments (a pair of slots is one card). */
function outcomeOf(ids: string[], byEnrolment: Map<string, WithdrawalRow>): MyTermOutcome | null {
  const rows = ids.map((id) => byEnrolment.get(id)).filter((w): w is WithdrawalRow => !!w);
  if (rows.length === 0) return null;
  const order: MyTermOutcome["status"][] = ["refund_due", "refund_done", "credit_issued", "no_refund", "nothing_paid"];
  const status = order.find((s) => rows.some((r) => r.status === s)) ?? rows[0].status;
  const expires = rows.map((r) => r.make_up_tokens?.expires_at ?? r.term_credits?.expires_at).filter((e): e is string => !!e).sort()[0] ?? null;
  const asMakeUp = rows.some((r) => !!r.make_up_token_id);
  const allDone = rows.every((r) => r.refund_cents != null);
  return {
    status,
    paidCents: rows.reduce((n, r) => n + r.paid_cents, 0),
    feeCents: allDone ? rows.reduce((n, r) => n + (r.fee_cents ?? 0), 0) : null,
    refundCents: allDone ? rows.reduce((n, r) => n + (r.refund_cents ?? 0), 0) : null,
    creditCents: rows.reduce((n, r) => n + r.credit_cents, 0),
    creditExpires: expires,
    makeUpCents: rows.reduce((n, r) => n + (r.make_up_cents ?? 0), 0),
    creditAsMakeUp: asMakeUp,
  };
}

/** What the family is told about their withdrawal. (`money` is the cents formatter declared further down.) */
function outcomeText(o: MyTermOutcome): string {
  const tokens = o.makeUpCents > 0 ? ` The ${money(o.makeUpCents)} you paid with make-up tokens is back in your balance with this provider.` : "";
  return (outcomeMain(o) + tokens).trim();
}

function outcomeMain(o: MyTermOutcome): string {
  switch (o.status) {
    case "refund_due":
      return `Refund requested: ${money(o.paidCents)} paid, less the payment-processing fee Stripe keeps. It is processed by hand, so allow some time.${o.creditCents > 0 ? ` The ${money(o.creditCents)} you paid with credit has come back as credit.` : ""}`;
    case "refund_done":
      return `Refunded ${money(o.refundCents ?? 0)} to your original payment method (${money(o.paidCents)} paid, less ${money(o.feeCents ?? 0)} processing fee).`;
    case "credit_issued":
      if (o.creditCents === 0) return "";
      // 00286: newer credit withdrawals are make-up credit, for any of the provider's activities.
      if (o.creditAsMakeUp) return `${money(o.creditCents)} credit added to your make-up balance with this provider${o.creditExpires ? `, valid until ${sgDay(o.creditExpires)}` : ""}. You can spend it on any of their activities.`;
      // Sheet 3 Dec, row 84: described as credit for any of the provider's activities.
      return `${money(o.creditCents)} credit added with this provider${o.creditExpires ? `, valid until ${sgDay(o.creditExpires)}` : ""}. You can use it on any of their activities.`;
    case "no_refund":
      return "This term was non-refundable, so nothing was returned.";
    default:
      return "Nothing had been paid, so there is nothing to refund.";
  }
}

export function useMyTerms(userId: string | null | undefined, enabled: boolean) {
  const [terms, setTerms] = useState<MyTerm[]>([]);
  const [waiting, setWaiting] = useState<MyTermWait[]>([]);
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!userId || !enabled) { setTerms([]); setWaiting([]); setGroupIds(new Set()); return; }
    const [{ data, error }, { data: wait }, { data: wds }] = await Promise.all([
      termsDb
        .from("term_enrolments")
        .select("id, combo_id, booking_group_id, child_id, price_cents, children(name), term_slots(pattern), terms(name, withdraw_allowed, withdraw_refund_mode, credit_valid_days, activities(title, slug)), bookings(status, payment_status, activity_sessions(starts_at))")
        .eq("user_id", userId)
        .order("created_at", { ascending: false }),
      termsDb.rpc("my_term_waitlist"),
      // Older databases have no such table yet: the error just leaves this empty.
      termsDb
        .from("term_withdrawals")
        .select("enrolment_id, status, paid_cents, fee_cents, refund_cents, credit_cents, make_up_cents, make_up_token_id, term_credits(expires_at), make_up_tokens(expires_at)")
        .eq("user_id", userId)
        // A database without 00286 has no make_up_token_id: read without it.
        .then((r) => r.error
          ? termsDb.from("term_withdrawals").select("enrolment_id, status, paid_cents, fee_cents, refund_cents, credit_cents, make_up_cents, term_credits(expires_at)").eq("user_id", userId)
          : r)
        // A database without 00285 has no make_up_cents: read the rest.
        .then((r) => r.error
          ? termsDb.from("term_withdrawals").select("enrolment_id, status, paid_cents, fee_cents, refund_cents, credit_cents, term_credits(expires_at)").eq("user_id", userId)
          : r),
    ]);
    const withdrawalByEnrolment = new Map(((wds ?? []) as unknown as WithdrawalRow[]).map((w) => [w.enrolment_id, w]));
    // A pair of slots shows as one card: name its slots (readable while the term is on sale).
    const waits = (wait ?? []) as MyTermWait[];
    const comboIds = [...new Set(waits.flatMap((w) => w.combo_slot_ids ?? []))];
    if (comboIds.length > 0) {
      const { data: pats } = await termsDb.from("term_slots").select("id, pattern").in("id", comboIds);
      const byId = new Map(((pats ?? []) as { id: string; pattern: Parameters<typeof slotLabel>[0] }[]).map((x) => [x.id, slotLabel(x.pattern)]));
      for (const w of waits) if (w.combo_slot_ids) w.slot_labels = w.combo_slot_ids.map((id) => byId.get(id) ?? "A slot");
    }
    setWaiting(waits);
    if (error || !data) return;
    const now = Date.now();
    const rows = data as unknown as Row[];
    setGroupIds(new Set(rows.map((r) => r.booking_group_id)));
    // The enrolments of one pair of slots become one card.
    const merged: Row[] = [];
    const seenCombo = new Map<string, Row>();
    for (const r of rows) {
      if (!r.combo_id) { merged.push({ ...r, ids: [r.id] }); continue; }
      const first = seenCombo.get(r.combo_id);
      if (!first) {
        const copy: Row = { ...r, bookings: [...r.bookings], ids: [r.id] };
        seenCombo.set(r.combo_id, copy);
        merged.push(copy);
      } else {
        first.price_cents += r.price_cents;
        first.bookings.push(...r.bookings);
        first.ids = [...(first.ids ?? []), r.id];
      }
    }
    // In week order (Monday first), then by time.
    const weekKey = (p: Row["term_slots"] & object) =>
      `${Math.min(...(p.pattern.days ?? [0]).map((d) => (d + 6) % 7))}${p.pattern.time ?? ""}`;
    const labelsOf = (comboId: string | null) =>
      comboId
        ? rows
            .filter((r) => r.combo_id === comboId && r.term_slots)
            .sort((a, b) => weekKey(a.term_slots!).localeCompare(weekKey(b.term_slots!)))
            .map((r) => slotLabel(r.term_slots!.pattern))
        : [];
    setTerms(
      merged
        .map((r): MyTerm & { paidOnce: boolean } => {
          const live = r.bookings.filter((b) => b.status !== "cancelled" && b.activity_sessions);
          const starts = live.map((b) => b.activity_sessions!.starts_at).sort();
          const future = starts.filter((s) => Date.parse(s) > now);
          // Sheet 3 Dec, row 85: a place withdrawn part-way (by the provider, after some classes) keeps its
          // past classes, so it is "withdrawn" when its later classes were all cancelled, not "finished".
          const lastLive = starts[starts.length - 1] ?? "";
          // (Two or more: one cancelled last class is the provider cancelling a class, not a withdrawal.)
          const cutAfter = r.bookings.filter((b) => b.status === "cancelled" && b.activity_sessions && b.activity_sessions.starts_at > lastLive).length;
          const cutShort = future.length === 0 && (cutAfter >= 2 || (cutAfter >= 1 && withdrawalByEnrolment.has(r.id)));
          const status: MyTerm["status"] =
            live.length === 0 || cutShort ? "withdrawn"
            : live.some((b) => b.status === "pending") ? "unpaid"
            : future.length === 0 ? "finished"
            : "enrolled";
          return {
            id: r.id,
            groupId: r.booking_group_id,
            termName: r.terms?.name ?? "Term",
            activityTitle: r.terms?.activities?.title ?? "",
            slug: r.terms?.activities?.slug ?? "",
            childId: r.child_id,
            childName: r.children?.name ?? "Your child",
            priceCents: r.price_cents,
            total: starts.length,
            attended: starts.length - future.length,
            left: future.length,
            next: future[0] ?? null,
            last: starts[starts.length - 1] ?? null,
            status,
            slotLabels: labelsOf(r.combo_id),
            withdraw: {
              set: r.terms?.withdraw_allowed != null,
              allowed: r.terms?.withdraw_allowed === true,
              mode: r.terms?.withdraw_refund_mode ?? null,
              creditDays: r.terms?.credit_valid_days ?? 365,
            },
            outcome: outcomeOf(r.ids ?? [r.id], withdrawalByEnrolment),
            sessions: r.bookings
              .filter((b) => b.activity_sessions)
              .map((b) => ({ startsAt: b.activity_sessions!.starts_at, cancelled: b.status === "cancelled" }))
              .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
            paidOnce: r.price_cents === 0 || r.bookings.some((b) => b.payment_status === "paid"),
          };
        })
        // An abandoned checkout that expired (never paid): nothing to show. A place that was paid for
        // and then withdrawn, by the family or the provider, stays: it is listed under Past activities,
        // Cancelled (sheet 3 Dec, rows 85 and 89), with what they got back.
        .filter((t) => t.status !== "withdrawn" || t.attended > 0 || t.outcome != null || t.paidOnce)
        .map(({ paidOnce: _paid, ...t }) => t),
    );
  }, [userId, enabled]);

  useEffect(() => { void load(); }, [load]);
  return { terms, waiting, groupIds, reload: load };
}

// "Stay on this waitlist" (decision 3) is remembered on this device so the
// question isn't asked on every visit. Nothing depends on it surviving.
const STAY_KEY = "bb_term_wait_stay_v1";
function stayedIds(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(STAY_KEY) ?? "[]") as string[]); } catch { return new Set(); }
}
function rememberStay(id: string) {
  try { localStorage.setItem(STAY_KEY, JSON.stringify([...stayedIds(), id])); } catch { /* private mode */ }
}

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/** The parent's places on full term groups' waitlists (00260). */
function TermWaitCards({ waiting, onChanged }: { waiting: MyTermWait[]; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [stayed, setStayed] = useState<Set<string>>(() => stayedIds());

  async function leave(w: MyTermWait) {
    setBusy(true);
    setErr(null);
    const { error } = await termsDb.rpc("leave_term_waitlist_entry", { p_entry_id: w.id });
    setBusy(false);
    if (error) { setErr(cleanRpcErrorMessage(error)); return; }
    onChanged();
  }

  return (
    <div className="space-y-3">
      {err && <p className="rounded-[10px] bg-[#FAF7F7] px-4 py-2.5 text-sm font-bold text-[#59658d]">{err}</p>}
      {waiting.map((w) => {
        const child = w.child_name ?? "Your child";
        const offered = w.status === "waiting" && w.joinable && !!w.vendor_offered;
        const enrolHref = `/book?slug=${encodeURIComponent(w.slug)}&${w.combo_slot_ids?.length ? `term_slots=${encodeURIComponent(w.combo_slot_ids.join(","))}` : `term_slot=${encodeURIComponent(w.slot_id)}`}&mode=term${w.child_id ? `&child=${encodeURIComponent(w.child_id)}` : ""}${offered ? "&offered=1" : ""}`;
        const placeFree = w.status === "waiting" && w.joinable && (w.free_places > 0 || offered);
        const askStay = w.enrolled_elsewhere && !stayed.has(w.id);
        return (
          <div key={w.id} className="rounded-[16px] border border-[#EBE3E5] bg-white p-4 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <a href={w.slug ? `/activity?slug=${encodeURIComponent(w.slug)}` : undefined} className="font-black text-[#34406f] hover:underline">
                  {w.term_name}
                </a>
                <p className="text-sm font-semibold text-[#59658d]">{w.activity_title} · {child}</p>
              </div>
              <span className="rounded-full bg-[#FEF2D7] px-2.5 py-0.5 text-[11px] font-black text-yellow-800">
                {w.status === "holding" ? "Holding a place" : "Waiting for a place"}
              </span>
            </div>
            {w.slot_labels && w.slot_labels.length > 0 && (
              <ul className="mt-2 space-y-1">
                {w.slot_labels.map((l) => (
                  <li key={l} className="rounded-[10px] border border-[#EBE3E5] bg-white px-3 py-1.5 text-sm font-extrabold text-[#34406f]">{l}</li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-sm font-semibold text-[#59658d]">
              {w.next_session ? `${w.combo_id ? "Starts" : "Slot from"} ${sgDateTime(w.next_session)}. ` : ""}
              {!w.joinable
                ? "This term has closed to new families."
                : w.status === "holding"
                  ? "You're enrolling now. Finish paying under Terms to keep the place."
                  : w.combo_id
                    ? `We'll tell you as soon as every slot has a place. If you got them today: ${w.sessions_left} sessions, ${money(w.price_cents)}.`
                    : `If you got a place today: ${w.sessions_left} sessions, ${money(w.price_cents)}.`}
            </p>
            {askStay && (
              <div className="mt-3 rounded-[12px] border border-[#F3C2D3] bg-[#FFF5F8] p-3">
                <p className="text-sm font-bold text-[#34406f]">
                  {w.combo_id
                    ? `${child} is now enrolled in another pair of sessions in ${w.term_name}. Stay on the waitlist for this pair too?`
                    : `${child} is now enrolled in another slot of ${w.term_name}. Stay on this waitlist too?`}
                </p>
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy} onClick={() => leave(w)} className="rounded-full bg-[#FA4D8D] px-4 py-1.5 text-sm font-black text-white disabled:opacity-60">
                    Leave this waitlist
                  </button>
                  <button type="button" onClick={() => { rememberStay(w.id); setStayed(new Set(stayed).add(w.id)); }} className="rounded-full border border-[#DCD2D5] px-4 py-1.5 text-sm font-black text-[#34406f]">
                    Stay on it
                  </button>
                </div>
              </div>
            )}
            {placeFree && (
              <div className="mt-3 flex flex-col gap-1.5 rounded-[12px] bg-[#F1FBEF] p-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm font-bold text-palette-greenInk">
                  {offered ? "The provider has offered you a place. Enrol and pay to confirm it." : w.combo_id ? "Every slot has a place. The first family to enrol gets them." : "A place is free. The first family to enrol gets it."}
                </p>
                <a href={enrolHref} className="rounded-full bg-[#FA4D8D] px-4 py-2 text-center text-sm font-black text-white">Enrol now</a>
              </div>
            )}
            {!askStay && w.status === "waiting" && (
              <div className="mt-3">
                <button type="button" disabled={busy} onClick={() => leave(w)} className="rounded-full border border-[#DCD2D5] px-4 py-2 text-sm font-black text-[#34406f] disabled:opacity-60">
                  Leave waitlist
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const STATUS: Record<MyTerm["status"], { label: string; cls: string }> = {
  enrolled: { label: "Enrolled", cls: "bg-[#DDF3EE] text-[#0F6E56]" },
  unpaid: { label: "Awaiting payment", cls: "bg-[#FEF2D7] text-yellow-800" },
  withdrawn: { label: "Withdrawn", cls: "bg-[#F4EFF0] text-[#697390]" },
  finished: { label: "Finished", cls: "bg-[#F4EFF0] text-[#697390]" },
};

/** Every session of one place, opened from its card (sheet 3 Dec, row 90): the dates follow any move
 *  the provider makes, so this is where a family checks the day of each class. */
function TermSessions({ t }: { t: MyTerm }) {
  const [open, setOpen] = useState(false);
  if (t.sessions.length === 0) return null;
  const now = Date.now();
  return (
    <div className="mt-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="text-sm font-black text-[#C90044] underline-offset-2 hover:underline">
        {open ? "Hide sessions" : `See all ${t.sessions.length} sessions`}
      </button>
      {open && (
        <ul className="mt-2 divide-y divide-[#F4EFF0] rounded-[12px] border border-[#EBE3E5]">
          {t.sessions.map((x, i) => {
            const past = Date.parse(x.startsAt) < now;
            return (
              <li key={`${x.startsAt}-${i}`} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className={x.cancelled ? "font-semibold text-[#9aa1b5] line-through" : past ? "font-semibold text-[#697390]" : "font-bold text-[#34406f]"}>
                  {sgDateTime(x.startsAt)}
                </span>
                <span className="text-[11px] font-black text-[#697390]">{x.cancelled ? "Cancelled" : past ? "Done" : ""}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

type CardNote = { text: string; error: boolean };

function TermCard({
  t, note, busy, confirming, onPay, onAskWithdraw, onWithdraw, onKeep,
}: {
  t: MyTerm;
  note?: CardNote;
  busy?: boolean;
  confirming?: boolean;
  onPay?: () => void;
  onAskWithdraw?: () => void;
  onWithdraw?: () => void;
  onKeep?: () => void;
}) {
  const active = t.status === "unpaid" || t.status === "enrolled";
  return (
    <div className="rounded-[16px] border border-[#EBE3E5] bg-white p-4 shadow-card">
      {/* Sheet 3 Dec, row 79: what happened to THIS term (a refused withdrawal, in red) sits on its own card. */}
      {note && (
        <p role={note.error ? "alert" : "status"} className={`mb-3 rounded-[10px] px-3 py-2 text-sm font-bold ${note.error ? "bg-[#FDECEC] text-[#B42318]" : "bg-[#F1FBEF] text-palette-greenInk"}`}>
          {note.text}
        </p>
      )}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <a href={t.slug ? `/activity?slug=${encodeURIComponent(t.slug)}` : undefined} className="font-black text-[#34406f] hover:underline">
            {t.termName}
          </a>
          <p className="text-sm font-semibold text-[#59658d]">{t.activityTitle} · {t.childName}</p>
        </div>
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${STATUS[t.status].cls}`}>{STATUS[t.status].label}</span>
      </div>
      {t.slotLabels.length > 0 && (
        <ul className="mt-3 space-y-1">
          {t.slotLabels.map((l) => (
            <li key={l} className="rounded-[10px] border border-[#EBE3E5] bg-[#FAF7F7] px-3 py-1.5 text-sm font-extrabold text-[#34406f]">{l}</li>
          ))}
        </ul>
      )}
      {t.status !== "withdrawn" && (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            {[
              { k: "Done", v: t.attended },
              { k: "To go", v: t.left },
              { k: "Total", v: t.total },
            ].map((c) => (
              <div key={c.k} className="rounded-[10px] bg-[#FAF7F7] py-2">
                <div className="text-lg font-black text-[#34406f]">{c.v}</div>
                <div className="text-[11px] font-bold text-[#697390]">{c.k}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#F4EFF0]">
            <div className="h-full rounded-full bg-[#FA4D8D]" style={{ width: `${t.total ? Math.round((t.attended / t.total) * 100) : 0}%` }} />
          </div>
          <p className="mt-3 text-sm font-semibold text-[#59658d]">
            {t.next ? `Next class ${sgDateTime(t.next)}` : t.last ? `Last class was ${sgDay(t.last)}` : ""}
          </p>
        </>
      )}
      {t.status === "withdrawn" && (
        <p className="mt-3 text-sm font-semibold text-[#59658d]">
          {t.attended > 0 ? `Withdrawn after ${t.attended} of ${t.sessions.length} sessions.` : "Withdrawn before the term started."}
        </p>
      )}
      <TermSessions t={t} />
      {active && onPay && (
        <div className="mt-3 flex flex-wrap gap-2">
          {t.status === "unpaid" && (
            <button type="button" disabled={busy} onClick={onPay} className="rounded-full bg-[#FA4D8D] px-4 py-2 text-sm font-black text-white disabled:opacity-60">
              Pay ${(t.priceCents / 100).toFixed(2)}
            </button>
          )}
          {t.left > 0 && (!t.withdraw.set || (t.withdraw.allowed && t.attended === 0)) && (
            <button type="button" disabled={busy} onClick={onAskWithdraw} className="rounded-full border border-[#DCD2D5] px-4 py-2 text-sm font-black text-[#34406f] disabled:opacity-60">
              Withdraw from term
            </button>
          )}
        </div>
      )}
      {/* With a vendor policy (00274) the parent can only withdraw before the term starts; after that,
          or when the vendor does not allow it, they ask the vendor. */}
      {t.withdraw.set && active && t.left > 0 && (!t.withdraw.allowed || t.attended > 0) && (
        <p className="mt-3 text-sm font-semibold text-[#59658d]">
          {t.attended > 0
            ? "This term has started, so it can't be withdrawn online. Contact the provider if you need to leave."
            : "The provider doesn't allow withdrawals from this term online. Contact them if you need to leave."}
        </p>
      )}
      {t.outcome && outcomeText(t.outcome) && (
        <p className="mt-3 rounded-[10px] bg-[#EDF7FD] px-3 py-2 text-sm font-bold text-[#34406f]">{outcomeText(t.outcome)}</p>
      )}
      {confirming && (
        <div className="mt-3 rounded-[12px] border border-[#F3C2D3] bg-[#FFF5F8] p-3">
          <p className="text-sm font-bold text-[#34406f]">
            Withdraw {t.childName} from {t.termName}?{" "}
            {t.withdraw.set
              ? withdrawalNotice(t.withdraw, null, null)?.text.replace(/^You can withdraw until the term starts\.\s*/, "") ?? ""
              : t.attended > 0
                ? "The term has started, so there's no refund for the sessions you leave."
                : "Their upcoming sessions are cancelled under the provider's cancellation policy."}{" "}
            {t.slotLabels.length > 1 ? "This withdraws all of their weekly slots. " : ""}
            {t.withdraw.set ? "All their upcoming sessions are cancelled." : "Sessions inside the cancellation window stay booked."}
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={busy} onClick={onWithdraw} className="rounded-full bg-[#C90044] px-4 py-1.5 text-sm font-black text-white disabled:opacity-60">
              Withdraw
            </button>
            <button type="button" onClick={onKeep} className="rounded-full border border-[#DCD2D5] px-4 py-1.5 text-sm font-black text-[#34406f]">
              Keep
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Terms on the Bookings tab. A withdrawn place is not here: it is under Past activities, Cancelled.
 *  With more than one child the page shows one list per child, under the child's name (sheet 15 Dec), so the
 *  withdrawal confirmation goes up to the page: the list it came from may have nothing left to show. */
export function MyTermsList({ terms, waiting = [], onChanged, onWithdrawn, nested = false }: {
  terms: MyTerm[];
  waiting?: MyTermWait[];
  onChanged: () => void;
  onWithdrawn: (message: string) => void;
  /** Inside a child's own section, whose heading is the child's name. */
  nested?: boolean;
}) {
  const [confirm, setConfirm] = useState<MyTerm | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, CardNote>>({});
  const shown = terms.filter((t) => t.status !== "withdrawn");

  if (shown.length === 0 && waiting.length === 0) return null;

  const noteOn = (t: MyTerm, note: CardNote | null) =>
    setNotes((n) => { const next = { ...n }; if (note) next[t.id] = note; else delete next[t.id]; return next; });

  async function withdraw(t: MyTerm) {
    setBusy(true);
    noteOn(t, null);
    const { data, error } = await termsDb.rpc("withdraw_from_term", { p_enrolment_id: t.id });
    setBusy(false);
    setConfirm(null);
    if (error) { noteOn(t, { text: cleanRpcErrorMessage(error), error: true }); return; }
    // The card moves to Past activities, so the confirmation stays on the page, above the bookings.
    onWithdrawn(`${t.childName} has been withdrawn from ${t.termName}. ${Number(data)} upcoming session${Number(data) === 1 ? "" : "s"} cancelled. You'll find it under Past activities.`);
    onChanged();
  }

  async function pay(t: MyTerm) {
    setBusy(true);
    noteOn(t, null);
    try {
      // Any credit with this vendor pays first, as it does by default when enrolling.
      const { url } = await apiPost<{ url?: string }>("/api/terms/checkout", { group_id: t.groupId, use_credit: true });
      if (url) { window.location.href = url; return; }
    } catch (e) {
      // The server says why it refused (e.g. a sibling discount not yet earned).
      noteOn(t, { text: e instanceof ApiError ? e.message : "Could not start payment — please try again.", error: true });
    }
    setBusy(false);
  }

  return (
    <section className={nested ? "mb-4" : "mb-6"}>
      {nested
        ? <h3 className="mb-2 text-[15px] font-black text-[#59658d]">Terms</h3>
        : <h2 className="mb-3 text-[19px] font-black">Terms</h2>}
      {waiting.length > 0 && (
        <div className={shown.length > 0 ? "mb-3" : ""}>
          <TermWaitCards waiting={waiting} onChanged={onChanged} />
        </div>
      )}
      <div className="space-y-3">
        {shown.map((t) => (
          <TermCard
            key={t.id}
            t={t}
            note={notes[t.id]}
            busy={busy}
            confirming={confirm?.id === t.id}
            onPay={() => pay(t)}
            onAskWithdraw={() => { noteOn(t, null); setConfirm(t); }}
            onWithdraw={() => withdraw(t)}
            onKeep={() => setConfirm(null)}
          />
        ))}
      </div>
    </section>
  );
}

/** Withdrawn terms, under Past activities with the cancelled sessions (sheet 3 Dec, rows 85 and 89). */
export function CancelledTerms({ terms }: { terms: MyTerm[] }) {
  if (terms.length === 0) return null;
  return (
    <div className="space-y-3">
      {terms.map((t) => <TermCard key={t.id} t={t} />)}
    </div>
  );
}
