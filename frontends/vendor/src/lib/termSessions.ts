/**
 * "Number of sessions" is what one family gets. In a Flexible term that is split
 * across one slot per group, and each slot stores its own share.
 *
 * Pure, so scripts/test-term-sessions.mjs can check it.
 */

type Sessions = {
  slotMode: string;
  groups: unknown[];
  slots: { count?: number | null }[];
};

/** Slots in one family's week: one per group in Flexible, one in Simple. */
export const familyLanes = (t: Pick<Sessions, 'slotMode' | 'groups'>) =>
  t.slotMode === 'flexible' ? Math.max(1, t.groups.length) : 1;

/** How many sessions each slot runs so a family gets `total` in all. */
export const sessionsPerSlot = (total: number, lanes: number, max: number) =>
  Math.min(max, Math.max(1, Math.round(total / lanes)));

/**
 * Switching Simple/Flexible, or adding or removing a group, changes how many
 * slots a family has but not how many sessions they get. Without this, "20
 * sessions" typed before the second group existed became 20 in each, so 40
 * (issues sheet 2 Nov).
 *
 * `wanted` is the family total last asked for: it is what stops 20 drifting to
 * 21 and then 22 when a split doesn't come out even. It is ignored once the
 * slots no longer match it (the vendor changed a slot by hand). Slots set by
 * weeks, or with different counts, are left as they are.
 */
export function keepFamilyTotal<T extends Sessions>(
  before: T,
  after: T,
  wanted: number | null,
  max: number,
): { term: T; wanted: number | null } {
  const was = familyLanes(before);
  const now = familyLanes(after);
  if (was === now) return { term: after, wanted };
  const per = before.slots[0]?.count;
  if (per == null || before.slots.some((s) => s.count !== per)) return { term: after, wanted: null };
  const total = wanted != null && sessionsPerSlot(wanted, was, max) === per ? wanted : per * was;
  const count = sessionsPerSlot(total, now, max);
  return { term: { ...after, slots: after.slots.map((s) => ({ ...s, count })) }, wanted: total };
}
