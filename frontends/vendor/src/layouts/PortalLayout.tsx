import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import SiteFooter from '@/components/SiteFooter';
import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  CalendarDays,
  CalendarRange,
  CalendarCheck,
  Package,
  Gift,
  MessageSquare,
  Bell,
  Settings,
  CreditCard,
  Crown,
  ChevronRight,
  HelpCircle,
  Menu,
  X,
  Star,
  TrendingUp,
  Lock,
  Wallet,
  LogOut,
  CalendarClock,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useUnreadMessages } from '@/lib/chat';
import { useUnreadNotifications } from '@/lib/notifications';
import { useAuth } from '@/auth/AuthProvider';
import { planMeta } from '@/lib/plans';
import { BrandIcon, BrandLogo } from '@/components/BrandLogo';
import { UnreadBadge } from '@/components/UnreadBadge';
import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';
import { PushPrompt } from '@/components/PushPrompt';
import { prefetchRoute, warmPortal } from '@/lib/prefetch';
import { useBoutiqueLook } from '@/lib/look';
import { monthlyPreviewEnabled } from '@/lib/monthlyBilling';

const sidebarItems = [
  { icon: LayoutDashboard, label: 'Dashboard', path: '/dashboard' },
  { icon: CalendarDays, label: 'Activities', path: '/activities' },
  { icon: CalendarRange, label: 'Schedule', path: '/schedule' },
  { icon: CalendarCheck, label: 'Bookings', path: '/bookings' },
  // Sheet 4 Dec, row 68: a term's enrolments are bookings, so they have their own tab (not Manage schedule).
  { icon: Users, label: 'Term enrolments', path: '/term-enrolments' },
  { icon: Package, label: 'Packages', path: '/packages' },
  { icon: Gift, label: 'Make-up tokens', path: '/make-up-tokens' },
  // Monthly billing (00268) is behind the same kind of preview flag as terms.
  { icon: CalendarClock, label: 'Monthly billing', path: '/monthly-billing', preview: 'monthly' as const },
  // Messaging is available on every tier, including Pay As You Grow.
  { icon: MessageSquare, label: 'Messages', path: '/messages' },
  { icon: Bell, label: 'Notifications', path: '/notifications' },
  { icon: Star, label: 'Reviews', path: '/reviews' },
  // Headline Premium feature ('pro'/'premium' in the DB), so it gets its own
  // tab and shows a lock on every tier below it.
  { icon: TrendingUp, label: 'Insights', path: '/insights', proOnly: true },
  { icon: Settings, label: 'Settings', path: '/settings' },
  { icon: Wallet, label: 'Earnings', path: '/earnings' },
  { icon: CreditCard, label: 'Billing', path: '/billing' },
];

export default function PortalLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { provider, subscription, signOut, adminView, leaveAdminView } = useAuth();
  const isPro = subscription?.plan === 'pro' || subscription?.plan === 'premium';
  const [isSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  // Preview look behind ?look=boutique. The bb-* class names below are hooks
  // for styles/look-boutique.css and do nothing when it's off.
  useBoutiqueLook();

  const plan = planMeta(subscription?.plan);
  /* Unread badge on the Messages tab (QA 04/09). Messaging is available on
     every tier, so the chat client always connects — except in admin view,
     which isn't in the vendor's chats. */
  const unreadMessages = useUnreadMessages(!adminView);
  /* Unread badge on the Notifications tab. Re-checks on every route change
     (not just an interval) so leaving /notifications — where the page marks
     the feed seen on mount — clears the bubble right away instead of waiting
     out the poll. */
  const unreadNotifications = useUnreadNotifications(provider?.id ?? null, location.pathname);
  // Installed portal: the unread count on the home-screen icon (Badging API; a no-op elsewhere).
  const badgeTotal = unreadMessages + unreadNotifications;
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    try {
      if (badgeTotal > 0) void nav.setAppBadge?.(badgeTotal)?.catch(() => {});
      else void nav.clearAppBadge?.()?.catch(() => {});
    } catch { /* unsupported */ }
  }, [badgeTotal]);
  const renewLabel = subscription?.current_period_end
    ? new Date(subscription.current_period_end).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric' })
    : '';

  // Close the mobile drawer whenever the route changes.
  const go = (path: string) => {
    setMobileOpen(false);
    navigate(path);
  };

  // Once the portal is up and idle, pull the three hot tabs' chunks so the
  // first hop to each is instant rather than a Suspense flash.
  useEffect(() => {
    warmPortal();
  }, []);

  const handleSignOut = async () => {
    setMobileOpen(false);
    await signOut();
    navigate('/login');
  };

  /* The portal owns its own scrolling: the root below is exactly one viewport
     tall and <main> is the only thing that scrolls. The document therefore has
     nothing to scroll — but it can still paint a scrollbar gutter beside the
     real one (Windows' "always show scrollbars", or a reserved gutter), which
     reads as a second, dead scrollbar running past the end of the content.
     Locking the document while the portal is mounted leaves exactly one bar.
     Public pages scroll the document normally and never render this layout,
     so the cleanup on unmount matters. */
  useEffect(() => {
    const el = document.documentElement;
    const previous = el.style.overflow;
    el.style.overflow = 'hidden';
    return () => { el.style.overflow = previous; };
  }, []);

  const fillsScreen = location.pathname.startsWith('/messages');

  return (
    <div className="bb-shell flex h-screen bg-gray-50">
      {/* Mobile top bar */}
      <header className="bb-topbar fixed inset-x-0 top-0 z-30 flex h-14 items-center justify-between border-b border-gray-200 bg-white px-4 md:hidden">
        <BrandLogo className="h-8" />
        <button
          onClick={() => setMobileOpen(true)}
          aria-label="Open menu"
          className="grid h-10 w-10 place-items-center rounded-lg border border-gray-200 text-gray-700"
        >
          <Menu className="h-5 w-5" />
        </button>
      </header>

      {/* Backdrop for the mobile drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar. The whole column scrolls as one — the nav keeps flex-1 so on
          a tall screen the plan card and Help still sit at the bottom, and the
          blocks below it are shrink-0 so a short screen overflows into a scroll
          rather than squashing them. */}
      <aside
        className={cn(
          'bb-side flex flex-col overflow-y-auto overscroll-contain bg-white border-r border-gray-200 h-full transition-transform duration-300',
          'fixed inset-y-0 left-0 z-50 md:static md:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
          isSidebarCollapsed ? 'w-20' : 'w-64'
        )}
      >
        {/* Mobile close button */}
        <button
          onClick={() => setMobileOpen(false)}
          aria-label="Close menu"
          className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-lg text-gray-500 hover:bg-gray-100 md:hidden"
        >
          <X className="h-5 w-5" />
        </button>
        {/* Logo */}
        <div className="shrink-0 px-5 py-4">
          {isSidebarCollapsed ? (
            <BrandIcon className="h-8 w-8" />
          ) : (
            <BrandLogo className="h-12" />
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 px-3 py-4 space-y-1">
          {sidebarItems.filter((item) => !('preview' in item) || monthlyPreviewEnabled()).map((item) => {
            const isActive = location.pathname === item.path;
            // Pro-only tabs stay visible but greyed, so the feature is
            // discoverable rather than hidden. The page itself explains the
            // upgrade, so the tab is still clickable.
            const locked = item.proOnly && !isPro;
            return (
              <button
                key={item.label}
                onClick={() => go(item.path)}
                onMouseEnter={() => prefetchRoute(item.path)}
                onFocus={() => prefetchRoute(item.path)}
                title={locked ? 'Insights is a Premium feature' : undefined}
                data-active={isActive || undefined}
                className={cn(
                  'bb-nav flex items-center w-full gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors relative',
                  isActive
                    ? 'bg-pink-50 text-[#FA4D8D]'
                    : locked
                      ? 'text-gray-400 hover:bg-gray-50'
                      : 'text-gray-700 hover:bg-gray-100'
                )}
              >
                <item.icon className="w-5 h-5 flex-shrink-0" />
                {!isSidebarCollapsed && (
                  <span className="flex-1 text-left">{item.label}</span>
                )}
                {/* QA 04/09: unread bubble on Messages, so a vendor knows to
                    look. Shown collapsed too — that's when it matters most. */}
                {item.path === '/messages' && !locked && (
                  <UnreadBadge count={unreadMessages} collapsed={isSidebarCollapsed} />
                )}
                {item.path === '/notifications' && !locked && (
                  <UnreadBadge count={unreadNotifications} collapsed={isSidebarCollapsed} label="notification" />
                )}
                {locked && !isSidebarCollapsed && <Lock className="w-3.5 h-3.5 flex-shrink-0" />}
              </button>
            );
          })}

          {/* Sign out sits with the nav items, directly under Billing. */}
          <button
            onClick={handleSignOut}
            title={isSidebarCollapsed ? 'Sign out' : undefined}
            className={cn(
              'bb-nav flex items-center w-full gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors',
              'text-gray-700 hover:bg-red-50 hover:text-red-600'
            )}
          >
            <LogOut className="w-5 h-5 flex-shrink-0" />
            {!isSidebarCollapsed && <span className="flex-1 text-left">Sign out</span>}
          </button>
        </nav>

        {/* Current Plan Card */}
        {!isSidebarCollapsed && (
          <div className="bb-plan shrink-0 mx-3 mb-4 p-4 bg-gradient-to-br from-pink-50 to-purple-50 rounded-xl border border-pink-100 text-center">
            <div className="flex items-center justify-center gap-2 mb-2">
              <div className="w-8 h-8 bg-gradient-to-br from-pink-400 to-purple-500 rounded-lg flex items-center justify-center">
                <Crown className="w-4 h-4 text-white" />
              </div>
            </div>
            <div className="text-xs text-gray-500 mb-0.5">Current plan</div>
            <div className="text-sm font-bold text-gray-900 mb-1">{plan.short}</div>
            <div className="text-xs text-gray-500 mb-3">
              {plan.isPaid && subscription?.current_period_end
                ? <>{subscription.cancel_at_period_end ? 'Access until' : 'Renews on'}<br />{renewLabel}</>
                : plan.price}
            </div>
            {/* QA 24/08: "When click 'Upgrade Plan' under current plan bottom
                left it just jumps up to current plan." It always went to
                /billing, which opens on the Current Plan card — so an
                "Upgrade" button showed you the plan you were already on, and
                reaching the tiers took a second click. An upgrade now goes
                straight to /plans; managing an existing paid plan still goes
                to /billing, which is where the card and invoices live. */}
            <button
              onClick={() => go(plan.isPaid ? '/billing' : '/plans')}
              className="flex items-center justify-center w-full gap-1 px-3 py-2 text-xs font-medium text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
            >
              {plan.isPaid ? (location.pathname === '/billing' ? 'Manage subscription' : 'Manage plan') : 'Upgrade plan'}
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* Help */}
        <div className="shrink-0 px-5 py-4 border-t border-gray-100">
          {/* Both of these were inert. They go to Contact, which is the help
              page this portal actually has. */}
          <button onClick={() => navigate('/contact')} className="flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900">
            <HelpCircle className="w-4 h-4" />
            {!isSidebarCollapsed && <span>Need help?</span>}
          </button>
          {!isSidebarCollapsed && (
            <div className="mt-1 text-xs text-gray-500">
              Visit our{' '}
              <button onClick={() => navigate('/contact')} className="text-[#FA4D8D] hover:underline">
                Help centre
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content. The route-keyed boundary means a page that throws (most
          often a stale lazy chunk after a redeploy) shows a Reload panel with
          the sidebar still in place — and switching to any other tab clears it,
          because the key change remounts a fresh boundary. */}
      <main className={`flex-1 overflow-auto pt-14 md:pt-0 ${fillsScreen ? '' : 'flex flex-col'}`}>
        {adminView && (
          <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            <span>
              <strong>Admin view</strong> — you're in {provider?.business_name ?? 'this vendor'}'s portal as a manager. Changes are live for the vendor.
            </span>
            <button
              onClick={leaveAdminView}
              className="rounded-md border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              Back to admin
            </button>
          </div>
        )}
        {/* Sticky footer: the flex-1 wrapper makes a short page (a few
            notifications, an empty list) fill the screen, so the footer sits at
            the bottom of it instead of riding up under the content. No min-h-0:
            the wrapper must not shrink below its content, or a tall page would
            overflow it and slide under the footer. Messages is the exception:
            its root is `h-full`, so it needs main itself as its height parent
            and keeps the footer below the fold, as before. */}
        {fillsScreen ? (
          <RouteErrorBoundary key={location.pathname} home="/dashboard">
            <Outlet />
          </RouteErrorBoundary>
        ) : (
          <div className="flex flex-1 flex-col">
            <RouteErrorBoundary key={location.pathname} home="/dashboard">
              <Outlet />
            </RouteErrorBoundary>
          </div>
        )}
        <SiteFooter />
      </main>
      {!adminView && <PushPrompt />}
    </div>
  );
}
