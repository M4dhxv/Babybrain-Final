/**
 * Which of an activity's sessions belong to a term, and what the booking pages do with them.
 * Pure, so scripts/test-term-session-sets.mjs can run it.
 */

type Tagged = { id: string; term_slot_id: string };
type Session = { id: string; starts_at: string };

/**
 * @param published     sessions of slots of published terms
 * @param upcoming      every upcoming term-tagged session of the activity, whatever its term's status
 * @param publishedSlots ids of the published terms' slots
 */
export function termSessionSets(published: Tagged[], upcoming: Tagged[], publishedSlots: Set<string>) {
  return {
    /** Never bookable through the ordinary date picker. */
    termSessionIds: new Set([...published, ...upcoming].map((s) => s.id)),
    /** An archived (or unreadable) term's sessions: not bookable at all, so never shown. */
    closedSessionIds: new Set(upcoming.filter((s) => !publishedSlots.has(s.term_slot_id)).map((s) => s.id)),
  };
}

/**
 * Terms in the order a parent should see them: the one with the soonest session still to come
 * first, so a running term stands before next term. Ties go to the newest.
 */
export function bySoonestSession<T extends { created_at: string; slots: { dates: string[] }[] }>(terms: T[], now: number): T[] {
  const next = (t: T) => Math.min(...t.slots.flatMap((s) => s.dates.map((d) => Date.parse(d))).filter((d) => d > now), Number.MAX_SAFE_INTEGER);
  return [...terms].sort((a, b) => next(a) - next(b) || b.created_at.localeCompare(a.created_at));
}

/**
 * The page's sessions: what it loaded (its first 40 days), plus the term's later sessions, minus
 * closed ones. A session already loaded keeps the page's own row.
 */
export function withTermSessions<S extends Session>(loaded: S[], termRows: S[], closed: Set<string>): S[] {
  const have = new Set(loaded.map((s) => s.id));
  const extra = termRows.filter((s) => !have.has(s.id));
  const all = extra.length ? [...loaded, ...extra].sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at)) : loaded;
  return closed.size ? all.filter((s) => !closed.has(s.id)) : all;
}
