import { redirect } from "next/navigation";
import { getEmailSettings, getPlanOverview, getSettings } from "@/actions/settings";
import { listGoals } from "@/actions/goals";
import { getDisplayProfile, isClerkConfigured } from "@/lib/auth";
import { AppearanceSettings } from "@/components/settings/appearance-settings";
import { CalendarFeedSettings } from "@/components/settings/calendar-feed-settings";
import { DataSettings } from "@/components/settings/data-settings";
import { GoalsSettings } from "@/components/settings/goals-settings";
import { EmailSettings } from "@/components/settings/email-settings";
import { TargetCompaniesSettings } from "@/components/settings/target-companies-settings";
import { getSchools, getTargetCompanies } from "@/actions/target-companies";
import { CreditsSettings } from "@/components/settings/credits-settings";
import { HelpSettings } from "@/components/settings/help-settings";
import { YourFeedback } from "@/components/settings/your-feedback";
import { IntegrationsSettings } from "@/components/settings/integrations-settings";
import { NotificationSettings } from "@/components/settings/notification-settings";
import { RadarDigestSetting } from "@/components/settings/radar-digest-setting";
import { MeetingNudgeSetting } from "@/components/settings/meeting-nudge-setting";
import { PlanSettings } from "@/components/settings/plan-settings";
import {
  AboutYouSettings,
  AccountSettings,
  SocialLinksSettings,
} from "@/components/settings/profile-settings";
import { SettingsSection } from "@/components/settings/settings-section";
import { SettingsSectionNav } from "@/components/settings/settings-section-nav";
import {
  INTEGRATION_PARAM,
  INTEGRATION_TABS,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  movedToPageAnchor,
  type SettingsGroupKey,
  type SettingsSectionId,
} from "@/components/settings/sections";
import { requireUserId } from "@/lib/auth";
import { mayUseMorningMessage } from "@/lib/morning-message/audience";
import { vapidPublicKey } from "@/lib/push";
import { tourResumable } from "@/lib/tour/tour-state";
import { ensureUserSettings } from "@/lib/user-settings";
import { resolveSurfaceVisibility } from "@/lib/surface-visibility";
import { surfaceKeyForSettingsId, FEEDBACK_SURFACE_KEY } from "@/lib/surfaces";
import { speechAllowance } from "@/lib/speech-quota";
import { quotaState } from "@/lib/speech-limits";
import { COSMO_SURFACE_KEY } from "@/lib/surfaces";
import type { SpeechAllowances } from "@/components/settings/speech-usage-card";
import { RenderStamp } from "@/components/layout/render-stamp";
import { PageHeader } from "@/components/layout/page-header";
import { cookies } from "next/headers";
import { after } from "next/server";
import { captureRadarTimeZone } from "@/lib/radar/digest";
import { TZ_COOKIE } from "@/lib/reminder-due-bucket";

export const metadata = { title: "Settings" };

/**
 * Anchor for a card that stands alone. Ids and grouping live in `sections.ts`.
 *
 * Renders nothing at all when an operator has hidden this section — not a placeholder, and
 * not an empty anchor div, which would leave a gap in its group.
 */
function Section({
  id,
  hidden,
  children,
}: {
  id: SettingsSectionId;
  hidden: ReadonlySet<string>;
  children: React.ReactNode;
}) {
  if (hidden.has(surfaceKeyForSettingsId(id))) return null;
  return (
    <div id={id} className="scroll-mt-8">
      {children}
    </div>
  );
}

const GROUP = Object.fromEntries(SETTINGS_GROUPS.map((g) => [g.key, g])) as Record<
  SettingsGroupKey,
  (typeof SETTINGS_GROUPS)[number]
>;

/**
 * One of the named groups, and the rail's anchor for it. Renders nothing when every
 * card in it is hidden, so a label never floats above an empty stretch of page — and the
 * rail, built from the same visibility, never offers a row that scrolls nowhere.
 */
function Group({
  group,
  visible,
  children,
}: {
  group: SettingsGroupKey;
  visible: boolean;
  children: React.ReactNode;
}) {
  if (!visible) return null;
  const { id, label } = GROUP[group];
  return (
    <section id={id} aria-labelledby={`${id}-label`} className="scroll-mt-8 space-y-4">
      <h2
        id={`${id}-label`}
        className="px-1 text-[0.8125rem] font-semibold tracking-[0.08em] text-muted-foreground uppercase"
      >
        {label}
      </h2>
      {children}
    </section>
  );
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // A dialog page that moved back onto this page: land on it instead of an empty dialog.
  const requested = (await searchParams)[INTEGRATION_PARAM];
  const movedTo = movedToPageAnchor(typeof requested === "string" ? requested : null);
  if (movedTo) redirect(`/settings#${movedTo}`);

  const userId = await requireUserId();
  const [
    initialSettings,
    initialGoals,
    profile,
    planOverview,
    visibility,
    targetCompanies,
    schools,
    settingsRow,
    meetingAllowance,
    shortformAllowance,
    emailSettings,
  ] = await Promise.all([
    getSettings(),
    listGoals(),
    getDisplayProfile(),
    getPlanOverview(),
    resolveSurfaceVisibility(userId),
    getTargetCompanies(),
    getSchools(),
    ensureUserSettings(userId),
    speechAllowance(userId, "meeting"),
    speechAllowance(userId, "shortform"),
    // Loaded here, not by the section on mount: this page replaceStates on mount (OAuth
    // params, hash cleanup), and a Next router restore drops any server action queued at
    // that moment — the section would sit on its skeleton forever. Null when hidden.
    getEmailSettings().catch(() => null),
  ]);
  // `speechAllowance` returns a Date; the plan card's meters are client components, so hand
  // it down as an ISO string the same way `managed-ai-policy`'s allowance already does.
  const speechAllowances: SpeechAllowances = {
    meeting: { ...meetingAllowance, resetsAt: meetingAllowance.resetsAt.toISOString() },
    shortform: { ...shortformAllowance, resetsAt: shortformAllowance.resetsAt.toISOString() },
  };
  if (!visibility.hidden.has(COSMO_SURFACE_KEY)) {
    // Lazy, like everywhere voice/minutes is used: it stays out of other pages' graphs.
    const { voiceMinutes } = await import("@/lib/voice/minutes");
    const cosmo = await voiceMinutes(userId).catch(() => null);
    if (cosmo)
      speechAllowances.assistant = {
        limit: cosmo.limit,
        used: cosmo.used,
        resetsAt: cosmo.resetsAt.toISOString(),
        ...quotaState(cosmo.used, cosmo.limit),
      };
  }

  const { hidden } = visibility;
  const shows = (id: SettingsSectionId) => !hidden.has(surfaceKeyForSettingsId(id));
  // Radar's Monday email is offered only to someone who can open Radar, and its zone is
  // captured the same way the page does it. Email insights on the Google page rides the
  // same release.
  const radarLive = !hidden.has("page.radar") && !visibility.comingSoon.has("page.radar");
  if (radarLive) {
    const tz = (await cookies()).get(TZ_COOKIE)?.value;
    after(() => captureRadarTimeZone(userId, tz).catch(() => undefined));
  }

  // Section pages follow their own settings surface; account pages follow /imports, so
  // hiding it can't be undone by reaching it through Settings. The Google page's Gmail
  // block follows /recruiters.
  const integrationTabs = INTEGRATION_TABS.filter((tab) =>
    "section" in tab ? shows(tab.section) : !hidden.has(tab.surface)
  ).map((tab) => tab.id);

  const groupVisible = (group: SettingsGroupKey) =>
    group === "integrations"
      ? integrationTabs.length > 0
      : SETTINGS_SECTIONS.some((s) => s.group === group && shows(s.id)) ||
        // About you and Your socials sit under `settings-profile`'s key (see `sections.ts`).
        (group === "about" && shows("settings-profile"));

  const railSections = SETTINGS_GROUPS.filter((g) => groupVisible(g.key)).map((g) => ({
    id: g.id,
    label: g.label,
  }));

  return (
    <div className="mx-auto max-w-2xl space-y-10">
      <RenderStamp />
      <PageHeader
        title="Settings"
        description="Your account, how Orbit behaves, what it connects to, and your data."
      />

      <Group group="account" visible={groupVisible("account")}>
        <Section id="settings-profile" hidden={hidden}>
          <AccountSettings profile={profile} clerkEnabled={isClerkConfigured()} />
        </Section>
        <Section id="settings-plan" hidden={hidden}>
          <PlanSettings
            entitlements={planOverview.entitlements}
            usage={planOverview.usage}
            demoAccount={planOverview.demoAccount}
            config={planOverview.planConfig}
            speech={speechAllowances}
          />
        </Section>
      </Group>

      <Group group="about" visible={groupVisible("about")}>
        {shows("settings-profile") ? (
          <div id="settings-about" className="scroll-mt-8">
            <AboutYouSettings
              initialSenderBio={initialSettings.senderBio}
              initialCareer={initialSettings.careerProfile}
            />
          </div>
        ) : null}
        <Section id="settings-goals" hidden={hidden}>
          <GoalsSettings initialGoals={initialGoals} />
        </Section>
        <Section id="settings-targets" hidden={hidden}>
          <TargetCompaniesSettings
            initialCompanies={targetCompanies}
            initialSchools={schools}
          />
        </Section>
        {shows("settings-profile") ? (
          <div id="settings-socials" className="scroll-mt-8">
            <SocialLinksSettings initialSocialLinks={initialSettings.socialLinks} />
          </div>
        ) : null}
      </Group>

      <Group group="preferences" visible={groupVisible("preferences")}>
        {shows("settings-appearance") ? (
          <SettingsSection title="Appearance" description="How Orbit looks on your screen.">
            <AppearanceSettings initialTheme={initialSettings.theme} />
          </SettingsSection>
        ) : null}
        {shows("settings-notifications") || shows("settings-calendar") ? (
          <SettingsSection
            title="Notifications"
            description="When and where Orbit gets your attention."
          >
            {shows("settings-notifications") ? (
              <>
                <NotificationSettings
                  initialAccountEnabled={initialSettings.desktopNotificationsEnabled}
                  morningPush={
                    mayUseMorningMessage(userId) && vapidPublicKey()
                      ? { messageEnabled: initialSettings.morningMessageEnabled }
                      : undefined
                  }
                />
                {radarLive ? (
                  <RadarDigestSetting initialEnabled={initialSettings.radarDigestEnabled} />
                ) : null}
                <MeetingNudgeSetting />
              </>
            ) : null}
            {shows("settings-calendar") ? <CalendarFeedSettings /> : null}
          </SettingsSection>
        ) : null}
        <Section id="settings-email" hidden={hidden}>
          <EmailSettings initial={emailSettings} />
        </Section>
      </Group>

      <Group group="integrations" visible={groupVisible("integrations")}>
        <IntegrationsSettings
          tabs={integrationTabs}
          initialSettings={initialSettings}
          canUseRecruiters={initialSettings.plan.canUseRecruiters}
          inboxVisible={!hidden.has("page.recruiters")}
          emailInsightsVisible={radarLive}
        />
      </Group>

      <Group group="data" visible={groupVisible("data")}>
        <Section id="settings-data" hidden={hidden}>
          <DataSettings />
        </Section>
        {/* Rendered whenever the group is: Credits is a licence requirement, and hiding Help
            must not take it off the page. */}
        <SettingsSection
          title="Help"
          description={
            shows("settings-help")
              ? "Walk through setup again, take the page-by-page tour, or tell us what isn’t working."
              : undefined
          }
        >
          {shows("settings-help") ? (
            <HelpSettings
              feedbackEnabled={!hidden.has(FEEDBACK_SURFACE_KEY)}
              tourResumable={tourResumable(settingsRow)}
            />
          ) : null}
          {shows("settings-help") && !hidden.has(FEEDBACK_SURFACE_KEY) ? (
            <YourFeedback userId={userId} />
          ) : null}
          <CreditsSettings />
        </SettingsSection>
      </Group>

      <SettingsSectionNav sections={railSections} />
    </div>
  );
}
