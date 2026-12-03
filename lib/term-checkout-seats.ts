/**
 * Which seats a Stripe Checkout Session charged for, carried in its metadata.
 *
 * A term has more seats than one metadata value holds (500 characters, about 13
 * UUIDs written out), so a term checkout used to name only its booking group and
 * settlement confirmed everything in it. A seat cancelled before this payment,
 * and so not charged, was then treated as paid-for-but-unseatable and turned
 * into make-up credit. A term checkout now lists its seats, written short
 * (22 characters each) over as many keys as it takes.
 */

const PREFIX = 'term_seats_';
/** 22 ids of 22 characters = 484, inside Stripe's 500 per value. */
const PER_KEY = 22;
/** Stripe allows 50 metadata keys; the rest of a checkout's metadata uses under 10. */
const MAX_KEYS = 40;
export const MAX_TERM_CHECKOUT_SEATS = PER_KEY * MAX_KEYS;

const pack = (uuid: string) => Buffer.from(uuid.replace(/-/g, ''), 'hex').toString('base64url');

const unpack = (short: string) => {
  const h = Buffer.from(short, 'base64url').toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** The metadata entries naming these seats. Throws rather than list only some of them. */
export function termSeatMetadata(seatIds: string[]): Record<string, string> {
  if (seatIds.length > MAX_TERM_CHECKOUT_SEATS) {
    throw new Error(`Too many sessions for one payment (${seatIds.length}).`);
  }
  const out: Record<string, string> = {};
  for (let i = 0; i * PER_KEY < seatIds.length; i++) {
    out[`${PREFIX}${i}`] = seatIds.slice(i * PER_KEY, (i + 1) * PER_KEY).map(pack).join('');
  }
  return out;
}

/**
 * The seats a session charged, from either form: the term keys above, or the
 * comma-separated `seat_ids` of an ordinary booking. Empty for a session that
 * lists none (opened before this shipped): callers fall back to the group.
 */
export function chargedSeatIds(metadata: Record<string, string> | null | undefined): string[] {
  if (!metadata) return [];
  const short: string[] = [];
  for (let i = 0; metadata[`${PREFIX}${i}`]; i++) {
    short.push(...(metadata[`${PREFIX}${i}`].match(/.{22}/g) ?? []));
  }
  if (short.length > 0) return short.map(unpack);
  return (metadata.seat_ids ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
