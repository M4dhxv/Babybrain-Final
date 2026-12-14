import { oneMapSearch, type OneMapResult } from './onemap';

/** Singapore postal code → coordinates via OneMap (needs a OneMap token, see lib/onemap.ts). */
export async function geocodePostalCode(postalCode: string): Promise<{
  latitude: number;
  longitude: number;
  address: string | null;
} | null> {
  const data = await oneMapSearch(postalCode);
  const hit = data?.results[0];
  if (!hit) return null;
  const latitude = parseFloat(hit.LATITUDE);
  const longitude = parseFloat(hit.LONGITUDE);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude, address: hit.ADDRESS ?? null };
}

export interface AddressGeocode {
  postalCode: string;
  latitude: number;
  longitude: number;
}

type OneMapHit = OneMapResult;

/** Which OneMap result, if any, is safely THE place a street address names. A wrong place is worse than none
 *  (it puts a class on someone else's map pin), so a hit is only taken when OneMap found exactly one, or when
 *  the first one has the address's own block number and the address's road name inside its road. */
export function pickAddressHit(address: string, found: number, results: OneMapHit[]): AddressGeocode | null {
  const hit = results[0];
  if (!hit || !/^\d{6}$/.test(hit.POSTAL ?? '')) return null;
  let ok = found === 1 && results.length === 1;
  if (!ok) {
    const m = address.trim().match(/^(\d+[A-Za-z]?)\s+(.+)$/);
    if (m && (hit.BLK_NO ?? '').toUpperCase() === m[1].toUpperCase()) {
      // "Prince Charles Cres" -> prince, charles (the last word is usually an abbreviation of the road type).
      const words = m[2].toLowerCase().split(/[^a-z]+/).filter(Boolean);
      const road = (hit.ROAD_NAME ?? '').toLowerCase();
      const need = words.slice(0, Math.max(1, words.length - 1));
      ok = need.length > 0 && need.every((w) => road.includes(w));
    }
  }
  const latitude = parseFloat(hit.LATITUDE);
  const longitude = parseFloat(hit.LONGITUDE);
  if (!ok || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { postalCode: hit.POSTAL as string, latitude, longitude };
}

export interface VenuePlace {
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** Where a venue is, from whatever it was given: its postal code, a postal code written inside the address
 *  ("280 River Valley Road, Singapore, 238321" with the field left empty put a venue with no pin and no area on
 *  the map), or failing both a street address OneMap names unambiguously. Never throws; every part is null when
 *  nothing could be placed, so a caller saves what it has rather than blocking on a lookup. */
export async function geocodeVenue(address: string | null, postalCode: string | null): Promise<VenuePlace> {
  const given = postalCode?.trim() ?? '';
  const code = /^\d{6}$/.test(given) ? given : (address?.match(/(?<!\d)\d{6}(?!\d)/)?.[0] ?? null);
  if (code) {
    const hit = await geocodePostalCode(code);
    return { postalCode: code, latitude: hit?.latitude ?? null, longitude: hit?.longitude ?? null };
  }
  if (address) {
    const hit = await geocodeAddress(address);
    if (hit) return { postalCode: hit.postalCode, latitude: hit.latitude, longitude: hit.longitude };
  }
  return { postalCode: postalCode?.trim() || null, latitude: null, longitude: null };
}

/** A Singapore street address ("103 Prince Charles Cres, Singapore") -> postal code and coordinates via OneMap,
 *  for a venue Wix sent without a postal code. Null when OneMap is unreachable or the match isn't certain. */
export async function geocodeAddress(address: string): Promise<AddressGeocode | null> {
  const query = address.replace(/,?\s*singapore(\s+\d{6})?\s*$/i, '').trim();
  if (!query) return null;
  const data = await oneMapSearch(query);
  return data ? pickAddressHit(query, data.found, data.results) : null;
}
