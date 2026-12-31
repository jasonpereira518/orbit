import { auth } from "@clerk/nextjs/server";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { FeedbackTrigger } from "@/components/feedback/feedback-trigger";
import { FeedbackWidgetLazy } from "@/components/feedback/feedback-widget-lazy";
import { SurveyPromptLazy } from "@/components/surveys/survey-prompt-lazy";
import { COSMO_SURFACE_KEY, FEEDBACK_SURFACE_KEY } from "@/lib/surfaces";
import { shouldShowTermsNotice } from "@/lib/legal";
import { AppShell } from "@/components/layout/app-shell";
import { ViewerPlanProvider } from "@/components/viewer-plan";
import { managedKeysConfigured } from "@/lib/ai-access";
import { SectionFlash } from "@/components/layout/section-flash";
import { TermsUpdateNotice } from "@/components/legal/terms-update-notice";
import { PresenceHeartbeat } from "@/components/layout/presence-heartbeat";
import { LearnedBrandColors } from "@/components/layout/learned-brand-colors";
import { registerLearnedBrands } from "@/lib/brand-colors";
import {
  EMPTY_ORG_BRAND_COLORS,
  learnOrgBrandColors,
  loadOrgBrandColors,
  peekOrgBrandColors,
} from "@/lib/org-brand-learn";
import { OfflineSync } from "@/components/layout/offline-sync";
import { MeetingSessionProvider } from "@/components/capture/meeting-session";
import { VoiceDock } from "@/components/chat/voice/voice-dock";
import { captureAttribution } from "@/lib/attribution-capture";
import { captureRadarTimeZone, radarIsOnFromSettings } from "@/lib/radar/digest";
import { TZ_COOKIE, isValidTimeZone } from "@/lib/reminder-due-bucket";
import {
  bootstrapAuthenticatedUser,
  isClerkConfigured,
  isDemoMode,
} from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { aiDenialFromSettings } from "@/lib/ai-access";
import { creditPeriodFor } from "@/lib/credits/ledger";
import { getLinkedInReminderState } from "@/lib/linkedin-reminder";
import { tourRailVisible } from "@/lib/tour/tour-state";
import { isOnboardingGatedPath, needsOnboarding } from "@/lib/onboarding";
import { resolveSurfaceVisibility } from "@/lib/surface-visibility";
import { resolveThemePreference } from "@/lib/theme";
import { isHeldByStealth } from "@/lib/site-access";
import { stealthWaitlistUrl } from "@/lib/waitlist-host";
import { isCreditsIntroDue } from "@/lib/credits-intro";

/**
 * No route in this group can be statically prerendered: every one of them resolves a
 * session, and the layout below redirects anyone without one. Without this, Next treats
 * pages that take no params as static candidates and prerenders them at build time, where
 * `requireUserId()` throws `UnauthorizedError` and fails the whole build rather than the
 * request — which is exactly what /contacts/new started doing once it began reading the
 * plan. Same reason `(admin)` and `(checkout)` set it.
 */
export const dynamic = "force-dynamic";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const clerkOn = isClerkConfigured();
  const demoMode = isDemoMode();
  // `auth()` is called unguarded here rather than through `requireUserId()` because this
  // layout also needs `clerkOn`/`demoMode` for rendering, not just a user id. But it needs
  // the same guard `requireUserId()` documents: a session whose account was just deleted
  // (e.g. via the Clerk account portal's own "Delete account") can fail verification with a
  // thrown error rather than a clean `null`, and an unhandled throw here crashes every page
  // under this layout with a generic Server Components render error instead of the sign-in
  // redirect a merely-signed-out visitor gets.
  let clerkUserId: string | null = null;
  if (clerkOn) {
    try {
      ({ userId: clerkUserId } = await auth());
    } catch {
      clerkUserId = null;
    }
  }
  const userId = clerkOn ? clerkUserId : isDemoMode() ? "demo-user" : null;

  if (clerkOn && !userId) {
    redirect("/sign-in");
  }

  if (!userId) {
    redirect("/");
  }

  const settings = await bootstrapAuthenticatedUser(userId);

  // Moves the first-touch cookie onto the account, once. A no-op UPDATE after the first
  // time — the write filters on `signup_attributed_at IS NULL` in SQL.
  //
  // Deferred rather than awaited: this is the layout that wraps the entire product, so
  // anything on its critical path is added to the TTFB of every authenticated navigation
  // — and nothing rendered below reads the result. It only ever reads `cookies()` (never
  // sets one) and swallows its own failures, which is what makes it safe to run after the
  // response is flushed.
  after(() => captureAttribution(userId));

  // The user's zone for everything that runs without a browser in front of it (MCP, capture
  // jobs, cron): `PresenceHeartbeat` keeps the cookie on this browser's zone, and the saved
  // copy follows it here. Compared in memory first, so a settled zone costs no statement.
  const cookieJar = await cookies();
  const browserTz = cookieJar.get(TZ_COOKIE)?.value;
  // Set by onboarding's "Enter orbit" for the one load that follows it. Read by its literal
  // name and handed on raw: AppShell's OrbitArrival validates it (orbit-scene.tsx), so this
  // layout's budgeted server graph (scripts/smoke-server-graph.ts) doesn't grow.
  const arrivalCookie = cookieJar.get("orbit_arrival")?.value ?? null;
  if (isValidTimeZone(browserTz) && browserTz !== settings.radarDigestTz) {
    after(() => captureRadarTimeZone(userId, browserTz).catch(() => undefined));
  }

  // The real gate is `requireUserId()`, which throws `AccountSuspendedError` and covers
  // Server Action POSTs that never re-run this layout. This is only the friendly surface:
  // without it a suspended user would hit an error boundary instead of an explanation.
  if (settings.suspendedAt) redirect("/suspended");

  // Stealth's second layer: an account made during stealth without an invitation (a Google
  // sign-in on /sign-in creates one) waits on the waitlist like everyone else. The real gate
  // is `requireUserId()`; this is the friendly surface, as for suspension above.
  if (clerkOn && (await isHeldByStealth(userId, settings))) redirect(stealthWaitlistUrl());

  // First-run gate. This HAS to happen here, above <AppShell>, not in the (main) layout
  // below it: by the time a nested layout redirects, this layout has already rendered and
  // Next has flushed the shell, so the redirect degrades from a 307 into a client-side one
  // that re-renders the router mid-hydration — which throws "Rendered more hooks than
  // during the previous render" inside Next's own Router and blanks the page. Redirecting
  // before anything renders keeps it a clean server redirect.
  //
  // `x-pathname` is set by `src/proxy.ts`; `needsOnboarding` is request-cached, so the
  // (main) layout's own read of it costs nothing.
  const pathname = (await headers()).get("x-pathname") ?? "";
  if (isOnboardingGatedPath(pathname) && (await needsOnboarding(userId))) {
    redirect("/onboarding");
  }

  // Accounts that predate Clerk's consent checkbox, and anyone who has not accepted the
  // current TERMS_VERSION, are asked once in the shell rather than never (B9a).
  const showTermsNotice = shouldShowTermsNotice({
    clerkOn,
    demoMode,
    termsVersion: settings.termsVersion,
  });

  const theme = resolveThemePreference(settings.theme);

  // Both feed the same render and neither reads the other, so they go together rather than
  // back to back — one round trip on the critical path instead of two.
  //
  // `plan` is only for the tier ring on the mark; `getEntitlements` is request-cached and
  // reads the same `user_settings` row bootstrapped above, so it costs nothing extra.
  //
  // `visibility` is which surfaces this viewer may see. Resolved here, in the one server
  // layout that wraps the whole product, because the nav lives in client components that
  // cannot read the database themselves. `hiddenForUsers` rides along so an exempt operator
  // can be shown a "Hidden" tag on items their users are not getting — see `AppSidebar`.
  //
  // `linkedinReminder` arms the once-per-account "Is your LinkedIn export ready?" screen.
  // It is free on nearly every request: the settings row above answers it unless the
  // account is 24h–14d old and has not been shown it yet — only then is `imports` read.
  // Brand colors are cosmetic. A memo hit stays on the critical path; a miss used to block
  // first bytes on a whole-network company/school scan (~120 ms DB at 25k). Serve empty on
  // miss and fill the memo in `after()` so the next navigation has colors.
  const brandHit = peekOrgBrandColors(userId);
  const [{ plan, canUseMeetings }, visibility, linkedinReminder, planConfig] = await Promise.all([
    getEntitlements(userId),
    resolveSurfaceVisibility(userId),
    getLinkedInReminderState(userId, settings),
    getEffectivePlanConfig(),
  ]);
  const brandColors = brandHit ?? EMPTY_ORG_BRAND_COLORS;
  // The server-component realm has its own copy of the registry; the client component below
  // fills the SSR and browser ones.
  registerLearnedBrands(brandColors.learned);
  after(() => {
    void loadOrgBrandColors(userId)
      .then((colors) => {
        if (colors.missing.length) {
          return learnOrgBrandColors(userId, colors.missing);
        }
      })
      .catch(() => {});
  });

  // Whether included AI can run on this deployment at all — see ViewerPlanProvider.
  const includedAiAvailable = Object.values(managedKeysConfigured()).some(Boolean);
  const aiReason = aiDenialFromSettings(userId, settings, planConfig);
  const creditsResetAt = planConfig[plan].monthlyCredits ? creditPeriodFor(settings).end.toISOString() : null;
  // The one-time "your AI credits are here" screen. Free: answered from the row already read.
  const creditsIntroDue = isCreditsIntroDue({
    createdAt: settings.createdAt,
    shownAt: settings.creditsIntroShownAt ?? null,
    plan,
    includedAiAvailable,
    config: planConfig,
  });

  return (
    <ViewerPlanProvider value={{ plan, includedAiAvailable, aiReason, creditsResetAt, planConfig }}>
      {/* Renders nothing. Before AppShell, not inside it: siblings render in order, so every
          color the shell and the page ask for is registered by then. */}
      <LearnedBrandColors brands={brandColors.learned} />
      {/* Above AppShell, so a meeting that is recording keeps recording while the page under
          it changes — the recorder cannot live in a page. The widget it drives is rendered
          by AppShell's bottom-right job stack. */}
      <MeetingSessionProvider canUseMeetings={canUseMeetings}>
      <AppShell
      userId={userId}
      clerkOn={clerkOn}
      demoMode={demoMode}
      theme={theme}
      plan={plan}
      hidden={[...visibility.hidden]}
      hiddenForUsers={[...visibility.hiddenForUsers]}
      comingSoon={[...visibility.comingSoonMarked]}
      navOrder={visibility.navOrder}
      // An exempt operator sees every tier rule (they can open the page, but should see
      // who cannot); anyone else sees only the pages their own plan is locked out of.
      tierTags={Object.fromEntries(visibility.exempt ? visibility.tierRules : visibility.tierLocked)}
      viewingAsUser={visibility.viewingAsUser}
      linkedinReminder={{ ...linkedinReminder, email: settings.email ?? null }}
      creditsIntroDue={creditsIntroDue}
      arrivalCookie={arrivalCookie}
      sidebarCollapsed={cookieJar.get("orbit_sidebar")?.value === "closed"}
      radarOn={radarIsOnFromSettings(settings.radarEnabledAt, settings.radarPaused)}
      tour={{
        active: tourRailVisible(settings),
        stop: settings.tourStop,
        hasApiKey: aiReason === null,
        linkedinRequested: settings.linkedinExportRequestedAt != null,
      }}
    >
      {/* Renders nothing; keeps `last_active_at` fresh enough for the admin roster to
          answer "active now". One per tab, not one per route. */}
      <PresenceHeartbeat />

      {/* Renders nothing either. Sends changes queued while offline once the connection
          is back, and re-renders a page that sat through a long outage. Here rather than
          in AppShell so onboarding gets it too, and so it is handed this account's id. */}
      <OfflineSync userId={userId} />

      {/* Also renders nothing. Glows whatever `#id` the URL names, so any link that points
          at a card — every account alert does — lands with that card called out. Mounted
          here so it works on every route rather than being wired up page by page. */}
      <SectionFlash />
      {showTermsNotice && <TermsUpdateNotice />}
      {children}
      </AppShell>
      {/* Above any page, like the meeting recorder: an Orbit Voice call keeps going when you
          leave Chat, and docks at the middle right until you come back. Inside the meeting
          provider so a call can start the recorder ("record this meeting"). */}
      <VoiceDock orb={!visibility.hidden.has(COSMO_SURFACE_KEY)} tourActive={tourRailVisible(settings)} hidden={[...visibility.hidden]} />
      </MeetingSessionProvider>

      {/* Deliberately a SIBLING of AppShell, not a child. AppShell early-returns a bare
          shell for `/onboarding`, so mounting inside it would need the widget in two
          branches that must never drift — and first-run friction is the feedback most
          worth having. Being outside `data-warp-craft` also keeps the button from flying
          away during the upgrade warp.

          Not mounted at all when an operator has hidden the surface, rather than mounted
          and invisible: the two other doors (the mobile "More" sheet, Settings → Help)
          dispatch an event AT this component, so leaving it mounted-but-hidden would turn
          them into buttons that do nothing. */}
      {!visibility.hidden.has(FEEDBACK_SURFACE_KEY) && (
        <>
          {/* The desktop rail button, directly under the notifications bell. Rendered here, with the
              page, rather than by the lazy widget: that is a client-only chunk, so a button it
              rendered appeared a beat after the bell. A press before the widget has loaded is not
              lost: `requestFeedbackOpen` waits until the widget subscribes. The offset matches the
              bell's in `app-shell.tsx` and moves with the page's right edge the same way
              (`--orbit-dock-w`, including the dock's 1.25rem tuck). Inline, not its own file: the
              layout's server graph (scripts/smoke-server-graph.ts) is budgeted per file. */}
          <div
            className={`fixed right-5 z-30 hidden md:right-[calc(2rem+var(--orbit-dock-w)-min(1.25rem,var(--orbit-dock-w)))] md:block md:transition-[right] md:duration-slow md:ease-house ${
              visibility.viewingAsUser ? "top-[5.5rem]" : "top-[4.25rem] md:top-[4.75rem]"
            }`}
          >
            <FeedbackTrigger tooltip />
          </div>
          <FeedbackWidgetLazy viewingAsUser={visibility.viewingAsUser} />
        </>
      )}

      {/* The micro-survey: renders nothing unless one is due, which is almost always. Not
          shown while an operator is viewing as someone else, so a prompt is never answered on
          a person's behalf. */}
      {!visibility.viewingAsUser && (
        <SurveyPromptLazy canSendFeedback={!visibility.hidden.has(FEEDBACK_SURFACE_KEY)} />
      )}
    </ViewerPlanProvider>
  );
}
