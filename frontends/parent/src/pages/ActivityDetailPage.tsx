import { mapsUrl } from "../lib/share";
import { socialLinks } from "../lib/socialLinks";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Icon,
  PageShell,
  PlusFeatureDialog,
  phoneDigits,
  wixThumbUrl,
} from "../components/ui";
import { ActivityDetailSkeleton } from "../components/Skeletons";
import { ShareButton } from "../components/ShareButton";
import { useActivityDetail, useFavorite, usePlan, isPackOnSale, packExpiryText, isPackBestValue } from "../lib/data";
import { monthlyBillingLive } from "../lib/monthly";
import { supabase } from "../lib/supabase";
import { termHeadlineParts, useTermHeadline, usePackagesOpen } from "../lib/termHeadlines";
import { cacheFetch } from "../lib/queryCache";
import { goTo, loginUrl, getParam, scrollToWhenReady, rememberExploreUrl, exploreReturnHref, requestExploreRestore } from "../lib/nav";
import { sgDateTime, sgDay, sgDayRange, courseStrands, isMultiDay, bookingOpen } from "../lib/schedule";
import { EnrolmentOptions, UpcomingSchedule, type OfferingOneOff, type OfferingPack, type OfferingTerm } from "../components/TermBookingPreview";
import { termsPreviewEnabled } from "../lib/termsPreview";
import { useActivityTerms, flexibleOffering, earlyNow, earlyDateLabel } from "../lib/terms";
import { SessionSchedule } from "../components/SessionSchedule";
import { resolveActivityImages, providerLogoUrl, FALLBACK_LOGO_URL } from "../lib/activityMedia";
import { formatAgeRange, formatDuration } from "../lib/database.types";
import { EnquiryChat } from "../components/EnquiryChat";
import { ClassGroupChat } from "../components/ClassGroupChat";
import { useAuth } from "../auth/AuthProvider";

function PhotoLightbox({
  images,
  index,
  onClose,
  onIndex,
}: {
  images: string[];
  index: number;
  onClose: () => void;
  onIndex: (i: number) => void;
}) {
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") onIndex((index + 1) % images.length);
      if (e.key === "ArrowLeft") onIndex((index - 1 + images.length) % images.length);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, images.length, onClose, onIndex]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/85 p-4"
      // p-4 all round, plus the iPhone home indicator / notch where there is one.
      style={{
        paddingBottom: "calc(1rem + env(safe-area-inset-bottom))",
        paddingLeft: "calc(1rem + env(safe-area-inset-left))",
        paddingRight: "calc(1rem + env(safe-area-inset-right))",
      }}
      onClick={onClose}
    >
      <div className="flex items-center justify-between text-white">
        <span className="text-sm font-bold">{index + 1} / {images.length}</span>
        <button type="button" onClick={onClose} aria-label="Close photos" className="rounded-full p-2 hover:bg-white/10">
          <Icon name="close" className="h-6 w-6" />
        </button>
      </div>
      <div
        className="flex flex-1 touch-pan-y items-center justify-center gap-4"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => {
          swipeStart.current = images.length > 1 && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
        }}
        onTouchEnd={(e) => {
          const s = swipeStart.current;
          swipeStart.current = null;
          if (!s) return;
          const dx = e.changedTouches[0].clientX - s.x;
          const dy = e.changedTouches[0].clientY - s.y;
          // A deliberate sideways swipe, not a tap or a vertical scroll.
          if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
          onIndex(dx < 0 ? (index + 1) % images.length : (index - 1 + images.length) % images.length);
        }}
      >
        {images.length > 1 && (
          <button
            type="button"
            aria-label="Previous photo"
            onClick={() => onIndex((index - 1 + images.length) % images.length)}
            className="shrink-0 rounded-full bg-white/10 p-3 text-white hover:bg-white/20"
          >
            ‹
          </button>
        )}
        <img src={images[index]} alt="" className="max-h-[75vh] max-w-full rounded-[14px] object-contain" />
        {images.length > 1 && (
          <button
            type="button"
            aria-label="Next photo"
            onClick={() => onIndex((index + 1) % images.length)}
            className="shrink-0 rounded-full bg-white/10 p-3 text-white hover:bg-white/20"
          >
            ›
          </button>
        )}
      </div>
      <div className="flex justify-center gap-2 overflow-x-auto pb-2" onClick={(e) => e.stopPropagation()}>
        {images.map((url, i) => (
          <button
            key={url}
            type="button"
            onClick={() => onIndex(i)}
            aria-label={`Photo ${i + 1}`}
            className={`overflow-hidden rounded-[8px] border-2 transition ${i === index ? "border-white" : "border-transparent opacity-60 hover:opacity-100"}`}
          >
            <img src={url} alt="" className="h-12 w-20 object-cover" />
          </button>
        ))}
      </div>
    </div>
  );
}

/** Inline hero carousel. Owns its own position/timer state so a slide change
 *  re-renders only this, not the whole activity page. All slides are decoded
 *  up front (not lazy) so a swipe or auto-advance never waits on a network
 *  fetch or decode mid-transition. */
/**
 * Landscape-logo detection by *content*, not provenance. A vendor's logo can
 * end up anywhere — the dedicated profile-picture field, or (as found in
 * QA: "Physio Down Under" got cropped in the hero) re-uploaded as one of the
 * activity's own custom photos, byte-identical to their logo_url but under a
 * different filename — so comparing URLs (providerLogoUrl) alone can't catch
 * every case. A logo/wordmark is reliably a mark over a large area of one
 * flat, uniform background color; a real photo essentially never is one
 * dominant color across more than half its area. Sampling a downscaled copy
 * of the image and measuring how much of it sits within a small color
 * distance of its single most common color (not the four corners' average —
 * tried that first, and it broke as soon as the mark's art reached one
 * corner, e.g. this exact logo) gives a cheap, general "is this a graphic,
 * not a photo" signal that works for any vendor without needing to know
 * where the image came from. Threshold picked empirically against this
 * provider's own logo/photo pairs: logos landed at 0.63–0.84, real photos at
 * 0.04–0.27 (portrait photos never reach here — the aspect-ratio check below
 * already catches those).
 */
function looksLikeGraphic(el: HTMLImageElement): boolean {
  try {
    const size = 48;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(el, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);
    // Quantize to 16 levels per channel so near-identical pixels (compression
    // noise, anti-aliasing) count as the same color, then find the mode.
    const counts = new Map<string, number>();
    for (let p = 0; p < size * size; p++) {
      const i = p * 4;
      const key = `${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let modeKey = "";
    let modeCount = 0;
    for (const [key, count] of counts) {
      if (count > modeCount) {
        modeKey = key;
        modeCount = count;
      }
    }
    const [mr, mg, mb] = modeKey.split(",").map((n) => Number(n) * 16 + 8);
    let close = 0;
    for (let p = 0; p < size * size; p++) {
      const i = p * 4;
      const dr = data[i] - mr;
      const dg = data[i + 1] - mg;
      const db = data[i + 2] - mb;
      if (dr * dr + dg * dg + db * db < 30 * 30 * 3) close++;
    }
    return close / (size * size) > 0.5;
  } catch {
    // A canvas tainted by a cross-origin image with no CORS headers throws
    // on getImageData — fall back to the aspect-ratio heuristic below rather
    // than guessing. Only ever called on the invisible probe image in
    // HeroSlide, never the one actually shown to the parent — see its own
    // comment for why that split matters.
    return false;
  }
}

/** One hero slide. A landscape photo fills the frame (anchored near the top so faces stay in);
 *  anything that isn't — a logo, a square or portrait picture, a very wide banner — is shown whole
 *  on a soft blurred copy of itself, so a vendor's logo is never cut off. `forceWhole` additionally
 *  covers a *landscape* logo (see providerLogoUrl in activityMedia.ts and looksLikeGraphic above,
 *  which between them catch a landscape logo whether or not it's the provider's own logo_url —
 *  aspect ratio alone can't tell a landscape logo from a landscape photo). */
function HeroSlide({ url, alt, priority, forceWhole, onReady }: { url: string; alt: string; priority: boolean; forceWhole?: boolean; onReady?: (url: string) => void }) {
  // Whole-vs-cropped (object-contain+blurred-backdrop vs object-cover) used to
  // be decided from two separate async signals (a naturalWidth/Height ratio
  // measured off the full-size <img> itself, and a `looksLikeGraphic` probe)
  // that each resolved after first paint. That meant every slide painted
  // once in the *wrong* mode — cropped by default — then flipped to whole
  // the instant either signal landed, which is exactly the flicker QA saw on
  // resized/logo images opening the activity page. Now both signals come off
  // one small probe image, and the real slide doesn't mount until that probe
  // resolves (or `forceWhole` already answers the question synchronously),
  // so there's only ever one paint of the real image, in the right mode.
  const [meta, setMeta] = useState<{ ratio: number; isGraphic: boolean } | null>(null);
  // A Wix CDN response missing (or inconsistent about) CORS headers, a
  // throttled request, a since-deleted source file — none of that is under
  // this app's control, and this is the actual hero photo, not a card
  // thumbnail with 50 siblings to fall back on visually. `broken` guarantees
  // it degrades to the brand mark instead of a permanently blank hero.
  const [broken, setBroken] = useState(false);
  // Which image source has finished loading, so the photo can fade in (and a
  // changed source fades in again) rather than popping in over the placeholder.
  const [shownSrc, setShownSrc] = useState<string | null>(null);

  // Pixel-samples a separate, invisible copy purely to tell a logo/wordmark
  // from a photo (looksLikeGraphic), and doubles as the ratio measurement —
  // never the visible <img> below. This used to run `crossOrigin="anonymous"`
  // on that visible image instead: a request tagged `crossorigin` isn't just
  // unreadable to canvas if the response lacks a matching CORS header, per
  // the spec it fails to load at all, same as a broken URL. Wix's CDN
  // answering that inconsistently (an edge cache miss, a throttled anonymous
  // fetch, a plain missing header on some path) is exactly what "the hero
  // image sometimes doesn't render" looks like from here — this probe can
  // fail freely instead, since its only job is a cosmetic whole-vs-cropped
  // decision that already falls back to "cropped" below when it can't tell.
  useEffect(() => {
    if (url === FALLBACK_LOGO_URL || forceWhole) return;
    let cancelled = false;
    const probe = new Image();
    probe.crossOrigin = "anonymous";
    probe.onload = () => {
      if (cancelled || !probe.naturalWidth || !probe.naturalHeight) return;
      setMeta({ ratio: probe.naturalWidth / probe.naturalHeight, isGraphic: looksLikeGraphic(probe) });
    };
    probe.onerror = () => {
      if (!cancelled) setMeta({ ratio: 1, isGraphic: false });
    };
    probe.src = wixThumbUrl(url, 64, 64);
    // The real photo waits for this probe, so a probe that is merely slow (a
    // phone on a weak connection pulling a full-size original, since only Wix
    // images get a 64px rendition) must not hold the photo back for as long as
    // the probe takes. Past 2.5s, stop waiting and show the photo whole
    // (object-contain), which can never crop a logo, the safe answer when unsure.
    const giveUp = window.setTimeout(() => {
      if (!cancelled) setMeta((m) => m ?? { ratio: 1, isGraphic: false });
    }, 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(giveUp);
    };
  }, [url, forceWhole]);

  // Tells the carousel this slide is on screen for real (photo loaded, or it
  // has settled on the brand mark), so its auto-advance timer only starts then.
  const settled = url === FALLBACK_LOGO_URL || broken || shownSrc !== null;
  useEffect(() => {
    if (settled) onReady?.(url);
  }, [settled, url]); // eslint-disable-line react-hooks/exhaustive-deps

  if (url === FALLBACK_LOGO_URL || broken) {
    return <img src={FALLBACK_LOGO_URL} alt={alt} width={860} height={305} decoding="async" loading="eager" className="h-[305px] w-full shrink-0 bg-[#F3EDF0] object-contain p-12" />;
  }
  if (!forceWhole && !meta) {
    return <div className="h-[305px] w-full shrink-0 animate-pulse bg-[#F3EDF0]" />;
  }
  const whole = forceWhole || (meta ? meta.isGraphic || meta.ratio < 1.4 || meta.ratio > 3.6 : false);
  // The display box is 860x305 (see the grid column width this sits in); a
  // Wix original is routinely 1500px+, so this was downloading many times
  // the bytes it shows. `/v1/fit/` never crops, so the probe's ratio and
  // looksLikeGraphic still see the same aspect ratio. The blurred backdrop is
  // scaled up and blurred into mush regardless, so it gets a far smaller
  // rendition.
  const heroSrc = wixThumbUrl(url, 1000, 360);
  return (
    <div className="relative h-[305px] w-full shrink-0 overflow-hidden bg-[#F3EDF0]">
      {whole && (
        <img src={wixThumbUrl(url, 64, 64)} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-50 blur-2xl" />
      )}
      <img
        src={heroSrc}
        alt={alt}
        width={860}
        height={305}
        decoding="async"
        fetchPriority={priority ? "high" : "auto"}
        loading="eager"
        onError={() => setBroken(true)}
        // Already decoded (cache hit) shows at once; otherwise it fades in when
        // it lands, rather than popping in over the grey placeholder.
        ref={(el) => { if (el?.complete && el.naturalWidth > 0) setShownSrc(heroSrc); }}
        onLoad={() => setShownSrc(heroSrc)}
        className={`relative h-full w-full transition-opacity duration-300 ease-out ${shownSrc === heroSrc ? "opacity-100" : "opacity-0"} ${whole ? "object-contain" : "object-cover object-[center_15%]"}`}
      />
    </div>
  );
}

const HeroCarousel = memo(function HeroCarousel({
  images,
  logoUrl,
  title,
  resetKey,
  onOpen,
}: {
  images: string[];
  /** The vendor's own logo_url, if it's one of `images` — never cropped, whatever its shape. */
  logoUrl?: string | null;
  title: string;
  resetKey: string | undefined;
  onOpen: (index: number) => void;
}) {
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  // Slides whose photo has actually loaded. The pill's timer used to run from
  // the moment the page opened, so on a slow connection it kept ticking (and
  // flipping slides) while the photo was still a blurred placeholder.
  const [ready, setReady] = useState<ReadonlySet<string>>(() => new Set());
  const markReady = useCallback((u: string) => setReady((p) => (p.has(u) ? p : new Set(p).add(u))), []);
  const touchStartX = useRef<number | null>(null);
  const count = images.length;
  // `images` is a fresh array every parent render; key effects on content.
  const imagesKey = images.join("|");
  // Auto-advances survive hover/touch pauses, so the one lap is a total
  // across the visit, not restarted each time the pointer leaves.
  const ticks = useRef(0);
  useEffect(() => {
    setAt(0);
    ticks.current = 0;
  }, [resetKey]);
  // Makes exactly one full lap through the photos, then stops back on the
  // first rather than cycling forever. The pill's shade fill is the timer:
  // its 3s animation ending is what advances the slide, so the fill and the
  // photo change can't drift apart, and a hover/touch pause (which pauses
  // the animation) holds both. Keyed by slide, so a manual step restarts it.
  const autoplaying = count > 1 && ticks.current < count && ready.has(images[at % count]);
  const advance = () => {
    ticks.current += 1;
    setAt((i) => (i + 1) % count);
  };
  // Warm the decode cache for every slide so none paints late — at the same
  // resized rendition HeroSlide actually renders, not the full original.
  useEffect(() => {
    if (count <= 1) return;
    images.forEach((url) => {
      const img = new Image();
      img.src = wixThumbUrl(url, 1000, 360);
      img.decode?.().catch(() => {});
    });
  }, [imagesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = (d: number) => setAt((i) => (i + d + count) % count);
  return (
    <div
      className="relative overflow-hidden rounded-[18px]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={(e) => {
        if (count <= 1) return;
        touchStartX.current = e.touches[0].clientX;
        setPaused(true);
      }}
      onTouchEnd={(e) => {
        const startX = touchStartX.current;
        touchStartX.current = null;
        setPaused(false);
        if (startX == null || count <= 1) return;
        // A real swipe, not a tap that barely drifted — 40px is
        // comfortably past finger jitter on a phone.
        const deltaX = e.changedTouches[0].clientX - startX;
        if (deltaX <= -40) step(1);
        else if (deltaX >= 40) step(-1);
      }}
    >
      <div
        className="flex h-[305px] transition-transform duration-500 ease-out will-change-transform"
        style={{ transform: `translate3d(-${(at % count) * 100}%, 0, 0)` }}
      >
        {images.map((url, i) => (
          <HeroSlide key={url} url={url} alt={i === 0 ? title : ""} priority={i === 0} forceWhole={url === logoUrl} onReady={markReady} />
        ))}
      </div>
      {count > 1 && (
        <div className="absolute right-3 top-3 flex gap-2">
          <button
            type="button"
            onClick={() => step(-1)}
            aria-label="Previous photo"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-black/35 text-white transition hover:bg-black/55"
          >
            <Icon name="chevron" className="h-4 w-4 rotate-180" />
          </button>
          <button
            type="button"
            onClick={() => step(1)}
            aria-label="Next photo"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-black/35 text-white transition hover:bg-black/55"
          >
            <Icon name="chevron" className="h-4 w-4" />
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={() => onOpen(at)}
        className="absolute bottom-3 right-3 flex items-center gap-1.5 overflow-hidden rounded-full bg-white/95 px-3.5 py-2 text-[13px] font-bold text-baby-ink shadow-soft transition hover:bg-white"
      >
        {autoplaying && (
          <span
            key={`${resetKey}-${at}-${ticks.current}`}
            aria-hidden="true"
            onAnimationEnd={advance}
            className="bb-hero-timer pointer-events-none absolute inset-0 origin-left bg-baby-ink/15"
            style={{ animationPlayState: paused ? "paused" : "running" }}
          />
        )}
        <Icon name="open" className="relative h-3.5 w-3.5" />{" "}
        <span className="relative">{count > 1 ? `${at + 1} / ${count}` : "View photo"}</span>
      </button>
    </div>
  );
}, (a, b) => a.images.join("|") === b.images.join("|") && a.logoUrl === b.logoUrl && a.title === b.title && a.resetKey === b.resetKey && a.onOpen === b.onOpen);

/** A chat CTA that greys out — with the reason on hover — when messaging isn't
 *  available: either the parent is on Free, or the provider isn't integrated
 *  with BabyBrain so there's nothing to open. */
function ChatButton({
  icon,
  label,
  disabledReason,
  onOpen,
}: {
  icon: string;
  label: string;
  disabledReason: string | null;
  onOpen: () => void;
}) {
  if (disabledReason) {
    return (
      <span
        title={disabledReason}
        className="mt-2.5 flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-[11px] border border-[#EBE3E5] bg-[#FAF7F7] px-4 py-2.5 text-[13px] font-extrabold leading-none text-[#6D7486]"
      >
        <Icon name={icon} className="h-4 w-4" /> {label} <Icon name="lock" className="h-3.5 w-3.5" />
      </span>
    );
  }
  return (
    <Button variant="blueOutline" size="sm" className="mt-2.5 w-full" onClick={onOpen}>
      <Icon name={icon} className="h-4 w-4" /> {label}
    </Button>
  );
}

/** One of the direct-contact buttons (WhatsApp / Email / Website).
 *
 *  QA: "Inconsistencies on options on vendor page — Storytime Stretch doesn't
 *  have any of the comms buttons". Each button used to be rendered only when
 *  that provider happened to have that detail on file, so the panel changed
 *  shape from listing to listing. Every listing now shows the same three, and
 *  the ones we have no details for are visibly unavailable instead of absent. */
function ContactLink({
  icon,
  label,
  href,
  tone,
  unavailableReason,
}: {
  icon: string;
  label: string;
  href: string | null;
  tone: { border: string; text: string; hover: string };
  unavailableReason: string;
}) {
  // Three of these across the 295px rail needed 319px, so "Website" was being
  // clipped mid-word. A half-width floor makes them wrap two-up, with the odd
  // one growing to fill its own row.
  const base =
    "inline-flex min-w-[calc(50%-0.25rem)] flex-1 items-center justify-center gap-2 rounded-[11px] border bg-white px-3 py-2.5 text-[13px] font-extrabold leading-none transition";
  if (!href) {
    return (
      <span
        title={unavailableReason}
        className={`${base} cursor-not-allowed border-[#EBE3E5] bg-[#FAF7F7] text-[#6D7486]`}
      >
        <Icon name={icon} className="h-4 w-4" /> {label}
      </span>
    );
  }
  return (
    <a
      href={href}
      {...(href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className={`${base} ${tone.border} ${tone.text} ${tone.hover}`}
    >
      <Icon name={icon} className="h-4 w-4" /> {label}
    </a>
  );
}


/** Reviews shown at first, and how many more each "Show more reviews" press adds. */
const REVIEWS_PAGE = 3;

export default function ActivityDetailPage() {
  const { activity, sessions: allSessions, reviews, courseSpan, eventSoldOut, loading, sessionsLoading, reviewsLoading, error: loadError, reload: reloadDetail } = useActivityDetail(getParam("slug"));
  // Published terms (00243). Their classes are booked through the term, so the
  // ordinary session list leaves them out; the "Upcoming" block lists the terms.
  const spotsBySession = useMemo(() => new Map(allSessions.map((s) => [s.id, s.capacity])), [allSessions]);
  const termsFlag = termsPreviewEnabled() && !!activity && !activity.wix_service_type;
  const { terms: liveTerms, termSessionIds } = useActivityTerms(activity?.id ?? null, termsFlag, spotsBySession);
  const sessions = useMemo(() => allSessions.filter((s) => !termSessionIds.has(s.id)), [allSessions, termSessionIds]);
  // With terms on, the price box leads with trial / single / lowest term.
  const termHeadline = useTermHeadline(activity?.id);
  // Packs are not offered where no running term accepts package credits.
  const packagesOpen = usePackagesOpen(activity?.id);
  const fav = useFavorite(activity?.id);
  const { session } = useAuth();
  const { isPlus } = usePlan();
  const [reviewsShown, setReviewsShown] = useState(REVIEWS_PAGE);
  const [enquiring, setEnquiring] = useState(false);
  const [groupChat, setGroupChat] = useState(false);
  /** Whether this parent holds a live booking on the activity — unlocks the class group chat. */
  const [hasBooking, setHasBooking] = useState(false);
  /** Shown when a free-plan parent taps "Save to favourites". */
  const [favUpgrade, setFavUpgrade] = useState(false);
  const [packNoteId, setPackNoteId] = useState<string | null>(null);
  const [packs, setPacks] = useState<{ id: string; name: string; credits: number; price_cents: number; best_value: boolean; validity_days: number | null; expiry_date: string | null }[]>([]);
  /** The pack tapped here; carried to the booking page as ?pack=, same idea as pickedSessionId below. */
  const [pickedPackId, setPickedPackId] = useState<string | null>(null);
  /** Index of the photo open in the lightbox, or null when it's closed. */
  const [galleryAt, setGalleryAt] = useState<number | null>(null);
  /** The session tapped in the schedule; carried to the booking page as ?session=. */
  const [pickedSessionId, setPickedSessionId] = useState<string | null>(null);
  /** The session timestamp the referring card advertised (Explore's `?at=`,
   *  set from whichever date/time filter was active) — see SessionSchedule's
   *  `preferredSessionAt`. */
  const preferredSessionAt = getParam("at");

  /* The browser resolves the hash before Vite has mounted, and reviews arrive
     asynchronously after that, so #reviews (the post-activity check-in email's
     "leave a review" link — migration 00083) would land at the top of the page.
     Poll briefly for the target, then give up quietly. */
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return;
    return scrollToWhenReady(id);
  }, []);

  const packagesNotOffered =
    activity?.wix_service_type === "EVENT" ||
    activity?.wix_service_type === "COURSE" ||
    activity?.wix_service_type === "APPOINTMENT";
  useEffect(() => {
    if (!activity?.provider_id) return;
    const providerId = activity.provider_id;
    // Shared cache key with BookingPage's identical query (dashboard.tsx) —
    // Explore → listing → Book for the same provider fires this once, not twice.
    cacheFetch(`provider-packages:${providerId}`, 300_000, () =>
      supabase
        .from("packages")
        .select("id, name, credits, price_cents, activity_ids, starts_at, available_until, best_value, validity_days, expiry_date")
        .eq("provider_id", providerId)
        .eq("active", true)
        .then(({ data }) => (data ?? []) as unknown as Array<{ id: string; name: string; credits: number; price_cents: number; activity_ids: string[] | null; starts_at: string | null; available_until: string | null; best_value: boolean; validity_days: number | null; expiry_date: string | null }>)
    ).then((rows) => {
      // Packs are for classes only — never offered on a Wix Event, COURSE or
      // APPOINTMENT (same rule as the booking page's packagesNotOffered).
      if (packagesNotOffered) { setPacks([]); return; }
      setPacks(
        rows
          .filter((p) => !p.activity_ids || p.activity_ids.length === 0 || p.activity_ids.includes(activity.id))
          .filter(isPackOnSale),
      );
    });
  }, [activity?.provider_id, activity?.id, packagesNotOffered]);

  // Hooks stay above the loading / not-found early returns below. This one
  // sat after them once, so the first render (loading) ran one hook fewer than
  // the loaded render and React threw "Rendered more hooks", blanking the page.
  useEffect(() => {
    if (!session || !activity?.id) { setHasBooking(false); return; }
    let live = true;
    supabase
      .from("bookings")
      .select("id, activity_sessions!inner(activity_id)")
      .eq("activity_sessions.activity_id", activity.id)
      .in("status", ["pending", "confirmed", "completed"])
      .limit(1)
      .then(({ data }) => { if (live) setHasBooking((data ?? []).length > 0); });
    return () => { live = false; };
  }, [session, activity?.id]);

  // "Chat with provider" links from the booking page (&chat=1) open the chat on arrival, once, when this
  // parent can use it (the same rules as the Chat with provider button below). Otherwise they land
  // here and the button shows why it is unavailable.
  const chatAutoOpened = useRef(false);
  useEffect(() => {
    if (chatAutoOpened.current || getParam("chat") !== "1" || !activity || !session || !isPlus) return;
    if (activity.external_booking_url || !activity.provider_can_message || !activity.provider_id) return;
    chatAutoOpened.current = true;
    setEnquiring(true);
  }, [activity, session, isPlus]);

  if (loading) {
    return (
      <PageShell active="/explore">
        <ActivityDetailSkeleton />
      </PageShell>
    );
  }
  if (!activity && loadError) {
    return (
      <PageShell active="/explore">
        <main className="mx-auto max-w-[1180px] px-6 py-16 text-center">
          <p className="text-xl font-black">Couldn't load this activity.</p>
          <p className="mt-2 text-sm font-bold text-black/60">Please check your connection and try again.</p>
          <button type="button" onClick={reloadDetail} className="mt-4 rounded-[10px] bg-[#FA4D8D] px-5 py-2.5 text-sm font-black text-white">Try again</button>
          <div className="mt-4"><a href={exploreReturnHref()} onClick={requestExploreRestore} className="font-bold text-baby-pink">← Back to results</a></div>
        </main>
      </PageShell>
    );
  }
  if (!activity) {
    return (
      <PageShell active="/explore">
        <main className="mx-auto max-w-[1180px] px-6 py-16 text-center">
          <p className="text-xl font-black">Activity not found.</p>
          <a href={exploreReturnHref()} onClick={requestExploreRestore} className="font-bold text-baby-pink">← Back to results</a>
        </main>
      </PageShell>
    );
  }
  /** Same URL as the "Book" CTA's href — reused by the "Book" link inline in the
   * selection-confirmation messages below, so tapping either takes the parent
   * to the same place. */
  const bookHref = `/book?slug=${activity.slug}${pickedSessionId ? `&session=${encodeURIComponent(pickedSessionId)}` : ""}${pickedPackId ? `&pack=${encodeURIComponent(pickedPackId)}` : ""}`;

  // Dates past their booking cut-off stay out of the picker (founder, 28 Sep):
  // the server refuses them anyway, so offering one only led to an error.
  const openSessions = sessions.filter((s) =>
    bookingOpen(s.starts_at, s.booking_cutoff_minutes ?? activity.booking_cutoff_minutes)
  );
  // Packs can be spent on the vendor's ordinary dates outside a term even when the term itself
  // doesn't take them (sheet 11 Dec row 103): those sessions aren't gated by the term.
  const packsUsable = packagesOpen || openSessions.length > 0;
  const next = sessions[0];
  const nextMins = next
    ? Math.round((new Date(next.ends_at).getTime() - new Date(next.starts_at).getTime()) / 60000)
    : null;
  // "Each session runs about N minutes" only makes sense for a single class; a
  // multi-day camp is one continuous occurrence and reads as days in the sidebar.
  const durationMins = next && !isMultiDay(next.starts_at, next.ends_at) ? nextMins : null;
  const multiDayNext = !!next && isMultiDay(next.starts_at, next.ends_at);
  // A course's run span — Wix's schedule bounds when known, else first/last
  // visible session (future-only, so it can understate a mid-run course).
  const courseRunRange =
    activity.wix_service_type === "COURSE" && sessions.length > 0
      ? sgDayRange(
          courseSpan?.start ?? sessions[0].starts_at,
          courseSpan?.end ??
            sessions.reduce(
              (m, s) => ((s.ends_at ?? s.starts_at) > m ? (s.ends_at ?? s.starts_at) : m),
              sessions[0].ends_at ?? sessions[0].starts_at
            )
        )
      : null;
  /* The sidebar summarises the next available class, so its price/venue are
     that session's when it overrides them (migration 00074), not the
     activity's defaults. Same session-first, activity-fallback resolution the
     booking page and booking trigger use. */
  const nextPrice = next?.price != null ? Number(next.price) : activity.price != null ? Number(activity.price) : null;
  // The vendor offers trials of an ordinary date (00298). Not said where terms lead the page, or on a Wix class.
  const trialNote =
    activity.offer_trial === true && !activity.wix_service_type && !activity.wix_service_id && !activity.wix_event_id
      ? `${activity.trial_price_cents ? `Trial $${(activity.trial_price_cents / 100).toFixed(2).replace(/\.00$/, "")}` : "Free trial"}, ${(activity.trial_limit ?? 1) > 1 ? `up to ${activity.trial_limit}` : "one"} per child`
      : null;
  // Term enrolment (00243, behind the terms flag): for a class with published
  // terms, lead with what a family can sign up for (each term, the trial or
  // single session) rather than a bare list of sessions. Packages keep their
  // own card beside it.
  const showOfferings = termsFlag && liveTerms.length > 0;
  const money = (n: number) => `$${n % 1 === 0 ? n.toFixed(0) : n.toFixed(2)}`;
  const offeringTerms: OfferingTerm[] = liveTerms.map((t) => {
    if (t.slotMode === "flexible") {
      const all = t.slots.flatMap((s) => s.dates).sort();
      return { key: t.id, name: t.name, range: `${sgDay(all[0])} to ${sgDay(all[all.length - 1])}`, ...flexibleOffering(t, money) };
    }
    // Prices and counts come from the groups that can be enrolled in for the whole term (00275).
    const enrolSlots = t.slots.filter((s) => s.offers.term);
    const priced = enrolSlots.length > 0 ? enrolSlots : t.slots;
    const counts = priced.map((s) => s.dates.length);
    const lo = Math.min(...counts);
    const hi = Math.max(...counts);
    const all = t.slots.flatMap((s) => s.dates).sort();
    const early = earlyNow(t);
    const prices = priced.map((s) => Math.max(0, s.price - (early?.off ?? 0)));
    return {
      key: t.id,
      name: t.name,
      sessions: lo === hi ? `${lo} sessions` : `${lo} to ${hi} sessions`,
      range: `${sgDay(all[0])} to ${sgDay(all[all.length - 1])}`,
      slots: t.slots.map((s) => ({
        label: s.label,
        venue: s.venue,
        tags: [
          ...(s.offers.term ? ["Term"] : []),
          ...(s.offers.single ? ["Single"] : []),
          ...(s.offers.trial ? ["Trial"] : []),
          // Only where a pack is actually on sale for this class (the term's switch alone is not enough).
          ...(s.offers.package && packagesOpen && packs.length > 0 ? ["Packs"] : []),
        ],
      })),
      price: Math.min(...prices) === Math.max(...prices) ? money(prices[0]) : `From ${money(Math.min(...prices))}`,
      priceNote: early ? `early price until ${earlyDateLabel(early.until)}` : undefined,
    };
  });
  // "Enrollment options" lists a term only where some group can be enrolled in for the whole term.
  const termOptions = offeringTerms.filter((_, i) => liveTerms[i].termOffered);
  const trialTerm = liveTerms.find((t) => t.allowTrial);
  const singleTerm = liveTerms.find((t) => t.allowSingles);
  const otherPrices = openSessions.map((s) => s.price).filter((p) => p != null).map(Number);
  const otherLo = otherPrices.length ? Math.min(...otherPrices) : null;
  const otherHi = otherPrices.length ? Math.max(...otherPrices) : null;
  const otherDatesPrice =
    otherLo == null || otherHi == null ? ""
    : otherHi === 0 ? "Free"
    : otherLo === otherHi ? money(otherLo)
    : otherLo === 0 ? `Free to ${money(otherHi)}`
    : `From ${money(otherLo)}`;
  const offeringOneOffs: OfferingOneOff[] = [
    ...(trialTerm ? [{ kind: "trial" as const, price: money(trialTerm.trialPrice), note: `Try a session before you enrol. ${trialTerm.trialLimit} per child.` }] : []),
    // Sheet 15 Dec, row 118: the vendor's own dates outside the term are single sessions too, so they are
    // listed with the term's single sessions (or as the single sessions, when the term sells none).
    ...(singleTerm
      ? [{
          kind: "single" as const,
          price: money(singleTerm.singlePrice),
          note: openSessions.length > 0
            ? `Pick one session and pay as you go. Also ${openSessions.length} other ${openSessions.length === 1 ? "date" : "dates"} from ${sgDay(openSessions[0].starts_at)}${otherDatesPrice ? ` (${otherDatesPrice})` : ""}, listed with the schedule under Single sessions.`
            : "Pick one session and pay as you go.",
        }]
      : openSessions.length > 0
      ? [{ kind: "dates" as const, price: otherDatesPrice, note: `Pick one session and pay as you go: ${openSessions.length} ${openSessions.length === 1 ? "date" : "dates"} from ${sgDay(openSessions[0].starts_at)}, listed with the schedule under Single sessions.` }]
      : []),
  ];
  // Packs sit with the other ways to join (not in a card of their own) when the activity has terms.
  const offeringPacks: OfferingPack[] =
    packsUsable && activity.wix_service_type !== "COURSE"
      ? packs.map((p) => ({ id: p.id, name: p.name, sessions: p.credits, price: money(p.price_cents / 100) }))
      : [];
  // A private session at the customer's own home has no fixed address to
  // show here, so it says so in the vendor's own words instead.
  const nextVenueAddress =
    (activity.is_custom_location ? activity.custom_location_label?.trim() || "Custom" : activity.address) ??
    null;
  // Falls back to the provider's own cover/logo/gallery when this listing
  // has no photos of its own (or is explicitly set to borrow theirs) — see
  // activityMedia.ts. Recomputed on every load, so clearing an activity's
  // photos (or the provider's) shows up the next time this page is opened,
  // no separate sync step.
  const providerImages = resolveActivityImages(
    { image_urls: activity.image_urls, image_source: activity.image_source, cover_image_url: activity.cover_image_url },
    activity.provider_contact
  );
  // De-duplicated: a vendor's logo is often also in their gallery, and two
  // slides with the same URL share a React key, which mis-renders the strip.
  const images = providerImages.length ? [...new Set(providerImages)] : [FALLBACK_LOGO_URL];
  // Whichever of the images above is the vendor's own logo (if any made the
  // cut) — never cropped in the hero, no matter its shape. See
  // providerLogoUrl in activityMedia.ts for why this is a URL comparison
  // rather than an aspect-ratio guess.
  const logoUrl = providerLogoUrl(activity.provider_contact);
  // Wix Events and Wix COURSEs have no BabyBrain waitlist (00107): a sold-out
  // event / a course with no dates left shows a disabled "Sold out" CTA
  // instead of sending the parent into a booking flow that can't complete.
  // Native and Wix CLASS activities keep the waitlist, so they are never
  // "sold out" here — a full slot still routes to Book.
  const soldOut =
    eventSoldOut || (activity.wix_service_type === "COURSE" && sessions.length === 0);
  // A Wix event the organiser's own settings keep closed (registration closed or
  // paused, members only, sales not open, ...) — worked out in the background
  // from the live event (lib/wix/event-eligibility), so the parent hears it
  // here rather than after entering their details.
  const eventBlockedMessage =
    activity.wix_service_type === "EVENT" && (activity.wix_event_blockers?.length ?? 0) > 0
      ? activity.wix_event_blockers[0].parentMessage
      : null;

  // Messaging needs an integrated provider on Growth-and-above, and a Plus
  // subscription on the parent's side. Signed-out visitors still get a live
  // button — it sends them to log in.
  const chatBlockedReason = activity.external_booking_url
    ? "This provider takes bookings on their own site, so messaging isn't available here. Use the WhatsApp or email buttons to reach them."
    : !activity.provider_can_message
      ? "This provider hasn't enabled parent messaging yet. Use the WhatsApp or email buttons to reach them."
      : session && !isPlus
        ? "Messaging providers and other parents is a BabyBrain Plus feature."
        : null;
  const groupChatBlockedReason =
    chatBlockedReason ?? (session && !hasBooking
      ? "The session group chat unlocks once you've booked this session. You can still chat with the provider directly."
      : null);
  const requireLogin = (open: () => void) => () => {
    if (!session) goTo(loginUrl());
    else open();
  };

  const whatsappNumber =
    activity.provider_contact?.whatsapp ?? activity.provider_contact?.contact_phone ?? null;
  // Scraped websites aren't consistently prefixed, and a bare "example.com"
  // href would resolve against our own origin.
  const rawWebsite = activity.provider_contact?.website?.trim() || null;
  const providerWebsite = rawWebsite
    ? /^https?:\/\//i.test(rawWebsite)
      ? rawWebsite
      : `https://${rawWebsite}`
    : null;
  const providerSocials = socialLinks(activity.provider_contact?.social);

  return (
    <PageShell active="/explore">
      {galleryAt !== null && (
        <PhotoLightbox
          images={images}
          index={galleryAt}
          onClose={() => setGalleryAt(null)}
          onIndex={setGalleryAt}
        />
      )}
      {/* The booking rail is a page-level sidebar rather than a cell in the top
          row. It used to sit inside that row, so the row took the rail's full
          height and left a tall blank band under the title and hero before
          About started. On desktop it spans all three grid rows in column 2
          while the hero (row 1), About (row 2) and everything else (row 3)
          stack down column 1. On mobile the page is a plain flex column and
          `order` puts it right after About: hero, About, rail, then the
          sessions/packages/reviews block. */}
      <main className="bb-reveal mx-auto flex max-w-[1180px] flex-col gap-5 px-6 py-5 lg:grid lg:grid-cols-[1fr_295px] lg:items-start">
        <section className="order-1 grid min-w-0 grid-cols-1 gap-5 lg:order-none lg:col-start-1 lg:row-start-1 lg:grid-cols-[285px_1fr]">
          <div className="flex flex-col">
            <a href={exploreReturnHref()} onClick={requestExploreRestore} className="font-bold text-baby-lilac">← Back to results</a>
            <div className="flex flex-1 flex-col justify-center">
              <h1 className="text-[29px] font-black">{activity.title}</h1>
              {activity.provider_name &&
                activity.provider_name.trim().toLowerCase() !== activity.title.trim().toLowerCase() && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[14px] font-bold text-[#C7B1E6]">
                    <Icon name="store" className="h-4 w-4" /> {activity.provider_name}
                  </p>
                )}
              {activity.category_name && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {[activity.category_name, activity.category_name_2].filter((n): n is string => !!n).map((n) => (
                    <span key={n} className="inline-flex w-fit items-center gap-1 rounded-[9px] bg-[#FEEBF2] px-4 py-1.5 font-bold text-baby-cta"><Icon name="music" className="h-4 w-4" /> {n}</span>
                  ))}
                </div>
              )}
              {activity.rating_count > 0 && (
                <div className="mt-5 flex gap-5 font-bold"><span className="flex items-center gap-1"><Icon name="star" className="h-4 w-4 text-[#FFD77A]" /> {Number(activity.rating_avg).toFixed(1)} ({activity.rating_count})</span></div>
              )}
            </div>
          </div>
          <div>
            <HeroCarousel images={images} logoUrl={logoUrl} title={activity.title} resetKey={activity.id} onOpen={setGalleryAt} />
          </div>
        </section>

        {/* About sits on its own so on mobile it can come between the hero and
            the booking rail; on desktop it's just row 2 of column 1. */}
        <section className="order-2 rounded-[16px] border border-[#EBE3E5] bg-white p-5 shadow-card lg:order-none lg:col-start-1 lg:row-start-2">
          {/* Same idea as the images above: an activity with no "about" of
              its own borrows the provider's, rather than showing a blank
              section. */}
          <InfoBlock title="About" items={[activity.description?.trim() || activity.provider_contact?.description?.trim() || ""]} />
        </section>

        <div className="order-4 grid min-w-0 grid-cols-1 gap-5 lg:order-none lg:col-start-1 lg:row-start-3">
          {/* Per the mockup: Upcoming sessions and Packages sit side by side,
              then Reviews. With no packs to show, sessions takes the full
              width rather than leaving a half-empty row. */}
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <section className={`min-w-0 rounded-[16px] border border-[#EBE3E5] bg-white p-5 shadow-card${!showOfferings && (packs.length === 0 || !packsUsable || activity.wix_service_type === "COURSE") ? " md:col-span-2" : ""}`}>
              <h2 className="mb-3 text-xl font-black">{activity.wix_service_type === "COURSE" ? "Course schedule" : showOfferings ? "Upcoming" : "Upcoming sessions"}</h2>
              {activity.wix_service_type === "COURSE" && sessions.length > 0 ? (
                <>
                  <p className="mb-3 text-sm font-bold text-[#4a5685]">
                    Runs {courseRunRange} · one booking covers every session
                  </p>
                  <div className="space-y-2">
                    {courseStrands(sessions, courseSpan?.start).map((st) => (
                      <div key={st.key} className="rounded-[10px] border border-[#EBE3E5] px-3 py-2">
                        <p className="text-sm font-black text-[#34406f]">{st.label}</p>
                        <p className="mt-0.5 text-xs font-semibold text-[#68718f]">{st.range ? `${st.range} · ` : ""}{st.note}</p>
                      </div>
                    ))}
                  </div>
                </>
              ) : showOfferings && !sessionsLoading ? (
                <div className="bb-reveal">
                  <UpcomingSchedule terms={offeringTerms} />
                  {/* An activity can also run one-off sessions beside its terms (00275): they are listed here too. */}
                  {openSessions.length > 0 && (
                    <div className="mt-4">
                      <h3 className="mb-2 font-black">Single sessions</h3>
                      <SessionSchedule sessions={openSessions} durationMins={durationMins} selectedId={pickedSessionId} onSelect={setPickedSessionId} bookHref={bookHref} preferredSessionAt={preferredSessionAt} />
                    </div>
                  )}
                </div>
              ) : sessionsLoading ? (
                <div className="animate-pulse space-y-2">
                  <div className="h-14 rounded-[10px] bg-[#F4EFF0]" />
                  <div className="h-14 rounded-[10px] bg-[#F4EFF0]" />
                </div>
              ) : (
                openSessions.length > 0 ? (
                  <div className="bb-reveal">
                    <SessionSchedule sessions={openSessions} durationMins={durationMins} selectedId={pickedSessionId} onSelect={setPickedSessionId} bookHref={bookHref} preferredSessionAt={preferredSessionAt} />
                  </div>
                ) : (
                  <p className="bb-reveal text-sm font-semibold text-[#68718f]">
                    {sessions.length > 0 ? "Bookings for the upcoming sessions are closed." : "No upcoming sessions scheduled."}
                  </p>
                )
              )}
            </section>

            {/* An activity with terms: every way to join in one block, beside the schedule above. */}
            {showOfferings && !sessionsLoading && (
              <section className="min-w-0 rounded-[16px] border border-[#EBE3E5] bg-white p-5 shadow-card">
                <h2 className="mb-3 text-xl font-black">Enrollment options</h2>
                <div className="bb-reveal">
                  <EnrolmentOptions
                    terms={termOptions}
                    oneOffs={offeringOneOffs}
                    packs={offeringPacks}
                    selectedPackId={pickedPackId}
                    onSelectPack={setPickedPackId}
                  />
                </div>
                {pickedPackId && (
                  <p role="status" className="mt-3 flex items-center justify-between gap-3 rounded-[10px] bg-palette-pinkTint px-3 py-2 text-sm font-bold text-[#34406f]">
                    <span>Click on <a href={bookHref} className="underline underline-offset-2 hover:text-baby-cta">Book</a> to proceed with this purchase.</span>
                    <button type="button" onClick={() => setPickedPackId(null)} className="text-xs font-black text-[#68718f] underline underline-offset-2 hover:text-baby-cta">
                      Clear
                    </button>
                  </p>
                )}
              </section>
            )}

            {!showOfferings && packs.length > 0 && packsUsable && activity.wix_service_type !== "COURSE" && (
              <section className="rounded-[16px] border border-[#EBE3E5] bg-white p-5 shadow-card">
                <h2 className="mb-3 text-xl font-black">Packages</h2>
                <div className="grid gap-3">
                  {packs.map((p) => {
                    const selected = pickedPackId === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between gap-3 rounded-[12px] border p-4 ${selected ? "border-[#A7D8F8] bg-[#EDF7FD]" : "border-[#EBE3E5]"}`}
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-black">{p.name}</h3>
                            {isPackBestValue(packs, p, nextPrice) && <span className="rounded-full bg-[#FEF2D7] px-2 py-0.5 text-[10px] font-bold text-[#FFD77A]">Best value</span>}
                            <span className="rounded-full bg-palette-purpleSoft px-2 py-0.5 text-[10px] font-bold text-palette-purpleInk">{packExpiryText(p)}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold text-[#59658d]">{p.credits} {p.credits === 1 ? "session" : "sessions"} · ${(p.price_cents / 100).toFixed(0)}</p>
                            <button
                              type="button"
                              aria-label="More info"
                              aria-expanded={packNoteId === p.id}
                              onClick={() => setPackNoteId((v) => (v === p.id ? null : p.id))}
                              className="bb-tap relative inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full border border-[#9AA2BD] p-0 font-serif text-[9px] font-bold not-italic leading-none text-[#9AA2BD] hover:border-baby-pink hover:text-baby-pink"
                            >
                              i
                            </button>
                          </div>
                          {packNoteId === p.id && <p role="note" className="mt-1.5 text-xs font-semibold text-[#59658d]">Please note each session needs to be booked</p>}
                        </div>
                        {/* Picking a pack here no longer buys it — that used
                            to skip choosing a class/time and the provider's
                            terms entirely. It's carried to the booking page
                            (?pack=, same idea as pickedSessionId) where the
                            purchase actually goes through once a slot's
                            picked and terms are accepted. */}
                        {selected ? (
                          // Once picked, this isn't a call to action any more
                          // — the row's own blue border/tint already says
                          // "this one's chosen" — so the button steps back
                          // instead of staying the same loud pink CTA as
                          // "Select" (QA: the two read as identical at a
                          // glance). Same footprint as the button below, so
                          // nothing shifts when it flips between states.
                          // Matches the booking page's own selected-package
                          // badge (dashboard.tsx) rather than the pink CTA.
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
                            onClick={() => setPickedPackId(p.id)}
                          >
                            Select
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {pickedPackId && (
                  <p role="status" className="mt-3 flex items-center justify-between gap-3 rounded-[10px] bg-palette-pinkTint px-3 py-2 text-sm font-bold text-[#34406f]">
                    <span>Click on <a href={bookHref} className="underline underline-offset-2 hover:text-baby-cta">Book</a> to proceed with this purchase.</span>
                    <button type="button" onClick={() => setPickedPackId(null)} className="text-xs font-black text-[#68718f] underline underline-offset-2 hover:text-baby-cta">
                      Clear
                    </button>
                  </p>
                )}
              </section>
            )}
          </div>

          {/* `id` so the post-activity check-in email's "leave a review" link
              (/activity?slug=…#reviews, migration 00083) lands on the form. */}
          <section id="reviews" className="rounded-[16px] border border-[#EBE3E5] bg-white p-5 shadow-card">
            <h2 className="mb-3 text-xl font-black">Reviews ({activity.rating_count})</h2>
            <ReviewForm activityId={activity.id} />
            {reviewsLoading ? (
              <div className="animate-pulse space-y-3">
                <div className="h-10 rounded-[10px] bg-[#F4EFF0]" />
                <div className="h-10 rounded-[10px] bg-[#F4EFF0]" />
              </div>
            ) : (
              <div className="bb-reveal">
                {reviews.slice(0, reviewsShown).map((r) => (
                  <div key={r.id} className="mb-3 border-b border-[#F4EFF0] pb-3">
                    <div className="flex gap-0.5 text-[#FFD77A]">{Array.from({ length: r.rating }).map((_, i) => <Icon key={i} name="star" className="h-3.5 w-3.5 fill-current" />)}</div>
                    {r.comment && <p className="mt-1 font-semibold text-[#34406f]">{r.comment}</p>}
                    <p className="mt-1 text-xs font-semibold text-[#6D748D]">{r.author_name || "A BabyBrain parent"}</p>
                    {r.provider_response && (
                      <div className="mt-2 rounded-[10px] bg-[#FFF5F8] p-3">
                        <p className="text-xs font-black text-baby-pink">Response from the provider</p>
                        <p className="mt-1 text-sm font-semibold text-[#34406f]">{r.provider_response}</p>
                      </div>
                    )}
                  </div>
                ))}
                {reviews.length > reviewsShown && (
                  <button
                    type="button"
                    onClick={() => setReviewsShown((n) => n + REVIEWS_PAGE)}
                    className="text-sm font-black text-baby-pink hover:underline"
                  >
                    Show more reviews
                  </button>
                )}
                {reviews.length === 0 && <p className="text-sm font-semibold text-[#68718f]">No reviews yet — be the first!</p>}
              </div>
            )}
          </section>
        </div>
        <aside className="order-3 h-fit rounded-[18px] border border-[#EBE3E5] bg-white p-5 lg:py-4 shadow-card lg:sticky lg:top-[90px] lg:max-h-[calc(100dvh-106px)] lg:overflow-y-auto bb-slim-scroll lg:order-none lg:col-start-2 lg:row-span-3 lg:row-start-1">
            {termHeadline ? (
              <p className="bb-reveal">
                {(() => {
                  const p = termHeadlineParts(termHeadline);
                  return (<><strong className="text-[30px] text-baby-lilac">{p.prefix}{p.amount}</strong> <span className="font-bold">{p.unit}</span></>);
                })()}
              </p>
            ) : nextPrice != null ? (
              nextPrice <= 0 ? (
                <p className="bb-reveal"><strong className="text-[30px] text-baby-lilac">Free</strong></p>
              ) : (
                <>
                  <p className="bb-reveal"><strong className="text-[30px] text-baby-lilac">${nextPrice}</strong> <span className="font-bold">/ session</span></p>
                  {trialNote && <p className="mt-1 text-sm font-bold text-[#34406f]">{trialNote}</p>}
                  {monthlyBillingLive() && activity.monthly_billing_enabled && <p className="mt-1 text-sm font-semibold text-[#68718f]">Monthly billing available: pay per booking as usual, or book now and be invoiced on the 1st for the month just ended.</p>}
                </>
              )
            ) : sessionsLoading ? (
              <div className="h-[30px] w-24 animate-pulse rounded-[6px] bg-[#F4EFF0]" />
            ) : (
              <div className="bb-reveal">
                <p className="text-xl font-black text-baby-lilac">Price on enquiry</p>
                <p className="mt-1 text-sm font-semibold text-[#68718f]">
                  {activity.external_booking_url ? "See pricing on the provider's booking page." : "Contact the provider for pricing."}
                </p>
              </div>
            )}
            {activity.external_booking_url ? (
              <a
                href={activity.external_booking_url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-[11px] bg-gradient-to-r from-[#fa4d8d] to-[#ff6b9b] px-6 py-3 text-[15px] font-extrabold text-white shadow-pink transition hover:brightness-105"
              >
                <Icon name="calendar" className="h-4 w-4" /> Book on provider's site
              </a>
            ) : sessionsLoading ? (
              <button
                type="button"
                disabled
                className="mt-4 flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-[11px] border border-[#EBE3E5] bg-[#FAF7F7] px-6 py-3 text-[15px] font-extrabold leading-none text-[#6D7486]"
              >
                <Icon name="calendar" className="h-4 w-4" /> Checking availability…
              </button>
            ) : eventBlockedMessage ? (
              <div className="bb-reveal mt-4 rounded-[11px] border border-[#EBE3E5] bg-[#FAF7F7] px-4 py-3 text-center text-sm font-bold text-[#6D7486]">
                <Icon name="calendar" className="mr-1.5 inline h-4 w-4" /> {eventBlockedMessage}
              </div>
            ) : soldOut ? (
              <button
                type="button"
                disabled
                className="bb-reveal mt-4 flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-[11px] border border-[#EBE3E5] bg-[#FAF7F7] px-6 py-3 text-[15px] font-extrabold leading-none text-[#6D7486]"
              >
                <Icon name="calendar" className="h-4 w-4" /> {activity.wix_service_type === "EVENT" ? "Sold out" : "Currently full"}
              </button>
            ) : (
              <Button
                href={bookHref}
                variant="pink"
                className="bb-reveal mt-4 w-full"
              ><Icon name="calendar" className="h-4 w-4" /> Book</Button>
            )}
            {/* Messaging is a Plus feature and needs an integrated provider:
                a listing that books on the provider's own site has no chat to
                open. The button is always present so the panel keeps the same
                shape — it greys out with the reason rather than disappearing. */}
            <ChatButton
              icon="mail"
              label="Chat with provider"
              disabledReason={
                activity.provider_id
                  ? chatBlockedReason
                  : "We don't have this provider on BabyBrain yet, so there's no chat to open."
              }
              onOpen={requireLogin(() => setEnquiring(true))}
            />
            {/* Opens the device's share sheet with this activity's link (copies
                the link where there is none, e.g. most desktops). */}
            <div className="mt-2.5 flex flex-wrap gap-2">
              <ShareButton
                size="sm"
                url={`/activity?slug=${encodeURIComponent(activity.slug)}`}
                title={activity.title}
                text={`${activity.title} on BabyBrain`}
                label="Share this activity"
                className="w-full"
              />
            </div>
            {/* 1.4: direct click-through contact — the same three every time. */}
            <div className="mt-2.5 flex flex-wrap gap-2">
              <ContactLink
                icon="whatsapp"
                label="WhatsApp"
                href={
                  whatsappNumber
                    ? `https://wa.me/${phoneDigits(whatsappNumber)}`
                    : null
                }
                tone={{ border: "border-[#A8E59A]", text: "text-[#A8E59A]", hover: "hover:bg-[#F1FBEF]" }}
                unavailableReason="We don't have a WhatsApp number for this provider."
              />
              <ContactLink
                icon="mail"
                label="Email"
                href={
                  activity.provider_contact?.contact_email
                    ? `mailto:${activity.provider_contact.contact_email}?subject=${encodeURIComponent(`Enquiry about ${activity.title}`)}`
                    : null
                }
                tone={{ border: "border-[#A7D8F8]", text: "text-[#A7D8F8]", hover: "hover:bg-[#EDF7FD]" }}
                unavailableReason="We don't have an email address for this provider."
              />
              <ContactLink
                icon="open"
                label="Website"
                href={providerWebsite}
                tone={{ border: "border-[#C7B1E6]", text: "text-[#C7B1E6]", hover: "hover:bg-[#F4F0FA]" }}
                unavailableReason="We don't have a website for this provider."
              />
            </div>
            {/* The provider's social pages, under Website (sheet 9 Dec). Only the ones they have added. */}
            {providerSocials.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {providerSocials.map((s) => (
                  <a
                    key={s.key}
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-[11px] border border-[#EBE3E5] bg-white px-2.5 py-2.5 text-[13px] font-extrabold leading-none text-[#59658d] transition hover:bg-[#FAF7F7]"
                  >
                    <Icon name={s.key} className="h-4 w-4" /> {s.label}
                  </a>
                ))}
              </div>
            )}
            <ChatButton
              icon="people"
              label="Session group chat"
              disabledReason={groupChatBlockedReason}
              onOpen={requireLogin(() => setGroupChat(true))}
            />
            <Button
              variant="soft"
              size="sm"
              type="button"
              onClick={() => fav.toggle().then((ok) => { if (!ok) setFavUpgrade(true); })}
              className="mt-2.5 w-full text-baby-pink"
            >
              <Icon name="heart" className="h-4 w-4" /> {fav.saved ? "Saved to favourites" : "Save to favourites"}
            </Button>
            {favUpgrade && <PlusFeatureDialog onClose={() => setFavUpgrade(false)} />}
            {enquiring && activity.provider_id && (
              <EnquiryChat
                providerId={activity.provider_id}
                providerName={activity.provider_name ?? activity.title}
                onClose={() => setEnquiring(false)}
              />
            )}
            {groupChat && (
              <ClassGroupChat
                activityId={activity.id}
                activityTitle={activity.title}
                onClose={() => setGroupChat(false)}
              />
            )}
            {/* QA: "Location on vendor pages at the bottom of the far right box
                is misaligned". These were floated spans, so a wrapping address
                dropped out of line with the label beside it. Flex rows keep the
                label and value on the same baseline however long the value. */}
            <div className="mt-3 space-y-3 border-t border-[#F4EFF0] pt-3 text-sm font-semibold">
              {nextVenueAddress && (
                <p className="flex items-start justify-between gap-3">
                  <strong className="shrink-0">Location</strong>
                  {/* A real address opens directions (Apple Maps on iPhone,
                      Google Maps elsewhere); a "your own home" label has nowhere
                      to point, so it stays plain text. */}
                  {activity.is_custom_location ? (
                    <span className="text-right">{nextVenueAddress}</span>
                  ) : (
                    <a
                      href={mapsUrl(nextVenueAddress)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-right underline decoration-[#C7B1E6] decoration-dotted underline-offset-4 hover:text-baby-cta"
                    >
                      {nextVenueAddress}
                    </a>
                  )}
                </p>
              )}
              {next && (
                <p className="flex items-start justify-between gap-3">
                  <strong className="shrink-0">{activity.wix_service_type === "COURSE" ? "Runs" : "Next session"}</strong>
                  <span className="text-right">
                    {activity.wix_service_type === "COURSE" && courseRunRange ? courseRunRange : sgDateTime(next.starts_at)}
                  </span>
                </p>
              )}
              {activity.age_min_months != null && activity.age_max_months != null && (
                <p className="flex items-start justify-between gap-3">
                  <strong className="shrink-0">Age</strong>
                  <span className="text-right">{formatAgeRange(activity.age_min_months, activity.age_max_months)}</span>
                </p>
              )}
              {/* A weekly course's sessions have no single "duration" worth showing, but a
                  multi-day camp's length in days is exactly what a parent wants. */}
              {nextMins != null && (activity.wix_service_type !== "COURSE" || multiDayNext) && formatDuration(nextMins) && (
                <p className="flex items-start justify-between gap-3">
                  <strong className="shrink-0">Duration</strong>
                  <span className="text-right">{formatDuration(nextMins)}</span>
                </p>
              )}
            </div>
        </aside>
      </main>
    </PageShell>
  );
}


function ReviewForm({ activityId }: { activityId: string }) {
  const { session } = useAuth();
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!session) {
    return (
      <p className="mb-4 rounded-[10px] bg-[#EDF7FD] px-4 py-3 text-sm font-semibold text-[#59658d]">
        <a href={loginUrl()} className="font-black text-baby-pink">Log in</a> to leave a review.
      </p>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (rating === 0) return setError("Pick a star rating first.");
    setBusy(true);
    setError(null);
    // QA: "Should be able to leave a review even if haven't been booked onto a
    // class on the platform as may have been another time" — the
    // booked-and-attended requirement is gone from the RLS policy too.
    const { error } = await supabase.from("reviews").upsert(
      { user_id: session!.user.id, activity_id: activityId, rating, comment: comment.trim() || null },
      { onConflict: "user_id,activity_id" }
    );
    setBusy(false);
    if (error) return setError(error.message);
    window.location.reload();
  }

  return (
    <form onSubmit={submit} className="mb-5 rounded-[12px] border border-[#EBE3E5] bg-[#EDF7FD] p-4">
      <p className="mb-2 font-black">Write a review</p>
      <div className="flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            onMouseEnter={() => setHover(n)}
            onMouseLeave={() => setHover(0)}
            onClick={() => setRating(n)}
            aria-label={`${n} star${n > 1 ? "s" : ""}`}
          >
            <Icon name="star" className={`h-7 w-7 ${(hover || rating) >= n ? "text-[#FFD77A] fill-current" : "text-[#DCD2D5]"}`} />
          </button>
        ))}
      </div>
      <textarea
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        rows={3}
        placeholder="Share how the session went (optional)"
        className="mt-3 w-full rounded-[10px] border border-[#FED7E4] px-3 py-2 text-sm font-semibold"
      />
      {error && <p className="mt-2 text-sm font-bold text-[#FFC1D6]">{error}</p>}
      <Button type="submit" variant="pink" className="mt-3">{busy ? "Posting…" : "Submit review"}</Button>
    </form>
  );
}

function InfoBlock({ title, items }: { title: string; items: string[] }) {
  return (
    <article>
      <h3 className="mb-4 text-xl font-black text-baby-lilac">{title}</h3>
      <div className="space-y-2 text-sm font-semibold leading-5 text-[#3e4976]">
        {items.map((item) => <p key={item} className="whitespace-pre-line break-words">{item}</p>)}
      </div>
    </article>
  );
}

/** Best-effort synchronous check for a stored Supabase session, so the root
 *  route can tell a returning parent (wait on a loader) from a genuine visitor
 *  (show the marketing page straight away) before auth has resolved.
 *  Checks this app's own storage key only — see the comment on
 *  AUTH_STORAGE_KEY in lib/supabase.ts for why a broader `sb-*-auth-token`
 *  scan used to also pick up a vendor-only session on the same origin. */
