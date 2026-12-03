import { useEffect, useState } from "react";
import { PageShell, Button, Icon } from "../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { apiPost } from "../lib/api";
import { goTo, getParam, loginUrl } from "../lib/nav";
import { usePlan } from "../lib/data";
import { FREE_PLAN_ITEMS, PLUS_PLAN_ITEMS } from "../lib/planFeatures";

export default function PricingPage() {
  const { session } = useAuth();
  const [billing, setBilling] = useState<"monthly" | "annual">("monthly");
  // usePlan reads the last-known plan synchronously, so refreshing as a Plus
  // parent shows "Manage subscription" straight away instead of "Upgrade to
  // Plus" for the few seconds the Stripe lookup takes; it revalidates behind.
  const { plan, known: planKnown } = usePlan();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Signed in on a device that has never resolved a plan: hold the button
  // neutral rather than guessing Free.
  const planPending = Boolean(session) && !planKnown;

  useEffect(() => {
    if (getParam("billing") === "cancelled") {
      setError("Checkout cancelled — you have not been charged.");
    }
  }, []);

  async function upgrade() {
    if (!session) {
      goTo(loginUrl());
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (plan === "plus") {
        const { url } = await apiPost<{ url?: string }>("/api/customer/stripe/portal", {});
        if (url) window.location.href = url;
        return;
      }
      const { url } = await apiPost<{ url?: string }>(
        "/api/customer/stripe/subscription",
        { billing }
      );
      if (url) window.location.href = url;
      else setError("Could not start checkout — please try again.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Payments aren't available right now.");
    } finally {
      setBusy(false);
    }
  }

  // Tier spec lives in lib/planFeatures.ts — shared with OnboardingPage's
  // sign-up plan step so the two can't drift the way they used to.
  const freeItems = FREE_PLAN_ITEMS;
  const plusItems = PLUS_PLAN_ITEMS;
  // QA 06/09: "increase the cost of the parents paid subscription... to 15
  // SDG per month or 165 a year" (raised from 9/99). The actual Stripe Price
  // this checkout uses comes from app_config (stripe_plus_price_id /
  // _annual, see scripts/stripe/bootstrap-stripe-mode.mjs) — keep this display in
  // step with whatever that catalog currently prices Plus at.
  const plusPrice = billing === "monthly" ? "15" : "165";
  const plusPeriod = billing === "monthly" ? "/mo" : "/yr";

  return (
    <PageShell active="/pricing" auth="public">
      <main className="mx-auto max-w-[960px] px-6 py-8">
        <section className="text-center">
          <Icon name="heart" className="mx-auto h-9 w-9 text-baby-pink" />
          <h1 className="mt-2 text-[36px] font-black leading-tight">
            Choose the plan that's right for your family
          </h1>
          <p className="mt-2 text-lg font-semibold text-[#68718f]">
            Discover, book and let your little ones enjoy great activities.
          </p>
          <div className="mx-auto mt-5 grid h-11 max-w-[360px] grid-cols-2 rounded-full border border-[#DCD2D5] bg-white p-1 font-black">
            <button
              type="button"
              onClick={() => setBilling("monthly")}
              className={billing === "monthly" ? "rounded-full bg-palette-blue text-white" : "text-[#59658d]"}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setBilling("annual")}
              className={billing === "annual" ? "rounded-full bg-palette-blue text-white" : "text-[#59658d]"}
            >
              {/* The mock only shows the Monthly-active state. Once Annual is
                  selected the pill fills pastel blue, so the nudge takes the
                  same white label colour as the toggle text. */}
              Annual <span className={billing === "annual" ? "text-white" : "text-baby-pink"}>(1 month free)</span>
            </button>
          </div>
        </section>

        {error && (
          <p className="mx-auto mt-5 max-w-[560px] rounded-[10px] bg-[#FEF4EB] px-4 py-3 text-center text-sm font-bold text-[#FFD77A]">
            {error}
          </p>
        )}

        <section className="mt-7 grid gap-5 md:grid-cols-2">
          {/* Free */}
          <article className="relative rounded-[18px] border border-[#EBE3E5] bg-white p-6 shadow-card">
            <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-palette-blueSoft text-palette-blueInk">
              <Icon name="heart" className="h-8 w-8 text-white" />
            </div>
            <h2 className="mt-4 text-center text-2xl font-black">Free</h2>
            <p className="mt-2 text-center">
              <span className="text-lg font-black text-[#68718f]">SGD </span>
              <span className="text-[44px] font-black text-baby-lilac">0</span>
            </p>
            <div className="my-5 border-t border-[#F4EFF0]" />
            <div className="space-y-3">
              {freeItems.map((item) => (
                <p key={item} className="flex gap-3 text-sm font-semibold leading-5">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full border border-palette-blue text-palette-blueInk">
                    <Icon name="check" className="h-3 w-3" />
                  </span>
                  {item}
                </p>
              ))}
            </div>
          </article>

          {/* Plus */}
          <article className="relative rounded-[18px] border border-palette-blue bg-white p-6 shadow-card ring-1 ring-palette-blue/40">
            <span className="absolute left-1/2 top-[-15px] -translate-x-1/2 rounded-full bg-palette-blue px-8 py-2 text-sm font-black text-white">
              MOST POPULAR
            </span>
            <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-[#F4F0FA] text-baby-lilac">
              <Icon name="star" className="h-8 w-8" />
            </div>
            <h2 className="mt-4 text-center text-2xl font-black">Plus</h2>
            <p className="mt-2 text-center">
              <span className="text-lg font-black text-[#68718f]">SGD </span>
              <span className="text-[44px] font-black text-baby-lilac">{plusPrice}</span>
              <span className="font-bold text-[#68718f]"> {plusPeriod}</span>
            </p>
            {/* Used to say "Get your first month free!" here — there is no
                free period any more (see the checkout route's doc comment /
                commit 9fd57da), and the disclosure below already covers
                renewal + cancellation, so this line is just removed rather
                than replaced. */}
            <div className="my-5 border-t border-[#F4EFF0]" />
            <div className="space-y-3">
              {plusItems.map((item) => (
                <p key={item} className="flex gap-3 text-sm font-semibold leading-5">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full border border-palette-blue text-palette-blueInk">
                    <Icon name="check" className="h-3 w-3" />
                  </span>
                  {item}
                </p>
              ))}
            </div>
            <Button
              type="button"
              onClick={upgrade}
              disabled={busy || planPending}
              variant="blue"
              className="mt-5 w-full"
            >
              {busy
                ? "Please wait…"
                : planPending
                  ? "Checking your plan…"
                  : plan === "plus"
                    ? "Manage subscription"
                    : "Upgrade to Plus"}
            </Button>
            <p className="mt-3 text-center text-xs font-semibold text-[#6D748A]">
              {/* Word-for-word what Stripe Checkout shows (lib/subscription-terms.ts),
                  so the two screens never disagree. */}
              {billing === "monthly"
                ? "This is a monthly subscription, charged today and renewing automatically each month."
                : "This is an annual subscription, charged today for 12 months at the price of 11. It renews automatically each year. Cancellations are not refunded pro rata."}
              {" "}Cancel at least 14 days before your renewal date. If you cancel with less than 14 days' notice you will be charged for the coming period. You keep access until the end of the period you have paid for.
              {" "}By subscribing you agree to our{" "}
              <a href="/terms" className="text-palette-blue underline">Terms &amp; Conditions</a>.
            </p>
          </article>
        </section>
      </main>
    </PageShell>
  );
}
