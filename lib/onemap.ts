/**
 * OneMap (Singapore Land Authority) Search API, with its access token.
 *
 * OneMap's Search API used to be open. It now answers every request without an
 * `Authorization` token with 401 Unauthorized. Our geocoders treated that like
 * "postal code not found" and saved venues without coordinates, which is how
 * every venue saved from 2 Dec 2026 on came to have no map pin (Makers' Club,
 * Little Blue Chair's Botanic Gardens, Beyond Speech, Muckypups).
 *
 * A token comes from POST /api/auth/post/getToken with the email and password
 * of a (free) OneMap account and lasts 3 days. Set ONEMAP_EMAIL and
 * ONEMAP_PASSWORD and this fetches one on first use, caches it per server
 * instance, and fetches a new one shortly before it expires or when OneMap
 * rejects it. ONEMAP_TOKEN, a token pasted in by hand, also works, but expires
 * after 3 days, so it is only for a quick test.
 *
 * Never throws. A failed lookup returns null, and an auth failure is logged
 * loudly, because a silent one is exactly what hid this for a week.
 */

const BASE = 'https://www.onemap.gov.sg';

export interface OneMapResult {
  BLK_NO?: string;
  ROAD_NAME?: string;
  BUILDING?: string;
  ADDRESS?: string;
  POSTAL?: string;
  LATITUDE: string;
  LONGITUDE: string;
}

export interface OneMapSearch {
  found: number;
  results: OneMapResult[];
}

let cached: { token: string; expiresAt: number } | null = null;
let pending: Promise<string | null> | null = null;

async function fetchToken(): Promise<string | null> {
  const email = process.env.ONEMAP_EMAIL?.trim();
  const password = process.env.ONEMAP_PASSWORD;
  if (!email || !password) {
    const manual = process.env.ONEMAP_TOKEN?.trim();
    if (manual) return manual;
    console.error('[onemap] ONEMAP_EMAIL / ONEMAP_PASSWORD are not set: venues will be saved without map pins.');
    return null;
  }
  try {
    const res = await fetch(`${BASE}/api/auth/post/getToken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.error(`[onemap] getToken failed: HTTP ${res.status}. Venues will be saved without map pins.`);
      return null;
    }
    const data = (await res.json()) as { access_token?: string; expiry_timestamp?: string | number };
    if (!data.access_token) {
      console.error('[onemap] getToken returned no access_token.');
      return null;
    }
    // expiry_timestamp is UNIX seconds. Renew an hour early; if it's missing, assume the documented 3 days.
    const exp = Number(data.expiry_timestamp);
    const expiresAt = (Number.isFinite(exp) && exp > 0 ? exp * 1000 : Date.now() + 3 * 864e5) - 36e5;
    cached = { token: data.access_token, expiresAt };
    return data.access_token;
  } catch (e) {
    console.error('[onemap] getToken error:', e instanceof Error ? e.message : e);
    return null;
  }
}

async function getToken(forceNew = false): Promise<string | null> {
  if (forceNew) cached = null;
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  // One token request at a time, however many venues are being geocoded at once.
  pending ??= fetchToken().finally(() => {
    pending = null;
  });
  return pending;
}

/** Search OneMap for a postal code, address or place name. Null when OneMap can't be reached or rejects us. */
export async function oneMapSearch(searchVal: string, timeoutMs = 5000): Promise<OneMapSearch | null> {
  const term = searchVal.trim();
  if (!term) return null;
  const url =
    `${BASE}/api/common/elastic/search` +
    `?searchVal=${encodeURIComponent(term)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getToken(attempt > 0);
    if (!token) return null;
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', Authorization: token },
        signal: AbortSignal.timeout(timeoutMs),
      });
      // A token OneMap no longer accepts (expired early, revoked): get a new one and try once more.
      if ((res.status === 401 || res.status === 403) && attempt === 0) continue;
      if (!res.ok) {
        console.error(`[onemap] search failed: HTTP ${res.status}`);
        return null;
      }
      const data = (await res.json()) as { found?: number; results?: OneMapResult[] };
      return { found: data.found ?? 0, results: data.results ?? [] };
    } catch {
      return null;
    }
  }
  return null;
}
