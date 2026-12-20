import { SETTINGS_SECTIONS } from "@/components/settings/sections";
import {
  PLANS,
  PLAN_CONFIG,
  PLAN_RANK,
  PLAN_SHORT_LABELS,
  PURCHASABLE_PLANS,
  type FeatureKey,
  type Plan,
  type PlanConfig,
  type PurchasablePlan,
} from "@/lib/plans/plan-config";

/**
 * The catalogue of things an operator can hide from every user at once.
 *
 * PURE ON PURPOSE — no database import, directly or transitively. The sidebar and the
 * mobile nav are client components and read this list to decide what to render; a client
 * component that imports anything reaching `@/db` fails the build with a `node:fs`
 * chunking error that names neither file. `src/lib/surface-visibility.ts` is the server
 * half that reads which of these are actually hidden, exactly as `plan-limits.ts` (pure)
 * and `entitlements.ts` (server) already split the paywall.
 *
 * Hiding is presentation plus enforcement, never deletion: no row is touched when a
 * surface goes dark, and unhiding restores it as it was.
 */

export type SurfaceKind = "page" | "dashboard" | "settings" | "widget" | "feature";

export type Surface = {
  /** Stable storage key. Never rename one — the flag rows are keyed on it. */
  key: string;
  kind: SurfaceKind;
  label: string;
  /** One line, shown under the toggle in the admin console. */
  description: string;
  /** Pages only: the route this surface owns. */
  href?: string;
  /** Settings sections only: the anchor id in `SETTINGS_SECTIONS`. */
  settingsId?: string;
  /**
   * Cannot be hidden, and the toggle renders disabled with `reason` beside it.
   *
   * Two kinds of surface earn this: redirect targets (hiding them strands users
   * mid-navigation with nowhere to land) and the account escape hatches — nobody may be
   * locked out of their own billing or their own data export.
   */
  alwaysVisible?: true;
  reason?: string;
  /**
   * Pages and features: not released yet. On a page, ordinary users get the coming-soon screen
   * in place of the route (and every route under it) and the nav item carries a "Soon" tag. A
   * feature has no screen of its own, so it is simply hidden: every entry point disappears and
   * its server actions refuse.
   *
   * This is the DEFAULT. An operator can mark any releasable page coming soon, or release one
   * of these, from /admin/product; that override is stored as a flag row and wins over this
   * line in both directions (see `effectiveComingSoonKeys`).
   */
  comingSoon?: true;
};

const PAGES: Surface[] = [
  {
    key: "page.dashboard",
    kind: "page",
    label: "Dashboard",
    description: "The home screen after sign-in.",
    href: "/dashboard",
    alwaysVisible: true,
    reason: "Onboarding and the app shell both redirect here.",
  },
  {
    // Released for Google's verification review: Email insights (a gmail.readonly feature) only
    // shows in Settings → Google once Radar is live, so reviewers could not reach it. Radar is
    // still off for each account until its owner presses "Turn on", and the nightly pass's
    // spend, the Monday email and the dashboard briefing all follow that per-account switch
    // and the effective coming-soon set. An admin can put it back from /admin/product with a
    // `soon:page.radar` override, or by restoring `comingSoon: true` below.
    key: "page.radar",
    kind: "page",
    label: "Radar",
    description: "Who to reach out to this week, and why, rebuilt every night.",
    href: "/radar",
  },
  {
    key: "page.events",
    kind: "page",
    label: "Events",
    description: "Events you went to, the people you met there, and who to follow up with.",
    href: "/events",
  },
  {
    key: "page.contacts",
    kind: "page",
    label: "Contacts",
    description: "The contact list and every contact detail page.",
    href: "/contacts",
  },
  {
    key: "page.capture",
    kind: "page",
    label: "Capture",
    description: "Log an interaction. Also hides the sidebar's Log interaction button.",
    href: "/capture",
  },
  {
    key: "page.meetings",
    kind: "page",
    label: "Meetings",
    description: "Record a meeting, review its people, and browse past meetings (recorded and Granola).",
    href: "/meetings",
  },
  {
    // Ships dark. Brief someone who is not in the network yet, from a web search on the
    // account's own AI key (`src/lib/web-research.ts`); briefs are kept 14 days, and only
    // the people a user saves become contacts.
    key: "page.find",
    kind: "page",
    label: "Find people",
    description: "Research anyone outside your network before you reach out or meet.",
    href: "/find",
    comingSoon: true,
  },
  {
    key: "page.imports",
    kind: "page",
    label: "Imports",
    description: "LinkedIn, Google, and Outlook import hub.",
    href: "/imports",
  },
  {
    key: "page.reminders",
    kind: "page",
    label: "Reminders",
    description: "Reminder lists and due follow-ups.",
    href: "/reminders",
  },
  {
    key: "page.chat",
    kind: "page",
    label: "Chat",
    description: "Ask about your network. Also hides the floating ask bar.",
    href: "/chat",
  },
  {
    key: "page.graph",
    kind: "page",
    label: "Constellation",
    description: "The network graph.",
    href: "/graph",
  },
  {
    key: "page.outreach",
    kind: "page",
    label: "Outreach",
    description: "Campaigns, prospects, and sent messages.",
    href: "/outreach",
    comingSoon: true,
  },
  {
    key: "page.knowledge",
    kind: "page",
    label: "Knowledge",
    description: "Everyone in your orbit and what Orbit knows about them.",
    href: "/knowledge",
  },
  {
    // No nav entry of its own — reached from Contacts, which is why `isNavActive` treats
    // the two as one tab. Hideable independently of Contacts all the same.
    key: "page.recruiters",
    kind: "page",
    label: "Recruiters",
    description: "Recruiter tracking, reached from Contacts.",
    href: "/recruiters",
  },
  {
    key: "page.settings",
    kind: "page",
    label: "Settings",
    description: "The settings page itself. Hide individual sections below instead.",
    href: "/settings",
    alwaysVisible: true,
    reason: "Holds the plan, account, and data-export controls.",
  },
];

const DASHBOARD_CARDS: Surface[] = [
  {
    key: "dashboard.stats",
    kind: "dashboard",
    label: "Stats row",
    description: "Contact and interaction counters across the top.",
  },
  {
    key: "dashboard.charts",
    kind: "dashboard",
    label: "Charts",
    description: "Network depth chart and the constellation preview.",
  },
  {
    key: "dashboard.suggested-outreach",
    kind: "dashboard",
    label: "Suggested outreach",
    description: "AI-suggested people to reach out to.",
  },
  {
    key: "dashboard.outreach-performance",
    kind: "dashboard",
    label: "Outreach performance",
    description: "Reply rates and top campaigns.",
  },
  {
    key: "dashboard.reminders",
    kind: "dashboard",
    label: "Reminders and follow-ups",
    description: "What is due, and drafted follow-ups.",
  },
  {
    key: "dashboard.recently-updated",
    kind: "dashboard",
    label: "Recently updated",
    description: "Contacts touched most recently.",
  },
  {
    key: "dashboard.tail",
    kind: "dashboard",
    label: "Goals, network stats, and plan",
    description: "The block at the foot of the dashboard.",
  },
];

/**
 * Built from `SETTINGS_SECTIONS` rather than retyped, so a section added to the settings
 * page cannot silently become unhideable — it appears in the admin console the same day.
 */
const SETTINGS_LOCKED: Record<string, string> = {
  "settings-profile": "Nobody may be locked out of their own account details.",
  "settings-plan": "Nobody may be locked out of their own billing.",
  "settings-data": "Nobody may be locked out of exporting or deleting their data.",
};

/**
 * Ambient controls that belong to no single page.
 *
 * `widget.feedback` is the only member so far. Deliberately NOT `alwaysVisible`, unlike the
 * billing and export escape hatches: those exist so nobody can be locked out of their own
 * account, whereas feedback is a channel Orbit offers and may reasonably want to close —
 * during a migration, or while nobody is reading the console.
 */
const WIDGETS: Surface[] = [
  {
    key: "widget.feedback",
    kind: "widget",
    label: "Feedback",
    description:
      "The \u201cSend feedback\u201d button, its form, and the entries it writes to /admin/feedback.",
  },
];

/**
 * Capabilities that live inside other pages rather than being pages themselves. Hiding one
 * removes every entry point to it and makes its server actions refuse (`requireUserForSurface`).
 */
export const COMPOSE_SURFACE_KEY = "feature.compose";
export const OUTLOOK_SEND_SURFACE_KEY = "feature.outlook-send";
export const REPLY_INBOX_SURFACE_KEY = "feature.reply-inbox";
/** The key the chat-imports feature (WhatsApp / iMessage exports) gates on. */
export const CHAT_IMPORTS_SURFACE_KEY = "feature.chat-imports";
/** Cloud notes: watch Drive/OneDrive for meeting notes, and the /capture Drive & OneDrive tab. */
export const CLOUD_NOTES_SURFACE_KEY = "feature.cloud-notes";
/**
 * Kill switches for scheduled work. Hiding one in /admin/product stands its cron route down
 * within ~15 s, with no deploy (the cloud-notes pattern): the route records a `standDown` run
 * and does nothing. They exist so an incident (a provider outage, a runaway cost, a bad
 * release) has a lever smaller than disabling the whole scheduler, which would also stop the
 * alerting sweep.
 */
export const BACKGROUND_SYNC_SURFACE_KEY = "feature.background-sync";
export const EMAIL_DRAIN_SURFACE_KEY = "feature.email-drain";
export const WEBHOOK_DRAIN_SURFACE_KEY = "feature.webhook-drain";
export const WORK_HISTORY_SWEEP_SURFACE_KEY = "feature.work-history-sweep";
/** Notion: the settings page, the Capture picker and the people-database sync. */
export const NOTION_SURFACE_KEY = "feature.notion";
/** Cosmo: the voice assistant orb on every page (docs/superpowers/specs/2026-11-12-cosmo-design.md). */
export const COSMO_SURFACE_KEY = "feature.cosmo";
/** Reading more of a LinkedIn export (docs/superpowers/specs/2026-11-15-linkedin-deep-read-design.md). */
export const LINKEDIN_DEEP_READ_SURFACE_KEY = "feature.linkedin-deep-read";
const FEATURES: Surface[] = [
  {
    key: COMPOSE_SURFACE_KEY,
    kind: "feature",
    label: "Compose email",
    description: "Write and send email to anyone from a contact's page or ⌘K, from your own mailbox.",
  },
  {
    key: OUTLOOK_SEND_SURFACE_KEY,
    kind: "feature",
    label: "Send from Outlook",
    description: "Send Orbit email from a connected Outlook or Microsoft 365 mailbox (Mail.Send).",
    // Released: /privacy discloses Mail.Send ("Connected accounts": "permission to send mail
    // (Mail.Send), only for email you write and press Send on"), which is what held it back
    // (direct-email P3, Task 8). Operators can still put it back from /admin/product.
  },
  {
    key: REPLY_INBOX_SURFACE_KEY,
    kind: "feature",
    label: "Reply to inbox threads",
    description: "Compose can reply to the latest email with a contact found in your mailbox (Gmail read / Mail.Read).",
    // Released: /privacy now discloses it (the gmail.readonly row, "Replying in a thread"), and
    // Google's verification review has to be able to test it. It reads only Message-ID, subject,
    // date and thread, with read scopes the user already granted. Operators can still hide it.
  },
  {
    key: CHAT_IMPORTS_SURFACE_KEY,
    kind: "feature",
    label: "Chat imports (WhatsApp, iMessage)",
    description:
      "Upload WhatsApp and iMessage exports for relationship analysis. Hidden until the privacy policy discloses chat content.",
    comingSoon: true,
  },
  {
    key: CLOUD_NOTES_SURFACE_KEY,
    kind: "feature",
    label: "Cloud notes (Drive & OneDrive)",
    description:
      "Finds meeting notes in Google Drive or OneDrive, offers to extract them, and adds the Drive & OneDrive tab on Capture.",
    // Released for Google's verification review, which has to be able to test drive.readonly
    // (restricted). Until Google approves it, a Google grant shows the unverified-app screen and
    // counts toward the 100-user cap; a new connection is opt-in from Capture.
  },
  {
    key: BACKGROUND_SYNC_SURFACE_KEY,
    kind: "feature",
    label: "Background sync (switch)",
    description:
      "Kill switch: hide to pause the scheduled Google, Microsoft, Apple and connector sync for everyone. Manual syncs and everything else keep working.",
  },
  {
    key: EMAIL_DRAIN_SURFACE_KEY,
    kind: "feature",
    label: "Email outbox retries (switch)",
    description:
      "Kill switch: hide to stop the scheduled email drain (retries and scheduled sends). Sends still go out when their undo window ends.",
  },
  {
    key: WEBHOOK_DRAIN_SURFACE_KEY,
    kind: "feature",
    label: "Outbound webhook delivery (switch)",
    description: "Kill switch: hide to stop delivering outbound webhooks. Events keep queueing and deliver when it is shown again.",
  },
  {
    key: WORK_HISTORY_SWEEP_SURFACE_KEY,
    kind: "feature",
    label: "Work-history sweep (switch)",
    description: "Kill switch: hide to stop the hourly job-change check, which spends people's own AI keys.",
  },
  {
    key: NOTION_SURFACE_KEY,
    kind: "feature",
    label: "Notion",
    description: "Connect Notion: pick pages to capture on Capture, and sync a people database into contacts.",
    // Until /privacy says what Orbit reads from Notion and the public integration is approved.
    comingSoon: true,
  },
  {
    key: COSMO_SURFACE_KEY,
    kind: "feature",
    label: "Cosmo",
    description: "The voice assistant orb in the corner of every page: talk to Orbit from anywhere.",
    // Hidden = the orb's off switch: no idle orb, and calls lose Cosmo's powers and metering.
  },
  {
    key: LINKEDIN_DEEP_READ_SURFACE_KEY,
    kind: "feature",
    label: "LinkedIn deep read",
    description: "Reads more of a LinkedIn export: your full history, how you met people, and who you are closest to.",
  },
];

const SETTINGS: Surface[] = SETTINGS_SECTIONS.map((section) => {
  const reason = SETTINGS_LOCKED[section.id];
  return {
    key: `settings.${section.id.replace(/^settings-/, "")}`,
    kind: "settings" as const,
    label: section.label,
    description:
      section.group === "integrations"
        ? `The ${section.label} tab in Settings → Integrations.`
        : `The ${section.label} section on the settings page.`,
    settingsId: section.id,
    ...(reason ? { alwaysVisible: true as const, reason } : {}),
  };
});

export const SURFACES: Surface[] = [...PAGES, ...DASHBOARD_CARDS, ...WIDGETS, ...FEATURES, ...SETTINGS];

const BY_KEY = new Map(SURFACES.map((s) => [s.key, s]));

export function getSurface(key: string): Surface | undefined {
  return BY_KEY.get(key);
}

export function surfacesOfKind(kind: SurfaceKind): Surface[] {
  return SURFACES.filter((s) => s.kind === kind);
}

export function isAlwaysVisible(key: string): boolean {
  return BY_KEY.get(key)?.alwaysVisible === true;
}

const BY_HREF = new Map(
  PAGES.filter((s) => s.href).map((s) => [s.href as string, s.key])
);

/**
 * Nav href → surface key, for the client nav components.
 *
 * Exact match only, unlike `surfaceForPathname`: nav items are declared with the exact
 * hrefs in this registry, so a miss means the two lists have drifted and the item should
 * be left visible rather than guessed at.
 */
export function surfaceKeyForHref(href: string): string | null {
  return BY_HREF.get(href) ?? null;
}

/** True when `href` points at a surface hidden from this viewer. */
export function isHrefHidden(href: string, hidden: ReadonlySet<string>): boolean {
  const key = surfaceKeyForHref(href);
  return key !== null && hidden.has(key);
}

/**
 * The plan a coming-soon surface will unlock on, said on its screen and in the nav tooltip.
 * Every one is Pro today (Jason, Oct 2026). Each now has a `FeatureKey` (`SURFACE_FEATURE`)
 * whose code default matches; an operator can move it per plan from /admin/product/plans.
 */
export const COMING_SOON_UNLOCK_PLAN: PurchasablePlan = "orbit";

/**
 * Surfaces that ARE one plan feature. `requireVisibleSurface`, `requireReleasedSurface`,
 * `isSurfaceLive` and the tool release check (`tools/released.ts`) all enforce the feature
 * with the surface, so every guard already on these surfaces is also their paywall.
 */
export const SURFACE_FEATURE: Readonly<Record<string, Exclude<FeatureKey, "hostedAi">>> = {
  "page.radar": "radar",
  "page.events": "events",
  "page.find": "findPeople",
  [COMPOSE_SURFACE_KEY]: "compose",
  [CLOUD_NOTES_SURFACE_KEY]: "cloudNotes",
};

/**
 * Pages with a plan feature behind them, shown beside the page's tier chips so an operator
 * sees both rules. Recruiters, Outreach and Meetings check theirs inside the page and its
 * actions (a downgraded account still reads its past meetings), so only `SURFACE_FEATURE`
 * is enforced by the surface guards.
 */
export const PAGE_FEATURE: Readonly<Record<string, FeatureKey>> = {
  "page.radar": "radar",
  "page.events": "events",
  "page.find": "findPeople",
  "page.recruiters": "recruiters",
  "page.outreach": "outreach",
  "page.meetings": "meetings",
};

/**
 * The plans on sale a coming-soon surface will unlock on, said on its screen and in the nav
 * tooltip: the plans that have its feature (`SURFACE_FEATURE` / `PAGE_FEATURE`) under `config`
 * — pass the effective plan table. A surface with no feature falls back to
 * `COMING_SOON_UNLOCK_PLAN` and up.
 */
export function comingSoonUnlockPlans(
  surfaceKey: string,
  config: Record<Plan, PlanConfig> = PLAN_CONFIG
): PurchasablePlan[] {
  const feature = SURFACE_FEATURE[surfaceKey] ?? PAGE_FEATURE[surfaceKey];
  return feature
    ? PURCHASABLE_PLANS.filter((p) => config[p].features[feature])
    : PURCHASABLE_PLANS.filter((p) => PLAN_RANK[p] >= PLAN_RANK[COMING_SOON_UNLOCK_PLAN]);
}

/** Page and feature surfaces that ship as announced-but-not-released, before any operator override. */
export const DEFAULT_COMING_SOON_KEYS: ReadonlySet<string> = new Set(
  SURFACES.filter((s) => s.comingSoon).map((s) => s.key)
);

/**
 * Operator overrides of the default, stored as extra rows in `app_surface_flags` so no
 * schema change is needed: `soon:<key>` marks a page coming soon, `live:<key>` releases one
 * the code ships as coming soon. Absent both, the code default stands.
 */
export const SOON_FLAG_PREFIX = "soon:";
export const LIVE_FLAG_PREFIX = "live:";

/** Whether a page can be marked coming soon at all — never the escape-hatch pages. */
export function canMarkComingSoon(key: string): boolean {
  const surface = BY_KEY.get(key);
  return surface?.kind === "page" && surface.alwaysVisible !== true;
}

/** The default set with the operator's override rows applied. Pure; the server reads the rows. */
export function effectiveComingSoonKeys(flagRows: Iterable<string>): Set<string> {
  const keys = new Set(DEFAULT_COMING_SOON_KEYS);
  const rows = [...flagRows];
  for (const row of rows) {
    if (row.startsWith(SOON_FLAG_PREFIX)) {
      const key = row.slice(SOON_FLAG_PREFIX.length);
      if (canMarkComingSoon(key)) keys.add(key);
    }
  }
  for (const row of rows) {
    if (row.startsWith(LIVE_FLAG_PREFIX)) keys.delete(row.slice(LIVE_FLAG_PREFIX.length));
  }
  return keys;
}

/**
 * The operator's sidebar order, stored as ONE more row in `app_surface_flags`:
 * `order:page.a,page.b,...`. Like the coming-soon overrides, this avoids a schema change.
 */
export const ORDER_FLAG_PREFIX = "order:";

/**
 * Tier rules: `tiers:<pageKey>:<plan,plan>` — the plans allowed to open that page. No row
 * means every plan may. One more row shape in `app_surface_flags`, like the overrides above,
 * so limiting a page to some tiers needs no schema change.
 */
export const TIERS_FLAG_PREFIX = "tiers:";

/** Pages an operator may limit to some tiers: the same set that can be marked coming soon. */
export const canTierLock = canMarkComingSoon;

/** `tiers:` rows → page key → allowed plans. Pure; ignores malformed or unknown rows. */
export function parseTierRules(flagRows: Iterable<string>): Map<string, Plan[]> {
  const rules = new Map<string, Plan[]>();
  for (const row of flagRows) {
    if (!row.startsWith(TIERS_FLAG_PREFIX)) continue;
    const rest = row.slice(TIERS_FLAG_PREFIX.length);
    const split = rest.lastIndexOf(":");
    if (split === -1) continue;
    const key = rest.slice(0, split);
    const listed = rest.slice(split + 1).split(",");
    const plans = PLANS.filter((p) => listed.includes(p));
    if (canTierLock(key) && plans.length > 0) rules.set(key, plans);
  }
  return rules;
}

/**
 * The pages `plan` may not open under `rules`, each with the plans that may. What the nav
 * locks and the gates refuse for one viewer.
 */
export function tierLockedFor(
  rules: ReadonlyMap<string, readonly Plan[]>,
  plan: Plan
): Map<string, Plan[]> {
  const locked = new Map<string, Plan[]>();
  for (const [key, plans] of rules) if (!plans.includes(plan)) locked.set(key, [...plans]);
  return locked;
}

/** The plan a tier-limited page's nav tag names: the cheapest paid plan that opens it. */
export function tierTagPlan(plans: readonly Plan[]): Plan {
  return plans.find((p) => p !== "free") ?? plans[0];
}

/** "Radar — Max and Lifetime only", the tag's tooltip. */
export function tierTagTitle(label: string, plans: readonly Plan[]): string {
  return `${label} — ${plans.map((p) => PLAN_SHORT_LABELS[p]).join(" and ")} only`;
}

/**
 * `items` sorted by the operator's order (surface keys). Items the order does not mention —
 * a nav entry added after the operator last saved — keep their default relative order after
 * the listed ones. Stable, so an empty order returns the code's own order.
 */
export function orderNavItems<T extends { href: string }>(
  items: readonly T[],
  order: readonly string[]
): T[] {
  const rank = (item: T) => {
    const key = surfaceKeyForHref(item.href);
    const i = key === null ? -1 : order.indexOf(key);
    return i === -1 ? order.length : i;
  };
  return items
    .map((item, index) => ({ item, index, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((x) => x.item);
}

/**
 * Surfaces elsewhere in the app that only make sense once a coming-soon page is released.
 * They are hidden from exactly the viewers who get the coming-soon screen, so nothing
 * points at a page that is closed.
 */
export const COMING_SOON_COMPANIONS: Readonly<Record<string, readonly string[]>> = {
  "page.outreach": ["dashboard.outreach-performance", "settings.outreach"],
};

/** True when `href` is a page in `soon` (the effective set; defaults to the code defaults). */
export function isHrefComingSoon(
  href: string,
  soon: ReadonlySet<string> = DEFAULT_COMING_SOON_KEYS
): boolean {
  const key = surfaceKeyForHref(href);
  return key !== null && soon.has(key);
}

export function surfaceKeyForSettingsId(settingsId: string): string {
  return `settings.${settingsId.replace(/^settings-/, "")}`;
}

/**
 * Which page surface owns a request path, or null for a path no surface claims
 * (`/onboarding`, `/suspended`).
 *
 * Deliberately NOT `isNavActive` in `app-nav.ts`, despite the resemblance. That function
 * answers "which tab looks selected", which is why it folds `/recruiters` into Contacts —
 * one highlighted tab, not two. This one answers "which flag governs this request", and
 * folding the two together here would make Recruiters unhideable while Contacts is
 * visible. The longest matching prefix wins so `/contacts/new` resolves to Contacts.
 */
export function surfaceForPathname(pathname: string): Surface | null {
  let best: Surface | null = null;
  for (const surface of PAGES) {
    const href = surface.href;
    if (!href) continue;
    if (pathname !== href && !pathname.startsWith(`${href}/`)) continue;
    if (!best || href.length > (best.href?.length ?? 0)) best = surface;
  }
  return best;
}

/** The key the feedback widget and its three entry points all gate on. */
export const FEEDBACK_SURFACE_KEY = "widget.feedback";
