/**
 * Meta (Facebook / Instagram) Pixel: tells Meta what a visitor did here after
 * tapping an ad, so Ads Manager can report bookings per ad. See docs/meta-pixel.md.
 *
 * OFF unless VITE_META_PIXEL_ID is set. Then it runs for:
 *  - testers: a browser tab opened with ?pixeltest=1, on any site, until it is closed;
 *  - on the live site's hostnames, whoever VITE_META_PIXEL_AUDIENCE names: "meta" is visitors
 *    who arrived from Facebook or Instagram in the last 7 days, "everyone" is everyone. The
 *    test site builds from the same .env.production, and its practice bookings must not
 *    count as real purchases.
 * For anybody else Meta's script is never even fetched, so Meta does not learn of the visit.
 *
 * What may be sent is deliberately narrow: the page path, the activity's slug,
 * ad-campaign parameters, and an amount paid. Never a name, email, child, date,
 * venue or Stripe id. Two things in Meta's stock snippet would break that:
 *  - it reads forms and buttons by itself ("autoConfig") - switched off;
 *  - it sends the full page address, and /booked carries the class, time and
 *    venue in its query string - so each call is made under a cleaned address.
 *
 * Best effort throughout: blocked or failed, the page must never notice.
 */
import { getParam, onNavigate, routePath } from "./nav";

type Fbq = {
  (...args: unknown[]): void;
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[];
  push: unknown;
  loaded: boolean;
  version: string;
  disablePushState?: boolean;
  allowDuplicatePageViews?: boolean;
};
type PixelWindow = Window & { fbq?: Fbq; _fbq?: Fbq };

const PIXEL_ID = ((import.meta.env.VITE_META_PIXEL_ID as string | undefined) ?? "").trim();
const HOSTS = ((import.meta.env.VITE_META_PIXEL_HOSTS as string | undefined) || "babybrain.sg,www.babybrain.sg")
  .split(",")
  .map((h) => h.trim());

const AUDIENCE = import.meta.env.VITE_META_PIXEL_AUDIENCE as string | undefined;

const FROM_META_KEY = "bb:fromMeta";
const FROM_META_DAYS = 7;
const META_SOURCES = new Set(["facebook", "instagram", "fb", "ig", "meta"]);

/** Whether this visitor came from Facebook or Instagram, now or within the last 7 days on this browser,
 *  so a parent who taps an ad today and books on Thursday still counts. */
function cameFromMeta(): boolean {
  const now = !!getParam("fbclid") || META_SOURCES.has((getParam("utm_source") ?? "").trim().toLowerCase());
  try {
    if (now) localStorage.setItem(FROM_META_KEY, String(Date.now()));
    return Date.now() - Number(localStorage.getItem(FROM_META_KEY) ?? 0) < FROM_META_DAYS * 86_400_000;
  } catch {
    return now;
  }
}

const TEST_KEY = "bb:pixelTest";

/** Whether this tab was opened for testing. Kept for the tab, so it survives the trip to Stripe and back. */
function isTester(): boolean {
  try {
    if (getParam("pixeltest") === "1") sessionStorage.setItem(TEST_KEY, "1");
    return sessionStorage.getItem(TEST_KEY) === "1";
  } catch {
    return false;
  }
}
const TESTER = isTester();

const ON =
  /^\d+$/.test(PIXEL_ID) &&
  (TESTER ||
    (HOSTS.includes(window.location.hostname) && (AUDIENCE === "everyone" || (AUDIENCE === "meta" && cameFromMeta()))));
const enabled = () => ON;

/** Account pages: nothing an ad report needs, so Meta isn't told about visits to them. */
const PRIVATE_PAGES = new Set(["/login", "/forgot-password", "/reset-password", "/profile", "/edit-profile"]);

/** The only query parameters Meta may see. fbclid is Meta's own ad-click id. */
const AD_PARAMS = ["fbclid", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];

/** The current address with everything but the allowed parameters removed. */
function cleanUrl(): string {
  const from = new URLSearchParams(window.location.search);
  const keep = new URLSearchParams();
  for (const name of routePath() === "/activity" ? ["slug", ...AD_PARAMS] : AD_PARAMS) {
    const value = from.get(name);
    if (value) keep.set(name, value);
  }
  const query = keep.toString();
  return window.location.pathname + (query ? `?${query}` : "");
}

/** Runs `fn` with the address bar briefly set to `url`, and the previous page's address (which Meta also
 *  sends) cut to its site. Synchronous, so nothing is painted or re-rendered. */
function underUrl(url: string, fn: () => void) {
  const real = window.location.pathname + window.location.search + window.location.hash;
  const state = window.history.state;
  const referrer = document.referrer ? new URL(document.referrer).origin + "/" : "";
  Object.defineProperty(document, "referrer", { configurable: true, get: () => referrer });
  if (real !== url) window.history.replaceState(state, "", url);
  try {
    fn();
  } finally {
    if (real !== url) window.history.replaceState(state, "", real);
    // Removes only the override above; the browser's own value shows again.
    delete (document as { referrer?: string }).referrer;
  }
}

// Calls made before Meta's script is ready, each with the address it happened on.
let pending: Array<{ url: string; args: unknown[] }> | null = [];

function send(...args: unknown[]) {
  if (!enabled()) return;
  try {
    const url = cleanUrl();
    if (pending) pending.push({ url, args });
    else underUrl(url, () => (window as PixelWindow).fbq?.(...args));
  } catch {
    /* best effort */
  }
}

/** Meta's base code, minus the parts described at the top. Call once the page is idle. */
export function loadMetaPixel() {
  const w = window as PixelWindow;
  if (!enabled() || w.fbq) return;
  const fbq = function (...args: unknown[]) {
    if (fbq.callMethod) fbq.callMethod(...args);
    else fbq.queue.push(args);
  } as Fbq;
  fbq.queue = [];
  fbq.push = fbq;
  fbq.loaded = true;
  fbq.version = "2.0";
  // We report page changes ourselves (below); Meta's own listener would send the full address.
  fbq.disablePushState = true;
  // With that listener off, Meta otherwise drops every PageView after the first.
  fbq.allowDuplicatePageViews = true;
  w.fbq = fbq;
  w._fbq ??= fbq;

  const script = document.createElement("script");
  script.async = true;
  script.src = "https://connect.facebook.net/en_US/fbevents.js";
  script.onload = () => {
    try {
      underUrl(cleanUrl(), () => {
        fbq("set", "autoConfig", false, PIXEL_ID);
        fbq("init", PIXEL_ID);
      });
      // init fetches this pixel's settings file, and until it arrives Meta holds every event and only
      // then reads the address - the real one, not the cleaned one. So hold them here until it is in.
      // If Meta ever changes how that file loads, nothing is sent, rather than the full address.
      document
        .querySelector(`script[src*="/signals/config/${PIXEL_ID}"]`)
        ?.addEventListener("load", () => {
          const calls = pending ?? [];
          pending = null;
          for (const { url, args } of calls) underUrl(url, () => fbq(...args));
        });
    } catch {
      /* best effort */
    }
  };
  document.head.appendChild(script);
}

let lastPage = "";
function trackPage() {
  if (PRIVATE_PAGES.has(routePath())) {
    lastPage = "";
    return;
  }
  const slug = routePath() === "/activity" ? getParam("slug") : null;
  // Explore rewrites its query on every filter tap; that is still one page.
  const page = `${routePath()}|${slug ?? ""}`;
  if (page === lastPage) return;
  lastPage = page;
  send("track", "PageView");
  if (slug) send("track", "ViewContent", { content_type: "product", content_ids: [slug] });
}

/** Reports this page and every later in-app page change. */
export function installMetaPixelPages() {
  if (!enabled()) return;
  trackPage();
  onNavigate(trackPage);
}

export function trackSignUp() {
  send("track", "CompleteRegistration");
}

/** What /api/stripe/reconcile adds once Stripe says the money arrived. */
interface PaidCheckout {
  kind: string;
  amount_cents: number;
  currency: string;
}

const COUNTED_KEY = "bb:pixelCounted";

/** True the first time a checkout is seen on this device, so a refreshed page isn't a second sale. */
function firstTime(checkoutId: string): boolean {
  try {
    const seen = JSON.parse(localStorage.getItem(COUNTED_KEY) ?? "[]") as string[];
    if (seen.includes(checkoutId)) return false;
    localStorage.setItem(COUNTED_KEY, JSON.stringify([...seen, checkoutId].slice(-30)));
  } catch {
    /* storage blocked: count it */
  }
  return true;
}

/**
 * Called by apiPost with every successful response. Every checkout in the app
 * starts and is settled through it, so watching here covers classes, terms,
 * packs, event tickets, extra people and Plus without a call in each page.
 */
export function trackApiResult(path: string, body: unknown, result: unknown) {
  if (!enabled()) return;
  try {
    const url = (result as { url?: unknown } | null)?.url;
    if (typeof url === "string" && url.startsWith("https://checkout.stripe.com/")) {
      send("track", "InitiateCheckout");
      return;
    }
    if (path !== "/api/stripe/reconcile") return;
    const paid = (result as { paid?: PaidCheckout } | null)?.paid;
    const checkoutId = (body as { session_id?: string } | null)?.session_id;
    if (!paid || !checkoutId || !firstTime(checkoutId)) return;
    send("track", paid.kind === "customer_subscription" ? "Subscribe" : "Purchase", {
      value: paid.amount_cents / 100,
      currency: paid.currency.toUpperCase(),
    });
  } catch {
    /* best effort */
  }
}
