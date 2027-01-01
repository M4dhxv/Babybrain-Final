import { useSyncExternalStore } from "react";

/** In production a Next rewrite serves these routes from `/` (see
 *  next.config.mjs); the standalone Vite dev server only knows its `/app/`
 *  base, so dev needs the prefix — same split as the pathname-stripping in
 *  App() and the asset paths elsewhere. */
function prefixed(path: string) {
  const prefix = import.meta.env.DEV ? import.meta.env.BASE_URL : "/";
  return prefix + path.replace(/^\//, "");
}

/** The routes App() actually renders. A link to anything else — /auth/*,
 *  /vendor/*, /api/*, an external host — must be a real browser navigation,
 *  so the click interceptor and `goTo` leave those alone. Keep this in step
 *  with the switch in App(). */
const SPA_ROUTES = new Set([
  "/",
  "/login",
  "/forgot-password",
  "/reset-password",
  "/pricing",
  "/payment",
  "/book",
  "/booked",
  "/about",
  "/onboarding",
  "/matches",
  "/explore",
  "/activity",
  "/profile",
  "/edit-profile",
  "/contact",
  "/terms",
  "/privacy",
]);

/** Routes a parent should never be sent "back" to after logging in. */
const NO_RETURN_ROUTES = new Set(["/", "/login", "/forgot-password", "/reset-password", "/onboarding"]);

/** The login URL that returns to the page the parent is on now. Any "log in to
 *  do X" entry point (heart, chat, review, upgrade, header button) should use
 *  this: a bare `/login` drops the destination and LoginPage falls back to
 *  /profile, so the parent ends up somewhere they didn't ask for. Call it at
 *  click/render time, not module load, so it reads the current URL. */
export function loginUrl(): string {
  if (NO_RETURN_ROUTES.has(routePath())) return "/login";
  const dest = routePath() + window.location.search + window.location.hash;
  return `/login?next=${encodeURIComponent(dest)}`;
}

const LOGIN_NEXT_KEY = "bb:loginNext";
const LOGIN_NEXT_MAX_AGE_MS = 30 * 60 * 1000;

/** Same-origin relative paths only. "//host" would be an open redirect, and so
 *  would "/\host" (browsers read a backslash as a slash) and "/<tab>/host"
 *  (tabs and newlines are dropped from a URL), so neither a backslash nor a
 *  control character is allowed anywhere. */
export function isSafeNext(next: string | null | undefined): next is string {
  return !!next && /^\/(?![/\\])/.test(next) && !/[\\\u0000-\u001f\u007f]/.test(next);
}

/** Remembers where a logged-out parent was heading, beyond the URL's own `?next=`.
 *  An installed iPhone app is killed while it sits in the background (a trip to
 *  the password manager, Mail or Messages is enough) and cold-starts on
 *  `start_url` with no query string and an empty sessionStorage, so the
 *  `?next=` on /login was gone by the time they signed in and they landed on
 *  /profile. localStorage outlives that; the short life keeps an old intention
 *  from steering a much later, unrelated login. */
export function rememberLoginNext(next: string): void {
  if (!isSafeNext(next)) return;
  try {
    localStorage.setItem(LOGIN_NEXT_KEY, JSON.stringify({ next, at: Date.now() }));
  } catch {
    // Storage blocked: the URL's `?next=` still works while the page stays open.
  }
}

/** The remembered destination, if a fresh one is waiting. Pure read. */
export function peekLoginNext(): string | null {
  try {
    const d = JSON.parse(localStorage.getItem(LOGIN_NEXT_KEY) ?? "null") as { next?: string; at?: number } | null;
    if (!d || !isSafeNext(d.next) || typeof d.at !== "number" || Date.now() - d.at > LOGIN_NEXT_MAX_AGE_MS) return null;
    return d.next;
  } catch {
    return null;
  }
}

export function clearLoginNext(): void {
  try {
    localStorage.removeItem(LOGIN_NEXT_KEY);
  } catch {
    // ignore
  }
}

/** Strip the dev `/app` base and any trailing slash. */
function normalisePath(pathname: string): string {
  return pathname.replace(/^\/app(?=\/|$)/, "").replace(/\/$/, "") || "/";
}

/** The current route, dev `/app` base and trailing slash stripped. The Vite
 *  dev server serves this SPA under /app/ while production rewrites it to the
 *  bare path, so anything branching on the route normalises both. */
export function routePath(): string {
  return normalisePath(window.location.pathname);
}

/** A `?name=` query param off the current URL, or null. */
export function getParam(name: string): string | null {
  return new URLSearchParams(window.location.search).get(name);
}

/**
 * Scroll to an element that may not exist yet. The browser resolves a hash
 * before the SPA has mounted and content often arrives a frame or two later
 * still, so a single delayed shot silently misses. Polls briefly, then gives
 * up quietly. Returns a cleanup for useEffect. Jumps rather than animates —
 * someone on a deep link hasn't scrolled anywhere, and `behavior:"smooth"` is
 * ignored in some environments.
 */
export function scrollToWhenReady(id: string, tries = 40, everyMs = 100): () => void {
  let n = 0;
  const timer = window.setInterval(() => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "auto", block: "start" });
      window.clearInterval(timer);
    } else if (++n > tries) {
      window.clearInterval(timer);
    }
  }, everyMs);
  return () => window.clearInterval(timer);
}

/**
 * Every page sits under PageShell's `<header class="sticky top-0 ...">`
 * (ui.tsx) — real screen space the browser's own `scrollIntoView` has no
 * idea is there. Asking it for `block: "start"` lands the target's top edge
 * exactly at the scroll container's top, which is then the first thing the
 * sticky header draws over: the row ends up scrolled *past*, showing only
 * whatever peeks out beneath the header, not hidden by too little scroll but
 * by scrolling exactly as far as asked and then something else covering the
 * result. This measures the header itself (one `<header>` per page, so no
 * selector to keep in sync by hand) and scrolls by plain arithmetic instead,
 * so the target's own top can never land underneath it.
 */
function scrollRowIntoView(el: HTMLElement, position: "start" | "center" | "end") {
  const headerH = document.querySelector("header")?.getBoundingClientRect().height ?? 0;
  const rect = el.getBoundingClientRect();
  const viewportH = window.innerHeight;
  const visibleH = viewportH - headerH;
  const pad = 12; // breathing room off the header/viewport edge, not flush against it
  let delta: number;
  if (position === "start") {
    delta = rect.top - headerH - pad;
  } else if (position === "end") {
    delta = rect.bottom - viewportH + pad;
  } else {
    delta = rect.top - headerH - (visibleH - rect.height) / 2;
  }
  // Already fully within the visible (below-header) region — leave it alone
  // rather than nudging by a few px for its own sake.
  if (rect.top >= headerH + pad && rect.bottom <= viewportH - pad) return;
  window.scrollTo({ top: Math.max(0, window.scrollY + delta), behavior: "auto" });
}

/**
 * Like scrollToWhenReady, but for a row inside a list where always aligning
 * to the top can walk the target half off-screen — a row near the bottom of
 * a long list, aligned to the top, leaves the browser trying to put a whole
 * screen's worth of nothing beneath it, which either clips the row against
 * the page's real end or (with more content below) pushes it up against the
 * sticky header. Picks the alignment from the row's position among every
 * other highlightable row on the page (not its raw DOM siblings — a list can
 * render its own non-row chrome, like My Bookings' "Export schedule" button,
 * ahead of the first real row, which threw off a plain sibling-index count):
 * the first row aligns to the top, the last couple align to the bottom,
 * everything else centers — so the target always lands fully inside the
 * visible viewport, below the sticky header (see scrollRowIntoView).
 *
 * Polls for up to 30s by default (a slow list load — e.g. My Bookings' own
 * multi-round-trip fetch — shouldn't outrun a 4-second window and land the
 * parent on an unscrolled page next to the row they came here to see, which
 * is exactly what a too-short poll looked like). `onFound` lets the caller
 * start a highlight animation timer from the moment the row actually
 * appears, not from when this was first called — otherwise a highlight
 * fired eagerly on a fixed timer can finish (and fade back to invisible)
 * before a slow-loading row ever exists to show it on.
 */
export function scrollHighlightIntoView(id: string, onFound?: () => void, tries = 150, everyMs = 200): () => void {
  let n = 0;
  const timer = window.setInterval(() => {
    const el = document.getElementById(id);
    if (el) {
      window.clearInterval(timer);
      const rows = Array.from(document.querySelectorAll('[id^="row-"]'));
      const idx = rows.indexOf(el);
      const position: "start" | "center" | "end" = idx <= 0 ? "start" : idx >= rows.length - 2 ? "end" : "center";
      scrollRowIntoView(el, position);
      onFound?.();
    } else if (++n > tries) {
      window.clearInterval(timer);
    }
  }, everyMs);
  return () => window.clearInterval(timer);
}

/** Whether `pathOrUrl` is a route this SPA renders in place (so a link to it
 *  can be a pushState instead of a full reload). Anything non-relative, or a
 *  path outside the set, returns false. */
export function isSpaRoute(pathOrUrl: string): boolean {
  if (!pathOrUrl.startsWith("/") || pathOrUrl.startsWith("//")) return false;
  const path = pathOrUrl.split("?")[0].split("#")[0];
  return SPA_ROUTES.has(normalisePath(path));
}

const EXPLORE_RETURN_KEY = "bb:exploreReturn";

/** Remembers the last Explore URL (filters and all) a parent had open, so a
 *  "back to results" link from an activity page can return them to the same
 *  filtered view instead of a bare, unfiltered /explore. sessionStorage
 *  rather than the URL itself because the "back to results" link lives on a
 *  different page (/activity) than the state it needs to recall — a fresh
 *  tab starts clean, same as the filters themselves would. */
export function rememberExploreUrl(search: string) {
  try {
    sessionStorage.setItem(EXPLORE_RETURN_KEY, search);
  } catch {
    // Private browsing / storage disabled — the link just falls back to a
    // bare /explore, same as before this existed.
  }
}

/** Where "back to results" should go: the last remembered Explore URL
 *  (filters and all), or a bare /explore if none was recorded this session. */
export function exploreReturnHref(): string {
  try {
    const search = sessionStorage.getItem(EXPLORE_RETURN_KEY);
    return search ? `/explore${search}` : "/explore";
  } catch {
    return "/explore";
  }
}

const EXPLORE_SCROLL_KEY = "bb:exploreScroll";
const EXPLORE_RESTORE_KEY = "bb:exploreRestore";

/** Notes how far down Explore the parent was, for the search they had open.
 *  Called as they leave it (see goTo), before the scroll-to-top that every
 *  fresh page gets would overwrite the answer. */
function saveExploreScroll() {
  try {
    sessionStorage.setItem(
      EXPLORE_SCROLL_KEY,
      JSON.stringify({ search: window.location.search, y: Math.round(window.scrollY) })
    );
  } catch {
    // Storage disabled: Explore just opens at the top, as it always did.
  }
}

/** Asks the next Explore page to reopen where the parent left it. Set by the
 *  activity page's "Back to results" link and by the browser's own back
 *  button or swipe; a plain visit to Explore (the header link) is not a
 *  return, and starts at the top. */
export function requestExploreRestore() {
  try {
    sessionStorage.setItem(EXPLORE_RESTORE_KEY, "1");
  } catch {
    // see saveExploreScroll
  }
}

/** For Explore, on mount: the scroll position to return to, or null. Only
 *  when a return was asked for (see requestExploreRestore) and the search is
 *  the one the position was saved under: a different set of results has
 *  nothing at that offset worth returning to. Reading does not use the
 *  request up (so it is safe to call during render); clearExploreRestore does. */
export function peekExploreRestore(): number | null {
  try {
    if (sessionStorage.getItem(EXPLORE_RESTORE_KEY) !== "1") return null;
    const saved = JSON.parse(sessionStorage.getItem(EXPLORE_SCROLL_KEY) ?? "null") as { search: string; y: number } | null;
    return saved && saved.search === window.location.search && saved.y > 0 ? saved.y : null;
  } catch {
    return null;
  }
}

export function clearExploreRestore() {
  try {
    sessionStorage.removeItem(EXPLORE_RESTORE_KEY);
  } catch {
    // see saveExploreScroll
  }
}

/** Coming BACK to a page (browser back/forward, or "Back to results") should not replay the page's rise-in
 *  animation: the content is already familiar, and rows easing up while the scroll position is being put
 *  back reads as a jerk. This flags the document for a moment so `.bb-reveal` (see styles/index.css) holds
 *  still. It clears itself, and on the next forward navigation. */
let backTimer: number | undefined;
export function markBackNavigation(): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.nav = "back";
  window.clearTimeout(backTimer);
  backTimer = window.setTimeout(() => { delete document.documentElement.dataset.nav; }, 1500);
}
function clearBackNavigation(): void {
  if (typeof document === "undefined") return;
  window.clearTimeout(backTimer);
  delete document.documentElement.dataset.nav;
}

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    // Back / forward onto Explore: the browser tries to restore the scroll
    // itself, but before the results exist to scroll to, so it lands at the
    // top. Have Explore do it once its rows are back.
    if (routePath() === "/explore") requestExploreRestore();
    markBackNavigation();
    emit();
  });
}

/**
 * Navigate to an internal route.
 *
 * By default this is a client-side navigation: `history.pushState` + notify
 * `useLocation` subscribers, so App() re-renders the new page without the
 * browser tearing down and rebooting the whole bundle. Pass `{ hard: true }`
 * for the handful of transitions where a clean slate matters (sign-out,
 * post-login, account deletion) and for anything that isn't a known SPA route
 * (which falls back to a real navigation automatically).
 */
export function goTo(
  path: string,
  opts?: { hard?: boolean; replace?: boolean }
) {
  const url = prefixed(path);
  if (opts?.hard || !isSpaRoute(path)) {
    window.location.href = url;
    return;
  }
  if (routePath() === "/explore") saveExploreScroll();
  clearBackNavigation();
  if (opts?.replace) window.history.replaceState({}, "", url);
  else window.history.pushState({}, "", url);
  // A fresh page starts at the top; back/forward let the browser decide.
  window.scrollTo(0, 0);
  emit();
}

/** Absolute URL for a redirect target handed to something outside this page
 *  (a password-reset email link, an OAuth callback) — same prefix rule. */
export function appUrl(path: string) {
  return `${window.location.origin}${prefixed(path)}`;
}

/**
 * Turn plain internal `<a href="/x">` links into client-side navigations.
 * Every nav in this app is a bare anchor or a `goTo` call, so one delegated
 * listener covers the lot. Left-click only, no modifier keys, same-tab,
 * non-download, root-relative, and a known SPA route — otherwise the browser
 * handles it as normal.
 */
export function installLinkInterception() {
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const anchor = (e.target as HTMLElement | null)?.closest?.("a");
    if (!anchor) return;
    if (anchor.target && anchor.target !== "_self") return;
    if (anchor.hasAttribute("download")) return;
    const href = anchor.getAttribute("href");
    if (!href || !isSpaRoute(href)) return;
    e.preventDefault();
    goTo(href);
  });
}

/**
 * Tapping a push notification while the app is open. The push worker
 * (public/push-sw.js) can only steer a window it controls, and the installed
 * app runs under the app-shell worker (sw.js, scope /app/), so there it brings
 * the app forward and posts the page to open here instead. Paths on this site
 * only.
 */
export function installPushNavigation() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (e: MessageEvent) => {
    const msg = e.data as { type?: unknown; url?: unknown } | null;
    if (msg?.type !== "bb:navigate" || typeof msg.url !== "string" || !isSafeNext(msg.url)) return;
    goTo(msg.url);
  });
  // Messages from the worker are held until the page says it is listening.
  navigator.serviceWorker.startMessages();
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};
/** Calls `cb` after every in-app page change. For code outside React; components use useLocation. */
export const onNavigate = subscribe;

const snapshot = () => window.location.pathname + window.location.search + window.location.hash;

/** Re-renders the caller whenever the route changes (pushState via `goTo`, or
 *  the browser back/forward buttons). App() calls this so its page switch is
 *  reactive; components that read the URL during render get the new value
 *  because App re-rendering re-renders them too. */
export function useLocation(): string {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
