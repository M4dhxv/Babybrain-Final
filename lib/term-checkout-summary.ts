/**
 * What a whole-term payment says about itself, on Stripe Checkout and on the
 * page shown afterwards. Pure, so scripts/test-term-checkout-summary.mjs can
 * check it.
 */

const SGT = 'Asia/Singapore';
const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** Beyond this many different day-and-times there is no weekly pattern worth reading out. */
const MAX_WEEKLY = 6;

/**
 * Children covered by a term payment (siblings paid in one checkout). Not the
 * number of enrolments: a child holding a slot-group combination has one
 * enrolment per group (00264), which is still one child.
 */
export const countChildren = (enrolments: { child_id?: string | null }[]) =>
  Math.max(1, new Set(enrolments.map((e) => e.child_id ?? 'self')).size);

/** The Stripe line for a whole term. */
export const termLineItem = (title: string, children: number, seatCount: number) =>
  children > 1
    ? `${title} · whole term for ${children} children`
    : `${title} · whole term (${seatCount} ${seatCount === 1 ? 'session' : 'sessions'})`;

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-SG', { timeZone: SGT, weekday: 'short', day: 'numeric', month: 'short' });

/** "20 sessions · Mon, 5 Jan to Fri, 6 Mar". The count is each child's. */
export function termWhen(seatCount: number, children: number, firstIso: string, lastIso: string) {
  const n = Math.max(1, Math.round(seatCount / Math.max(1, children)));
  const range = day(lastIso) === day(firstIso) ? day(firstIso) : `${day(firstIso)} to ${day(lastIso)}`;
  return `${n} ${n === 1 ? 'session' : 'sessions'} · ${range}`;
}

/** The days and times the term runs each week: "Mondays 9:30 am, Thursdays 1:30 pm". */
export function weeklyTimes(startsAt: string[]) {
  const seen = new Map<string, { rank: number; minutes: number; label: string }>();
  for (const iso of startsAt) {
    const at = new Date(iso);
    const weekday = at.toLocaleDateString('en-SG', { timeZone: SGT, weekday: 'long' });
    const clock = at.toLocaleTimeString('en-SG', { timeZone: SGT, hour: 'numeric', minute: '2-digit' });
    const [h, m] = at.toLocaleTimeString('en-GB', { timeZone: SGT, hour: '2-digit', minute: '2-digit' }).split(':').map(Number);
    const label = `${weekday}s ${clock}`;
    seen.set(label, { rank: WEEK.indexOf(weekday), minutes: h * 60 + m, label });
  }
  if (seen.size > MAX_WEEKLY) return '';
  return [...seen.values()]
    .sort((a, b) => a.rank - b.rank || a.minutes - b.minutes)
    .map((s) => s.label)
    .join(', ');
}
