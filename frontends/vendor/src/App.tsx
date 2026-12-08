import { Suspense, useEffect } from 'react';
import { HashRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { capturePageview } from './lib/posthog';
import { supabase } from './lib/supabase';
import RequireAuth from './auth/RequireAuth';
import PortalLayout from './layouts/PortalLayout';
import { FullPageLoader } from '@/components/ui/rainbow-loader';
import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';
import { lazyRoute } from '@/lib/lazyRoute';
import { monthlyPreviewEnabled } from '@/lib/monthlyBilling';
import { Toaster } from '@/components/ui/sonner';

// Every page is its own chunk, fetched when its route is first visited, so a
// first load (or a hard reload) no longer ships all ~25 pages — plus recharts,
// stream-chat and the whole Radix set — in one bundle.
const LandingPage = lazyRoute(() => import('./pages/LandingPage'), 'LandingPage');
const PlansPage = lazyRoute(() => import('./pages/PlansPage'), 'PlansPage');
const ClaimBusinessPage = lazyRoute(() => import('./pages/ClaimBusinessPage'), 'ClaimBusinessPage');
const ContactPage = lazyRoute(() => import('./pages/ContactPage'), 'ContactPage');
const AboutPage = lazyRoute(() => import('./pages/AboutPage'), 'AboutPage');
const TermsPage = lazyRoute(() => import('./pages/TermsPage'), 'TermsPage');
const SaveListingPage = lazyRoute(() => import('./pages/SaveListingPage'), 'SaveListingPage');
const LoginPage = lazyRoute(() => import('./pages/LoginPage'), 'LoginPage');
const ForgotPasswordPage = lazyRoute(() => import('./pages/ForgotPasswordPage'), 'ForgotPasswordPage');
const ResetPasswordPage = lazyRoute(() => import('./pages/ResetPasswordPage'), 'ResetPasswordPage');
const DashboardPage = lazyRoute(() => import('./pages/DashboardPage'), 'DashboardPage');
const ActivitiesPage = lazyRoute(() => import('./pages/ActivitiesPage'), 'ActivitiesPage');
const SchedulePage = lazyRoute(() => import('./pages/SchedulePage'), 'SchedulePage');
const BookingsPage = lazyRoute(() => import('./pages/BookingsPage'), 'BookingsPage');
const PackagesPage = lazyRoute(() => import('./pages/PackagesPage'), 'PackagesPage');
const MakeUpTokensPage = lazyRoute(() => import('./pages/MakeUpTokensPage'), 'MakeUpTokensPage');
const TermEnrolmentsPage = lazyRoute(() => import('./pages/TermEnrolmentsPage'), 'TermEnrolmentsPage');
const MonthlyBillingPage = lazyRoute(() => import('./pages/MonthlyBillingPage'), 'MonthlyBillingPage');
const InsightsPage = lazyRoute(() => import('@/pages/InsightsPage'), 'InsightsPage');
const MessagesPage = lazyRoute(() => import('./pages/MessagesPage'), 'MessagesPage');
const NotificationsPage = lazyRoute(() => import('./pages/NotificationsPage'), 'NotificationsPage');
const ReviewsPage = lazyRoute(() => import('./pages/ReviewsPage'), 'ReviewsPage');
const SettingsPage = lazyRoute(() => import('./pages/SettingsPage'), 'SettingsPage');
const BillingPage = lazyRoute(() => import('./pages/BillingPage'), 'BillingPage');
const EarningsPage = lazyRoute(() => import('./pages/EarningsPage'), 'EarningsPage');
const NotFoundPage = lazyRoute(() => import('./pages/NotFoundPage'), 'NotFoundPage');

/**
 * When Supabase parses a password-reset link it fires PASSWORD_RECOVERY. Because
 * we use HashRouter, the recovery lands on the app root — this sends the user to
 * the reset form. Lives inside the router so it can navigate.
 */
function RecoveryRedirect() {
  const { recovery } = useAuth();
  const navigate = useNavigate();
  useEffect(() => {
    if (recovery) navigate('/reset-password');
  }, [recovery, navigate]);
  // Supabase clears the token fragment only when it succeeds. A link whose token
  // it rejected is left as `#access_token=…`, which HashRouter shows as the 404.
  useEffect(() => {
    void supabase.auth.initialize().then(() => {
      if (/^#(access_token|error)/.test(window.location.hash)) {
        navigate('/forgot-password?expired=1', { replace: true });
      }
    });
  }, [navigate]);
  return null;
}

/** Captures a PostHog $pageview on every route change (HashRouter SPA). */
function PageviewTracker() {
  const location = useLocation();
  useEffect(() => {
    capturePageview();
  }, [location.pathname]);
  return null;
}

/** Reset the scroll position on navigation.
 *
 *  A router swap replaces the content but leaves the window where it was, so
 *  following a footer link left you at the bottom of the new page. QA read that
 *  as the links themselves being broken: "the 'Why BabyBrain', 'Plans &
 *  Pricing', 'Claim Your Business' and 'Contact Us' tabs all direct to the
 *  bottom of the page". The routes were right all along. */
function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
  }, [pathname]);
  return null;
}

/** Shown while a route's chunk is in flight. `data-bb-loading` keeps the
 *  index.html watchdog treating a slow chunk as "loading", not "wedged". */
function RouteFallback() {
  return <FullPageLoader label="Loading" />;
}

function App() {
  return (
    <AuthProvider>
      {/* Mounted once, globally — the portal has a full Sonner toast system
          installed (components/ui/sonner.tsx) but nothing ever called
          `toast()`; every save/delete either showed a page-local banner
          (invisible once you'd scrolled away) or nothing at all. `theme`
          is forced to light — this app has no dark mode, so leaving it on
          "system" would toast dark-on-dark for anyone with a dark OS. */}
      <Toaster theme="light" position="top-center" richColors closeButton />
      <HashRouter>
        <RecoveryRedirect />
        <ScrollToTop />
        <PageviewTracker />
        {/* Net around every routed page: a lazy chunk that fails to download
            after a redeploy, or a render fault, shows a Reload panel instead of
            an empty #root. Unkeyed so it never remounts the tree on a plain
            navigation; portal pages get a second, route-keyed boundary inside
            PortalLayout so recovering is as easy as switching tabs. */}
        <RouteErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            {/* Public pages */}
            <Route path="/" element={<LandingPage />} />
            <Route path="/plans" element={<PlansPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/claim-business" element={<ClaimBusinessPage />} />
            <Route path="/contact" element={<ContactPage />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/save-listing" element={<SaveListingPage />} />

            {/* Vendor Portal — auth-gated, with sidebar layout */}
            <Route element={<RequireAuth />}>
              <Route element={<PortalLayout />}>
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/activities" element={<ActivitiesPage />} />
                <Route path="/schedule" element={<SchedulePage />} />
                {/* Wix Availability was folded into Schedule — old links/bookmarks still land somewhere. */}
                <Route path="/wix-availability" element={<Navigate to="/schedule" replace />} />
                <Route path="/bookings" element={<BookingsPage />} />
                <Route path="/packages" element={<PackagesPage />} />
                <Route path="/make-up-tokens" element={<MakeUpTokensPage />} />
                <Route path="/term-enrolments" element={<TermEnrolmentsPage />} />
                {/* Monthly billing is not launched: production sends the old link to the dashboard. */}
                <Route path="/monthly-billing" element={monthlyPreviewEnabled() ? <MonthlyBillingPage /> : <Navigate to="/dashboard" replace />} />
                <Route path="/messages" element={<MessagesPage />} />
                <Route path="/notifications" element={<NotificationsPage />} />
                <Route path="/insights" element={<InsightsPage />} />
                <Route path="/reviews" element={<ReviewsPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/billing" element={<BillingPage />} />
                <Route path="/earnings" element={<EarningsPage />} />
              </Route>
            </Route>

            {/* Branded 404 — also reachable directly at #/404 */}
            <Route path="/404" element={<NotFoundPage />} />
            {/* An old-style link lands as `#access_token=…`, which HashRouter
                reads as a path. Hold on the loader while Supabase consumes it
                instead of flashing the 404. */}
            <Route
              path="*"
              element={/^#access_token=/.test(window.location.hash) ? <RouteFallback /> : <NotFoundPage />}
            />
          </Routes>
        </Suspense>
        </RouteErrorBoundary>
      </HashRouter>
    </AuthProvider>
  );
}

export default App;
