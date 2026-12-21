"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MotionPreferenceConfig } from "@/components/motion/motion-preference-config";
import { AppSidebar } from "@/components/layout/app-sidebar";
// Canvas-only decoration: no reason for its code to be in the shell's first load, and it
// renders nothing on the server anyway.
const AppStarfield = dynamic(
  () => import("@/components/layout/app-starfield").then((m) => m.AppStarfield),
  { ssr: false }
);
import { MobileNav } from "@/components/layout/mobile-nav";
import { ViewAsUserBanner } from "@/components/layout/view-as-user-banner";
import { ConnectivityBanner } from "@/components/layout/connectivity-banner";
import { OrbitLogo } from "@/components/orbit-logo";
import { AvatarBackfill } from "@/components/contacts/avatar-backfill";
import { DueNotificationsWatcher } from "@/components/notifications/due-notifications-watcher";
import { CloudNotesWatcher } from "@/components/notifications/cloud-notes-watcher";
import { PlanCelebrationWatcher } from "@/components/celebration/plan-celebration-watcher";
import { CreditsIntroWatcher } from "@/components/credits-intro/credits-intro-watcher";
import { LinkedInReminderWatcher } from "@/components/linkedin-reminder/linkedin-reminder-watcher";
import { PlanDowngradeWatcher } from "@/components/celebration/plan-downgrade-watcher";
import { ImportJobWatcher } from "@/components/imports/import-job-watcher";
import { CaptureJobWatcher } from "@/components/capture/capture-job-watcher";
import { GlobalJobProgressBar } from "@/components/jobs/global-job-progress-bar";
import { CommandPalette } from "@/components/layout/command-palette";
import { ComposeHost } from "@/components/email/compose-host";
import { HiddenSurfacesProvider } from "@/components/layout/hidden-surfaces";
import { Button } from "@/components/ui/button";
import { OPEN_COMMAND_PALETTE_EVENT, requestAskBar, showAskBarFor } from "@/lib/ask-bar-events";
import { MessageCircleQuestionMark, Search } from "lucide-react";
import { NotificationsPanelButton } from "@/components/notifications/notifications-panel";
import { FeedbackTrigger } from "@/components/feedback/feedback-trigger";
import { ThemeSync } from "@/components/theme-sync";
import { FEEDBACK_SURFACE_KEY } from "@/lib/surfaces";
import { cn } from "@/lib/utils";
import { useMediaQuery } from "@/lib/use-media-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Plan } from "@/lib/plan-limits";
import type { ThemePreference } from "@/lib/theme";

// Onboarding's "Enter orbit" landing: one page load per account ever shows it, so its scene stays
// out of every route's first load. Still server-rendered (the default) when the cookie is there,
// so it covers the very first paint; with no cookie it isn't rendered and its chunk never loads.
const OrbitArrival = dynamic(() =>
  import("@/components/onboarding/orbit-scene").then((m) => ({ default: m.OrbitArrival })),
);

// The guided tour's coach rail: only accounts mid-tour ever load it.
const TourRuntime = dynamic(
  () => import("@/components/tour/tour-runtime").then((m) => ({ default: m.TourRuntime })),
  { ssr: false },
);

const FloatingAskBar = dynamic(
  () =>
    import("@/components/layout/floating-ask-bar").then((m) => ({
      default: m.FloatingAskBar,
    })),
  { ssr: false },
);

export function AppShell({
  children,
  userId,
  clerkOn,
  demoMode,
  theme,
  plan,
  hidden,
  hiddenForUsers,
  comingSoon,
  navOrder,
  tierTags,
  viewingAsUser,
  linkedinReminder,
  creditsIntroDue,
  arrivalCookie,
  tour,
  radarOn,
  sidebarCollapsed: sidebarCollapsedSeed,
}: {
  children: React.ReactNode;
  userId: string;
  clerkOn: boolean;
  demoMode: boolean;
  theme: ThemePreference | null;
  plan: Plan;
  /** Surface keys hidden from THIS viewer. Empty for an exempt operator. */
  hidden: string[];
  /** Surface keys hidden from ordinary users, for the operator's "Hidden" tags. */
  hiddenForUsers: string[];
  /** Page keys marked coming soon, for the nav's "Soon" tags. */
  comingSoon: string[];
  /** Operator-chosen sidebar order, as surface keys. */
  navOrder: string[];
  /** Tier-limited pages to tag in the nav → the plans that may open them. */
  tierTags: Record<string, Plan[]>;
  viewingAsUser: boolean;
  /** The full-screen LinkedIn export reminder — see `LinkedInReminderWatcher`. */
  linkedinReminder: { due: boolean; requested: boolean; email: string | null };
  /** The one-time full-screen "your AI credits are here" moment — see `CreditsIntroWatcher`. */
  creditsIntroDue: boolean;
  /** The raw `orbit_arrival` cookie: onboarding's "Enter orbit" landing here — see `OrbitArrival`. */
  arrivalCookie: string | null;
  /**
   * The guided tour, when its coach rail should be on screen. A hydration seed only: the
   * runtime owns the live stop and writes it back fire-and-forget.
   */
  tour: { active: boolean; stop: string | null; hasApiKey: boolean; linkedinRequested: boolean };
  /** Radar is turned on (and not paused): until then /radar shows its Turn on screen without the Ask bar. */
  radarOn: boolean;
  /** The `orbit_sidebar` cookie says "closed": the desktop sidebar starts as its icon rail. */
  sidebarCollapsed: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  // Closed means the icon rail, never gone. Seeded from the cookie on the server so the first
  // paint is already in the right form; the form itself is CSS (`sidebar-open:` in theme.css).
  const [sidebarCollapsed, setSidebarCollapsed] = useState(sidebarCollapsedSeed);
  const toggleSidebar = useCallback(() => setSidebarCollapsed((was) => !was), []);
  // Remembered per browser. Also runs on mount, which only rewrites the value it was seeded from.
  useEffect(() => {
    document.cookie = `orbit_sidebar=${sidebarCollapsed ? "closed" : "open"}; path=/; max-age=31536000; samesite=lax`;
  }, [sidebarCollapsed]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.defaultPrevented) return;
      if (e.key.toLowerCase() !== "b") return;
      // ⌘B is bold in the composer, and means nothing to a text field we should take over.
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || target?.closest("input, textarea, select")) return;
      // Below this width the rail is the only form, so there is nothing to toggle.
      if (!window.matchMedia("(min-width: 64rem)").matches) return;
      e.preventDefault();
      toggleSidebar();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);
  // Only gates the rail's hover tooltips, which render nothing until hovered, so reading the
  // width in JS here cannot cause a hydration mismatch the way a layout switch would.
  const lgUp = useMediaQuery("(min-width: 1024px)");
  // One nav tree per viewport after hydrate. Until the match is known, keep both (SSR +
  // first paint) so desktop does not flash an empty rail and phones keep the bottom bar.
  const mdUp = useMediaQuery("(min-width: 768px)");
  const [navReady, setNavReady] = useState(false);
  useEffect(() => {
    setNavReady(true);
  }, []);
  const showDesktopNav = !navReady || mdUp;
  const showMobileNav = !navReady || !mdUp;
  // Arrays cross the server boundary; the nav does membership tests, so build the sets
  // once here rather than in each consumer on every render.
  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const comingSoonSet = useMemo(() => new Set(comingSoon), [comingSoon]);
  const hiddenForUsersSet = useMemo(
    () => new Set(hiddenForUsers),
    [hiddenForUsers]
  );
  const isOnboarding = pathname === "/onboarding";
  const isChat = pathname === "/chat";
  const isSettings =
    pathname === "/settings" || pathname.startsWith("/settings/");
  const isConstellation =
    pathname === "/graph" || pathname.startsWith("/graph/");
  // The reminders page is a three-pane workspace whose panes scroll on their own, so it
  // fills the viewport like /chat and /graph rather than scrolling as a document.
  const isReminders = pathname === "/reminders";
  // Knowledge is a list beside a dossier, each scrolling inside its own pane under a header
  // that holds still, so it is locked to the viewport as well.
  const isKnowledge = pathname === "/knowledge";
  const isViewportLocked = isChat || isConstellation || isReminders || isKnowledge;
  // The ask bar is not a link to /chat — it streams answers from `/api/chat` inline, so it IS chat.
  // Hiding the Chat page while leaving the bar up would leave the feature fully reachable
  // from every screen, which is the whole thing hiding is supposed to prevent.
  // The route rules live in `showAskBarFor` (smoke-ask-bar-visibility): tour, reminders and
  // knowledge keep their reasons there; /radar waits until Radar is on.
  const showAskBar = showAskBarFor(pathname, {
    tourActive: tour.active,
    chatHidden: hiddenSet.has("page.chat"),
    radarOn,
  });
  // Where the palette sends a typed question: the ask bar when it is on screen, /chat when
  // the page has no bar, and nowhere on /chat itself (its composer is already right there)
  // or when chat is hidden outright.
  const paletteAskMode = showAskBar
    ? "bar"
    : !isChat && !hiddenSet.has("page.chat")
      ? "chat"
      : null;

  if (isOnboarding) {
    return (
      <MotionPreferenceConfig>
        <div data-dock-squeeze className="min-h-dvh bg-background">
          <ThemeSync theme={theme} />
          <ConnectivityBanner />
          {children}
        </div>
      </MotionPreferenceConfig>
    );
  }

  return (
    <MotionPreferenceConfig>
      {/* data-warp-craft: the thing that drops away on lift-off and takes
          the touchdown judder on re-entry. Driven by `html[data-warp]` in
          globals.css so the server layout needs no knowledge of the journey. */}
      {/* Transparent in dark so the portalled starfield behind this tree
          shows through; the body still paints `--background` either way. */}
      <div className="flex h-dvh flex-col">
        {/* The far half of onboarding's "Enter orbit": server-rendered so it covers the very
            first paint, then pushed through by CSS. Outside the warp craft, which transforms. */}
        {arrivalCookie && <OrbitArrival cookie={arrivalCookie} />}
        <ConnectivityBanner />
        {viewingAsUser && (
          <ViewAsUserBanner hiddenCount={hiddenForUsersSet.size} />
        )}
        <div
          data-warp-craft
          className="flex min-h-0 flex-1 overflow-hidden bg-background dark:bg-transparent"
        >
          <ThemeSync theme={theme} />
          {/* On the constellation route, AppStarfield is still (one painted frame, no rAF loop) to serve as a deep dark sky backdrop. */}
          <AppStarfield still={isConstellation} />
          <AvatarBackfill />
          <DueNotificationsWatcher />
          <CloudNotesWatcher />
          <PlanCelebrationWatcher plan={plan} />
          {/* The credits intro and the export reminder both wait until the tour is over: two
              full-screen guides at once would be one too many. The intro mounts first; the
              reminder defers while any modal dialog is open, so they play one after the other. */}
          <CreditsIntroWatcher due={creditsIntroDue && !tour.active} />
          <LinkedInReminderWatcher {...linkedinReminder} due={linkedinReminder.due && !tour.active} />
          {tour.active && <TourRuntime seed={tour} hidden={hiddenSet} />}
          <PlanDowngradeWatcher key={userId} userId={userId} plan={plan} />
          <ImportJobWatcher />
          <CaptureJobWatcher />
          <GlobalJobProgressBar />
          <CommandPalette hidden={hiddenSet} comingSoon={comingSoonSet} askMode={paletteAskMode} />
          <ComposeHost userId={userId} hidden={hiddenSet} />
          {showDesktopNav && (
          <div
            data-app-sidebar
            data-collapsed={sidebarCollapsed ? "" : undefined}
            className="hidden h-full shrink-0 p-3 transition-[padding] duration-slow ease-house md:block sidebar-open:p-4"
            style={{ viewTransitionName: "app-sidebar" }}
          >
            <AppSidebar
              collapsed={sidebarCollapsed}
              rail={sidebarCollapsed || !lgUp}
              onToggle={toggleSidebar}
              pathname={pathname}
              clerkOn={clerkOn}
              demoMode={demoMode}
              plan={plan}
              hidden={hiddenSet}
              hiddenForUsers={hiddenForUsersSet}
              comingSoon={comingSoonSet}
              navOrder={navOrder}
              tierTags={tierTags}
            />
          </div>
          )}
          {/* The scroll column. Not itself the <main> landmark: it also holds the phone
              header and the bottom nav, which are not page content. */}
          <div
            id="app-main-scroll"
            // The feedback dock's room is padding on THIS column, so its scrollbar stays at the
            // screen's right edge, beside the panel, and the page (and its bell) narrow inside.
            data-dock-squeeze
            className={cn(
              "relative flex h-full min-h-0 flex-1 flex-col",
              // A locked page (Chat, the constellation) fits itself to the viewport. Under
              // 500px tall — a landscape phone, or 200% zoom — that left Chat's thread 0px
              // tall, so there the column scrolls like any other page.
              isViewportLocked
                ? "overflow-hidden [@media(max-height:500px)]:overflow-y-auto"
                : "overflow-y-auto overscroll-contain",
              // Focus and scrollIntoView stop clear of the sticky section headers at the top
              // and the bottom nav, ask bar and corner cards floating over the bottom (WCAG
              // 2.4.11). The bottom value is the content's own reserved padding, below.
              "scroll-pt-12 scroll-pb-[max(calc(var(--orbit-bottom-nav)+5rem),var(--orbit-corner-reserve))] md:scroll-pb-[max(6rem,var(--orbit-corner-reserve))]",
            )}
          >
            <header
              className="z-30 flex shrink-0 items-center justify-between border-b border-border/70 bg-background/95 px-4 py-3 backdrop-blur md:hidden"
              style={{ viewTransitionName: "app-mobile-header" }}
            >
              <Link
                href="/"
                className="flex items-center gap-2.5"
                title="Back to landing page"
              >
                <span data-app-logo className="inline-flex shrink-0">
                  <OrbitLogo size="md" plan={plan} />
                </span>
                <span className="font-[family-name:var(--font-display)] text-lg leading-none text-ink">
                  Orbit
                </span>
              </Link>
              {/* The feedback widget is a sibling of this shell and cannot render into
                  this header, so its mobile copy is mounted here and talks to the widget
                  through `src/lib/feedback-events.ts`. Gated on the same surface key the
                  widget itself is, or it asks a component that is not mounted to open.

                  Left of the bell: the bell is the more-used control and keeps the outer
                  corner, matching the desktop rail where feedback sits below it. */}
              <div className="flex items-center gap-2">
                {/* Phones have no ⌘K, so this is the palette's only door on one — and
                    jumping straight to a person is most of what it is for. */}
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="Search"
                  // The same round glass as the feedback and bell buttons beside it.
                  className="size-10 rounded-full border-border/70 bg-background/90 shadow-md backdrop-blur-md hover:bg-background"
                  onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT))}
                >
                  <Search className="h-4 w-4" />
                </Button>
                {/* Ask was two taps away on a phone, as the first row of More. One tap here:
                    the bar where this page has it, Chat where it does not, and no button on
                    Chat itself or when chat is hidden (the palette's own rule). */}
                {paletteAskMode && (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="Ask your network"
                    className="size-10 rounded-full border-border/70 bg-background/90 shadow-md backdrop-blur-md hover:bg-background"
                    onClick={() => (paletteAskMode === "bar" ? requestAskBar() : router.push("/chat"))}
                  >
                    {/* Not the sparkles this row once had in More: those are Capture's, in the bar below. */}
                    <MessageCircleQuestionMark className="h-4 w-4" />
                  </Button>
                )}
                {!hiddenSet.has(FEEDBACK_SURFACE_KEY) && <FeedbackTrigger />}
                <NotificationsPanelButton />
              </div>
            </header>

            <div
              className={cn(
                // `--orbit-dock-w` is the room the feedback dock is taking (0 unless it is open
                // and docked): the bell stays at the page's right edge as the page narrows,
                // and slides with it on the same curve. Once the dock is open it also tucks 1.25rem
                // closer to the panel (the `min()` is 0 while the dock is closed), which leaves that
                // much more air between the page's content and the bell.
                "fixed right-5 z-30 hidden md:block md:right-[calc(2rem+var(--orbit-dock-w)-min(1.25rem,var(--orbit-dock-w)))] md:transition-[right] md:duration-slow md:ease-house",
                // The preview banner is in the layout flow but this button is fixed to the
                // viewport, so it has to step down out from under it by hand.
                viewingAsUser ? "top-12" : "top-5 md:top-6"
              )}
            >
              <NotificationsPanelButton tooltip />
            </div>

            <main
              id="main-content"
              // The skip link's target and where focus lands after a navigation.
              tabIndex={-1}
              className={cn(
                "mx-auto flex w-full max-w-6xl flex-col px-4 py-6 outline-none md:px-10 md:py-8",
                // Gutter for a page that floats a fixed rail over the right edge — the
                // contacts A-Z scrubber is the one that does. It is an opaque card, so
                // whatever it covers is gone, not dimmed. It publishes the variable only
                // while mounted, so every other route pays nothing. On the content column
                // rather than <main>, which also wraps the app header: insetting the logo
                // and bell on one route would make the header jump between pages.
                // The base padding is carried inside the calc rather than left to the
                // horizontal padding above: a right-padding utility set straight from the
                // variable OVERRIDES that padding, so every route without a rail lost its
                // right padding entirely and ran flush to the screen edge.
                //
                // Note the wording — no utility class is spelled out literally here. The
                // Tailwind scanner regex-matches candidates across the raw file, comments
                // included, so an example class written in prose is compiled for real. An
                // illustrative arbitrary value in this very comment generated an invalid
                // rule and took the entire stylesheet down with it.
                "pr-[calc(1rem+var(--content-rail-gutter,0px))]",
                // From md the bell and feedback rail floats over the right edge (2rem inset,
                // 2.5rem wide), so the column always reserves 5rem there, or the contacts
                // rail's gutter if that is larger.
                "md:pr-[max(5rem,calc(2.5rem+var(--content-rail-gutter,0px)))]",
                isViewportLocked
                ? cn(
                    "min-h-0 flex-1 overflow-hidden [@media(max-height:500px)]:flex-none [@media(max-height:500px)]:overflow-visible",
                    // Reminders and Knowledge fill this box through flex, so reserving the
                    // corner's cards here ends their panes above them while jobs run. Chat
                    // and the constellation size themselves from the viewport instead, and
                    // raise the corner above their own controls.
                    isReminders || isKnowledge
                      ? "pb-[max(var(--orbit-bottom-nav),var(--orbit-corner-reserve))] md:pb-[max(2rem,var(--orbit-corner-reserve))]"
                      : "pb-[var(--orbit-bottom-nav)] md:pb-8",
                  )
                  : // A scrolling page also reserves what the corner's cards take
                    // (`--orbit-corner-reserve`), so its last row scrolls up clear of them.
                    isSettings
                    ? "flex-1 pb-[max(var(--orbit-bottom-nav),var(--orbit-corner-reserve))] md:pb-[max(2rem,var(--orbit-corner-reserve))]"
                    : "flex-1 pb-[max(calc(var(--orbit-bottom-nav)+5rem),var(--orbit-corner-reserve))] md:pb-[max(6rem,var(--orbit-corner-reserve))]",
                isConstellation && "py-4 md:py-5",
              )}
            >
              <HiddenSurfacesProvider value={hiddenSet}>{children}</HiddenSurfacesProvider>
            </main>

            {showAskBar && <FloatingAskBar />}
            {showMobileNav && (
            <MobileNav
              clerkOn={clerkOn}
              demoMode={demoMode}
              hidden={hiddenSet}
              comingSoon={comingSoonSet}
              navOrder={navOrder}
              tierTags={tierTags}
            />
            )}
          </div>
        </div>
      </div>
    </MotionPreferenceConfig>
  );
}
