/**
 * Exercises global surface visibility: the registry's internal consistency, the write path,
 * the admin exemption, and the guard that pages and actions call.
 *
 * SAFETY. `.env.local` sets DATABASE_URL, so despite the "local" feel of a tsx script this
 * writes to the SHARED Neon database — the same one production reads. `app_surface_flags`
 * is global by design, so a leaked row here would hide a real surface from every real user.
 * Everything below therefore snapshots the table first, only ever touches a key that was
 * not already hidden, restores in a `finally`, and asserts the restore actually happened.
 *
 * Run: npx tsx scripts/smoke-surface-visibility.ts
 */
import "./smoke/_env";

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { eq, inArray, like } from "drizzle-orm";
import { callsIn } from "./smoke-connect-gates";
import { getDb } from "../src/db";
import { adminAuditLog, appSurfaceFlags, userSettings } from "../src/db/schema";
import { DEMO_WORKSPACE_EMAILS } from "../src/lib/demo-workspace";
import { isPaywallError } from "../src/lib/entitlements";
import {
  isSurfaceHiddenError,
  requireReleasedSurface,
  requireVisibleSurface,
  isSurfaceLive,
  isSurfaceReleased,
  resolveSurfaceVisibility,
  getNavOrder,
  navSurfaceKeys,
  setNavOrder,
  setSurfaceComingSoon,
  setSurfaceHidden,
  setSurfaceTiers,
  invalidateHiddenSurfaceKeys,
} from "../src/lib/surface-visibility";
import {
  COMING_SOON_COMPANIONS,
  CHAT_IMPORTS_SURFACE_KEY,
  LINKEDIN_DEEP_READ_SURFACE_KEY,
  COMPOSE_SURFACE_KEY,
  NOTION_SURFACE_KEY,
  OUTLOOK_SEND_SURFACE_KEY,
  REPLY_INBOX_SURFACE_KEY,
  DEFAULT_COMING_SOON_KEYS,
  FEEDBACK_SURFACE_KEY,
  SURFACES,
  effectiveComingSoonKeys,
  canTierLock,
  orderNavItems,
  parseTierRules,
  tierLockedFor,
  getSurface,
  surfaceForPathname,
  surfaceKeyForHref,
  surfaceKeyForSettingsId,
  surfacesOfKind,
  SURFACE_FEATURE,
  VOICE_EXAMPLES_SURFACE_KEY,
} from "../src/lib/surfaces";
import { SETTINGS_SECTIONS } from "../src/components/settings/sections";
import { deepReadOn } from "../src/lib/deep-read";

const ADMIN = "smoke-surface-admin";
const USER = "smoke-surface-user";
const DEMO_USER = "smoke-surface-demo";
const FREE_USER = "smoke-surface-free";
const MAX_USER = "smoke-surface-max";
const MAIN_ROUTES = "src/app/(clerk)/(app)/(main)";

/** Every page.tsx under `dir`, recursively. */
function pageFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? pageFiles(path.join(dir, e.name)) : e.name === "page.tsx" ? [path.join(dir, e.name)] : []
  );
}

/**
 * A layout cannot gate a page here — Next renders the two in parallel, so the page's queries
 * run behind it — and the shared `(main)` layout does not even re-run on a sidebar click.
 * So every page under a surface that can be marked coming soon or limited to some tiers must
 * call `pageVisibilityGate` with its OWN surface key. Fails for a page added without it.
 */
function pageGateChecks() {
  console.log("\nevery lockable page gates itself");
  for (const file of pageFiles(MAIN_ROUTES)) {
    const route = "/" + path.relative(MAIN_ROUTES, path.dirname(file)).split(path.sep).join("/");
    const surface = surfaceForPathname(route);
    if (!surface || !canTierLock(surface.key)) continue;
    check(
      `${route} calls pageVisibilityGate("${surface.key}")`,
      readFileSync(file, "utf8").includes(`pageVisibilityGate("${surface.key}")`)
    );
  }
}

/**
 * The composer renders nothing while Compose is hidden or unreleased, so a button that opens it
 * must be hidden too: every file that calls `openCompose`, or a wrapper of Radar's or the reminders' around it, has to ask.
 */
function composeGateChecks() {
  console.log("\nevery way into the composer asks if Compose is on");
  const callers = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((f) => /\.tsx?$/.test(f) && f !== "lib/compose-events.ts")
    .map((f) => ({ file: f, source: readFileSync(path.join("src", f), "utf8") }))
    .filter((f) => f.source.includes("openCompose(") || f.source.includes("openRecommendationDraft(") || f.source.includes("openReminderDraft("));
  check("the callers are found at all", callers.length >= 5, String(callers.length));
  for (const { file, source } of callers) {
    // Cosmo asks for the window and tells the caller when it didn't open.
    if (file === "components/chat/voice/voice-engine.tsx") continue;
    check(`${file} hides with Compose`, /useComposeLive|COMPOSE_SURFACE_KEY|composeLive/.test(source));
  }
}

async function tierChecks(db: Awaited<ReturnType<typeof getDb>>) {
  console.log("\ntier rules");
  const rules = parseTierRules([
    "tiers:page.radar:max,lifetime",
    "tiers:page.settings:free", // an escape hatch: never lockable
    "tiers:page.chat:bogus", // no real plan: no rule
    "order:page.chat",
    "page.radar",
  ]);
  check(
    "tier rows parse to page → plans, ignoring escape hatches and junk",
    rules.size === 1 && rules.get("page.radar")?.join() === "max,lifetime",
    JSON.stringify([...rules])
  );
  check(
    "a plan outside a rule is locked out of that page, a plan inside is not",
    tierLockedFor(rules, "free").get("page.radar")?.join() === "max,lifetime" &&
      tierLockedFor(rules, "orbit").has("page.radar") &&
      !tierLockedFor(rules, "max").has("page.radar") &&
      !tierLockedFor(rules, "lifetime").has("page.radar")
  );

  const TARGET = "page.knowledge";
  const users = [FREE_USER, MAX_USER, DEMO_USER];
  await db.delete(userSettings).where(inArray(userSettings.userId, users));
  await db.insert(userSettings).values([
    { userId: FREE_USER },
    { userId: MAX_USER, compedPlan: "max" },
    { userId: DEMO_USER, email: DEMO_WORKSPACE_EMAILS[0] },
  ]);
  const priorAdmins = process.env.ADMIN_USER_IDS;
  const priorClerk = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  process.env.ADMIN_USER_IDS = ADMIN;
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke";
  try {
    await setSurfaceTiers(ADMIN, TARGET, ["max", "lifetime"]);
    check("the tier row is written", (await hiddenKeysFresh()).has(`tiers:${TARGET}:max,lifetime`));
    const free = await resolveSurfaceVisibility(FREE_USER);
    check("a Free account is locked out, told which plans open it", free.tierLocked.get(TARGET)?.join() === "max,lifetime");
    check("a tier rule never counts as a hidden surface", [...free.hiddenForUsers].every((k) => !k.startsWith("tiers:")));
    check("a Max account is not", !(await resolveSurfaceVisibility(MAX_USER)).tierLocked.has(TARGET));
    const admin = await resolveSurfaceVisibility(ADMIN);
    check("an exempt operator is not, but still sees the rule", !admin.tierLocked.has(TARGET) && admin.tierRules.has(TARGET));
    check("the demo workspace is not", !(await resolveSurfaceVisibility(DEMO_USER)).tierLocked.has(TARGET));
    for (const [guard, label] of [[requireVisibleSurface, "requireVisibleSurface"], [requireReleasedSurface, "requireReleasedSurface"]] as const) {
      let thrown: unknown = null;
      try { await guard(FREE_USER, TARGET); } catch (err) { thrown = err; }
      check(`${label} refuses a locked plan with an upgrade message`, isPaywallError(thrown) && /Max and Lifetime/.test((thrown as Error).message), String(thrown));
      let ok: unknown = null;
      try { await guard(MAX_USER, TARGET); } catch (err) { ok = err; }
      check(`${label} lets an allowed plan through`, ok === null, String(ok));
    }
    check("a locked page is not live for that plan", !(await isSurfaceLive(FREE_USER, TARGET)));

    // Precedence: a page switched off is off, whatever the plan — "unavailable", not "upgrade".
    await setSurfaceHidden(ADMIN, TARGET, true);
    try {
      let thrown: unknown = null;
      try { await requireVisibleSurface(FREE_USER, TARGET); } catch (err) { thrown = err; }
      check("hidden outranks a tier rule", isSurfaceHiddenError(thrown));
    } finally {
      await setSurfaceHidden(ADMIN, TARGET, false);
    }

    await setSurfaceTiers(ADMIN, TARGET, ["free", "orbit", "max", "lifetime"]);
    check(
      "allowing every plan deletes the rule",
      ![...(await hiddenKeysFresh())].some((k) => k.startsWith(`tiers:${TARGET}:`)) &&
        !(await resolveSurfaceVisibility(FREE_USER)).tierLocked.has(TARGET)
    );
    for (const [label, key, plans] of [
      ["an empty plan list", TARGET, []],
      ["an unknown plan", TARGET, ["platinum"]],
      ["an escape-hatch page", "page.settings", ["max"]],
      ["a non-page surface", COMPOSE_SURFACE_KEY, ["max"]],
    ] as const) {
      let rejected = false;
      try { await setSurfaceTiers(ADMIN, key, [...plans]); } catch { rejected = true; }
      check(`${label} is refused`, rejected);
    }
  } finally {
    await db.delete(appSurfaceFlags).where(like(appSurfaceFlags.surfaceKey, "tiers:%"));
    await db.delete(userSettings).where(inArray(userSettings.userId, users));
    if (priorAdmins === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = priorAdmins;
    if (priorClerk === undefined) delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = priorClerk;
  }
}

/** Deep read must answer with no request or cookie: the engine runs in background jobs. */
async function deepReadChecks() {
  const priorAdmins = process.env.ADMIN_USER_IDS;
  const priorClerk = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  process.env.ADMIN_USER_IDS = ADMIN;
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke";
  try {
    check("deep read is on for an ordinary user now the surface is released", (await deepReadOn(USER)) === true);
    check("deep read is on for an admin with no request or cookie", (await deepReadOn(ADMIN)) === true);
  } finally {
    const db = await getDb();
    await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, `live:${LINKEDIN_DEEP_READ_SURFACE_KEY}`));
    invalidateHiddenSurfaceKeys();
    if (priorAdmins === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = priorAdmins;
    if (priorClerk === undefined) delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = priorClerk;
  }
}

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

/** Reads the table directly, bypassing the request-scoped `cache()` on the real reader. */
async function hiddenKeysFresh(): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db
    .select({ surfaceKey: appSurfaceFlags.surfaceKey })
    .from(appSurfaceFlags);
  return new Set(rows.map((r) => r.surfaceKey));
}

function registryChecks() {
  console.log("\nregistry");

  const keys = SURFACES.map((s) => s.key);
  check("surface keys are unique", new Set(keys).size === keys.length);

  // The feedback widget belongs to no page, so it is the first `widget`-kind surface. The
  // key is exported as a constant because three separate entry points gate on it, and a
  // typo in any of them would silently leave a door open after the widget was hidden.
  const features = surfacesOfKind("feature");
  check("compose is registered as a feature surface", features.some((s) => s.key === COMPOSE_SURFACE_KEY));
  check("a feature surface declares no href", features.every((s) => s.href === undefined));
  check("compose is released (not coming-soon by default)", !DEFAULT_COMING_SOON_KEYS.has(COMPOSE_SURFACE_KEY));
  // Released once /privacy disclosed Mail.Send (direct-email P3, Task 8).
  check(
    "outlook send is released (not coming-soon by default)",
    !DEFAULT_COMING_SOON_KEYS.has(OUTLOOK_SEND_SURFACE_KEY) && getSurface(OUTLOOK_SEND_SURFACE_KEY)?.kind === "feature"
  );
  // Reply-to-inbox is released: /privacy discloses it and Google's reviewers have to be able to test it.
  check(
    "reply-to-inbox is released (not coming-soon by default)",
    !DEFAULT_COMING_SOON_KEYS.has(REPLY_INBOX_SURFACE_KEY) && getSurface(REPLY_INBOX_SURFACE_KEY)?.kind === "feature"
  );

  const widgets = surfacesOfKind("widget");
  check("the feedback widget is registered as a hideable surface", widgets.length === 1);
  check(
    "...under the key its entry points gate on",
    widgets[0]?.key === FEEDBACK_SURFACE_KEY,
    widgets[0]?.key
  );
  check(
    "...and is genuinely hideable",
    widgets[0]?.alwaysVisible !== true
  );
  check(
    "a widget surface declares no href",
    widgets.every((s) => s.href === undefined)
  );

  const pages = surfacesOfKind("page");
  check(
    "every page surface declares an href",
    pages.every((s) => Boolean(s.href))
  );
  check(
    "every page href resolves back to its own surface",
    pages.every((s) => surfaceForPathname(s.href as string)?.key === s.key),
    pages
      .filter((s) => surfaceForPathname(s.href as string)?.key !== s.key)
      .map((s) => s.href)
      .join(", ")
  );
  check(
    "every page href maps to its own key for the nav",
    pages.every((s) => surfaceKeyForHref(s.href as string) === s.key)
  );

  // Sub-routes must resolve to their parent page, or hiding Contacts would leave
  // /contacts/<id> wide open.
  check(
    "sub-routes resolve to their parent page",
    surfaceForPathname("/contacts/abc-123")?.key === "page.contacts" &&
      surfaceForPathname("/contacts/new")?.key === "page.contacts" &&
      surfaceForPathname("/outreach/xyz")?.key === "page.outreach"
  );
  check(
    "unclaimed paths resolve to nothing",
    surfaceForPathname("/onboarding") === null &&
      surfaceForPathname("/suspended") === null &&
      surfaceForPathname("") === null
  );
  // /recruiters is folded into the Contacts *tab* by `isNavActive`, but must stay its own
  // flag — otherwise it could never be hidden while Contacts stayed up.
  check(
    "recruiters is governed separately from contacts",
    surfaceForPathname("/recruiters")?.key === "page.recruiters"
  );

  // The settings registry is derived from SETTINGS_SECTIONS; drift in either direction
  // means the admin console and the settings page disagree about what exists.
  const settingsKeys = new Set(surfacesOfKind("settings").map((s) => s.key));
  check(
    "every settings section has a surface",
    SETTINGS_SECTIONS.every((s) => settingsKeys.has(surfaceKeyForSettingsId(s.id))),
    SETTINGS_SECTIONS.filter(
      (s) => !settingsKeys.has(surfaceKeyForSettingsId(s.id))
    )
      .map((s) => s.id)
      .join(", ")
  );
  check(
    "every settings surface has a section",
    surfacesOfKind("settings").every((s) =>
      SETTINGS_SECTIONS.some((sec) => sec.id === s.settingsId)
    )
  );

  // The escape hatches. If any of these ever loses `alwaysVisible`, a single click could
  // lock every user out of their own billing or data export.
  for (const key of [
    "page.dashboard",
    "page.settings",
    "settings.profile",
    "settings.plan",
    "settings.data",
  ]) {
    const surface = getSurface(key);
    check(
      `${key} is always visible`,
      surface?.alwaysVisible === true && Boolean(surface.reason)
    );
  }
}

async function main() {
  registryChecks();
  pageGateChecks();
  composeGateChecks();

  console.log("\nwrite path");
  const db = await getDb();
  const before = await hiddenKeysFresh();

  // Only ever touch something that is not already hidden, so a real toggle set by hand
  // cannot be clobbered by a test run.
  const target = surfacesOfKind("page").find(
    (s) => !s.alwaysVisible && !before.has(s.key)
  );
  if (!target) {
    throw new Error("No unhidden page surface available to test with.");
  }
  console.log(`  ..  using ${target.key} (was visible before this run)`);

  let wrote = false;
  try {
    await setSurfaceHidden(ADMIN, target.key, true);
    wrote = true;

    check("the flag row is written", (await hiddenKeysFresh()).has(target.key));

    // The guard a page or action calls. A plain user must be refused...
    let refused = false;
    try {
      await requireVisibleSurface(USER, target.key);
    } catch (err) {
      refused = isSurfaceHiddenError(err);
    }
    check("a hidden surface refuses an ordinary user", refused);

    // ...while an always-visible surface is never refused, even in the same breath.
    let dashboardOk = true;
    try {
      await requireVisibleSurface(USER, "page.dashboard");
    } catch {
      dashboardOk = false;
    }
    check("an always-visible surface is never refused", dashboardOk);

    console.log("\ncoming-soon closes actions, not just pages");
    {
      const SOON = [...DEFAULT_COMING_SOON_KEYS].find(
        // No plan feature of its own (`SURFACE_FEATURE`): this checks the coming-soon rule alone.
        (k) => getSurface(k)?.kind === "page" && k !== target.key && !SURFACE_FEATURE[k]
      )!;
      let thrown: unknown = null;
      try { await requireReleasedSurface(USER, SOON); } catch (err) { thrown = err; }
      check("a coming-soon surface refuses its actions", isSurfaceHiddenError(thrown), SOON);
      let older: unknown = null;
      try { await requireVisibleSurface(USER, SOON); } catch (err) { older = err; }
      check("while requireVisibleSurface still lets them through", older === null);
      let always: unknown = null;
      try { await requireReleasedSurface(USER, "page.dashboard"); } catch (err) { always = err; }
      check("an always-visible surface is never refused", always === null);
      let released: unknown = null;
      try {
        await setSurfaceComingSoon(ADMIN, SOON, false); // writes live:<SOON>, as /admin/product does
        try { await requireReleasedSurface(USER, SOON); } catch (err) { released = err; }
      } finally {
        await setSurfaceComingSoon(ADMIN, SOON, true); // back to the code default
      }
      check("a live: override releases its actions too", released === null);

      for (const file of ["src/actions/radar.ts", "src/actions/events.ts"]) {
        check(`${file} never uses the visibility-only guard`, !/requireUserForSurface\(/.test(readFileSync(file, "utf8")));
      }
      check("requireOutreachUser requires a released surface",
        callsIn("src/lib/plan-guards.ts", "requireOutreachUser").has("requireReleasedSurface"));
      // A coming-soon FEATURE goes in `hidden`, so even the visibility-only guard refuses it; the
      // AI-spending draft action states the intent with the released-surface guard. Compose and
      // Outlook send are released, so Notion (dark until Notion approves the integration) is the
      // exemplar here.
      check("feature.notion is coming soon by default", DEFAULT_COMING_SOON_KEYS.has(NOTION_SURFACE_KEY));
      for (const [guard, label] of [[requireVisibleSurface, "requireVisibleSurface"], [requireReleasedSurface, "requireReleasedSurface"]] as const) {
        let refusedFeature: unknown = null;
        try { await guard(USER, NOTION_SURFACE_KEY); } catch (err) { refusedFeature = err; }
        check(`${label} refuses a feature while it is coming soon`, isSurfaceHiddenError(refusedFeature));
      }
      const draftCalls = callsIn("src/actions/email-compose.ts", "draftComposeWithAi");
      check("draftComposeWithAi requires Compose to be released",
        draftCalls.has("requireUserForReleasedSurface") && !draftCalls.has("requireUserForSurface"), [...draftCalls].join(", "));
      for (const fn of ["connectLuma", "connectEventFeed", "startEventbriteOAuth"]) {
        check(`${fn} requires Events to be released`, callsIn("src/actions/events.ts", fn).has("requireReleasedSurface"));
      }
    }

    // The admin exemption. ADMIN_USER_IDS is read at call time, not module scope, which is
    // what makes this settable here at all. No request context exists, so `isViewingAsUser`
    // resolves false and the operator is exempt — the normal case.
    const priorAdmins = process.env.ADMIN_USER_IDS;
    const priorClerk = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    process.env.ADMIN_USER_IDS = ADMIN;
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke";
    try {
      let adminOk = true;
      try {
        await requireVisibleSurface(ADMIN, target.key);
      } catch {
        adminOk = false;
      }
      check("an operator is exempt from hiding", adminOk);

      // Coming-soon pages do NOT ride that exemption — they default closed for admins too,
      // so an unreleased feature cannot ship early just because whoever built it is an
      // admin. `isPreviewingUnreleased` reads a separate opt-in cookie; outside a request
      // context (this script) that read throws and is caught as false, so both viewers land
      // on the same default here — which is exactly the case worth asserting.
      const forAdmin = await resolveSurfaceVisibility(ADMIN);
      const forUser = await resolveSurfaceVisibility(USER);
      check(
        "an operator gets the coming-soon screen for unreleased pages by default",
        DEFAULT_COMING_SOON_KEYS.size > 0 &&
          !forAdmin.previewingUnreleased &&
          [...DEFAULT_COMING_SOON_KEYS]
            .filter((k) => getSurface(k)?.kind === "page")
            .every((k) => forAdmin.comingSoon.has(k))
      );
      check(
        "an ordinary user gets the coming-soon screen for every marked page",
        DEFAULT_COMING_SOON_KEYS.size > 0 &&
          [...DEFAULT_COMING_SOON_KEYS]
            .filter((k) => getSurface(k)?.kind === "page")
            .every((k) => forUser.comingSoon.has(k))
      );
      check(
        "a coming-soon feature is hidden outright for an ordinary user and a default admin",
        forUser.hidden.has(NOTION_SURFACE_KEY) && forAdmin.hidden.has(NOTION_SURFACE_KEY)
      );
      check(
        "a released compose and its settings section are not hidden by default",
        !forUser.hidden.has(COMPOSE_SURFACE_KEY) && !forUser.hidden.has("settings.email")
      );
      const companions = Object.values(COMING_SOON_COMPANIONS).flat();
      check(
        "a coming-soon page hides its companion surfaces for both a user and a default admin",
        companions.every((k) => forUser.hidden.has(k)) &&
          companions.every((k) => forAdmin.hidden.has(k))
      );
      check(
        "every coming-soon companion is a real surface hung off a coming-soon page",
        companions.every((k) => getSurface(k) !== undefined) &&
          Object.keys(COMING_SOON_COMPANIONS).every((k) => DEFAULT_COMING_SOON_KEYS.has(k))
      );
      check(
        "feature.chat-imports is a feature-kind coming-soon surface",
        getSurface(CHAT_IMPORTS_SURFACE_KEY)?.kind === "feature" &&
          getSurface(CHAT_IMPORTS_SURFACE_KEY)?.comingSoon === true &&
          surfacesOfKind("feature").some((s) => s.key === CHAT_IMPORTS_SURFACE_KEY) &&
          DEFAULT_COMING_SOON_KEYS.has(CHAT_IMPORTS_SURFACE_KEY)
      );
      check(
        "feature.linkedin-deep-read is a released feature-kind surface",
        getSurface(LINKEDIN_DEEP_READ_SURFACE_KEY)?.kind === "feature" &&
          getSurface(LINKEDIN_DEEP_READ_SURFACE_KEY)?.comingSoon !== true &&
          !DEFAULT_COMING_SOON_KEYS.has(LINKEDIN_DEEP_READ_SURFACE_KEY)
      );
      check(
        "feature.voice-examples is a feature-kind coming-soon surface",
        getSurface(VOICE_EXAMPLES_SURFACE_KEY)?.kind === "feature" &&
          getSurface(VOICE_EXAMPLES_SURFACE_KEY)?.label === "Writing examples" &&
          DEFAULT_COMING_SOON_KEYS.has(VOICE_EXAMPLES_SURFACE_KEY) &&
          !(await isSurfaceReleased(USER, VOICE_EXAMPLES_SURFACE_KEY))
      );
      check(
        "chat imports are closed for an ordinary user",
        !(await isSurfaceLive(USER, CHAT_IMPORTS_SURFACE_KEY))
      );

      // The demo workspace records product demos: its unreleased pages read as released
      // (no teaser, no "Soon" tag, companions shown) while unreleased features stay hidden.
      await db.delete(userSettings).where(eq(userSettings.userId, DEMO_USER));
      await db.insert(userSettings).values({ userId: DEMO_USER, email: DEMO_WORKSPACE_EMAILS[0] });
      try {
        const forDemo = await resolveSurfaceVisibility(DEMO_USER);
        const soonPages = [...DEFAULT_COMING_SOON_KEYS].filter((k) => getSurface(k)?.kind === "page");
        check(
          "the demo workspace sees unreleased pages as released",
          soonPages.length > 0 &&
            soonPages.every((k) => !forDemo.comingSoon.has(k) && !forDemo.comingSoonMarked.has(k))
        );
        check(
          "the demo workspace still has unreleased features hidden",
          forDemo.hidden.has(NOTION_SURFACE_KEY) && forDemo.hidden.has(CHAT_IMPORTS_SURFACE_KEY)
        );
        check(
          "the demo workspace sees companions of unreleased pages",
          soonPages.flatMap((k) => COMING_SOON_COMPANIONS[k] ?? []).every((k) => !forDemo.hidden.has(k))
        );
      } finally {
        await db.delete(userSettings).where(eq(userSettings.userId, DEMO_USER));
      }
      check(
        "chat imports are closed for an admin without the preview cookie",
        // A coming-soon feature has no screen of its own, so it lands in `hidden` (as compose does).
        !(await isSurfaceLive(ADMIN, CHAT_IMPORTS_SURFACE_KEY)) &&
          forAdmin.hidden.has(CHAT_IMPORTS_SURFACE_KEY) &&
          forUser.hidden.has(CHAT_IMPORTS_SURFACE_KEY)
      );
      check(
        "coming-soon never leaks into what the admin console reports as hidden",
        companions.every((k) => !forUser.hiddenForUsers.has(k) || before.has(k))
      );
    } finally {
      if (priorAdmins === undefined) delete process.env.ADMIN_USER_IDS;
      else process.env.ADMIN_USER_IDS = priorAdmins;
      if (priorClerk === undefined) {
        delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
      } else {
        process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = priorClerk;
      }
    }

    // Unhiding is a plain delete, and hiding twice must not raise.
    await setSurfaceHidden(ADMIN, target.key, true);
    check("hiding an already-hidden surface is idempotent", true);
    await setSurfaceHidden(ADMIN, target.key, false);
    wrote = false;
    check("unhiding removes the row", !(await hiddenKeysFresh()).has(target.key));

    // The escape hatches must be refused at the write path too, not merely disabled in the
    // console's UI — the action is reachable by direct POST.
    for (const key of ["page.settings", "settings.plan"]) {
      let rejected = false;
      try {
        await setSurfaceHidden(ADMIN, key, true);
      } catch {
        rejected = true;
      }
      check(`${key} cannot be hidden`, rejected);
    }

    let unknownRejected = false;
    try {
      await setSurfaceHidden(ADMIN, "page.not-a-real-surface", true);
    } catch {
      unknownRejected = true;
    }
    check("an unknown surface key is rejected", unknownRejected);

    console.log("\ncoming-soon overrides");
    check(
      "override rows apply on top of the code defaults, live winning",
      (() => {
        const eff = effectiveComingSoonKeys(["soon:page.knowledge", "live:page.events", "soon:page.settings"]);
        return eff.has("page.knowledge") && !eff.has("page.events") && !eff.has("page.settings") && eff.has("page.outreach");
      })()
    );
    const SOON_TARGET = "page.knowledge";
    const RELEASE_TARGET = [...DEFAULT_COMING_SOON_KEYS][0]!;
    try {
      await setSurfaceComingSoon(ADMIN, SOON_TARGET, true);
      await setSurfaceComingSoon(ADMIN, RELEASE_TARGET, false);
      const v = await resolveSurfaceVisibility(USER);
      check("marking a page coming soon closes it for users", v.comingSoon.has(SOON_TARGET) && v.comingSoonMarked.has(SOON_TARGET));
      check("releasing a default-soon page opens it for users", !v.comingSoon.has(RELEASE_TARGET));
      check("coming-soon overrides never count as hidden surfaces", !(await resolveSurfaceVisibility(USER)).hiddenForUsers.has(`soon:${SOON_TARGET}`));
      await setSurfaceComingSoon(ADMIN, SOON_TARGET, false);
      await setSurfaceComingSoon(ADMIN, RELEASE_TARGET, true);
      const rows = await hiddenKeysFresh();
      check(
        "returning to the default deletes the override rows",
        ![`soon:${SOON_TARGET}`, `live:${SOON_TARGET}`, `soon:${RELEASE_TARGET}`, `live:${RELEASE_TARGET}`].some((k) => rows.has(k))
      );
    } finally {
      await db
        .delete(appSurfaceFlags)
        .where(eq(appSurfaceFlags.surfaceKey, `soon:${SOON_TARGET}`));
      await db
        .delete(appSurfaceFlags)
        .where(eq(appSurfaceFlags.surfaceKey, `live:${RELEASE_TARGET}`));
    }
    let settingsRejected = false;
    try {
      await setSurfaceComingSoon(ADMIN, "page.settings", true);
    } catch {
      settingsRejected = true;
    }
    check("an escape-hatch page cannot be marked coming soon", settingsRejected);

    await tierChecks(db);
    await deepReadChecks();

    console.log("\nsidebar order");
    const navItems = [{ href: "/contacts" }, { href: "/capture" }, { href: "/chat" }, { href: "/x" }];
    check(
      "an order sorts listed pages first and leaves the rest in default order",
      orderNavItems(navItems, ["page.chat", "page.contacts"]).map((i) => i.href).join() ===
        "/chat,/contacts,/capture,/x"
    );
    check("an empty order is the code's order", orderNavItems(navItems, []).map((i) => i.href).join() === "/contacts,/capture,/chat,/x");
    try {
      const keys = navSurfaceKeys();
      const reversed = [...keys].reverse();
      await setNavOrder(ADMIN, reversed);
      check("a saved order reads back", (await getNavOrder()).join() === reversed.join());
      check("the order row never counts as a hidden surface", [...(await resolveSurfaceVisibility(USER)).hiddenForUsers].every((k) => !k.startsWith("order:")));
      let badRejected = false;
      try {
        await setNavOrder(ADMIN, ["page.dashboard-not-real"]);
      } catch {
        badRejected = true;
      }
      check("an order naming a non-sidebar page is rejected", badRejected);
      await setNavOrder(ADMIN, []);
      check("clearing the order restores the default", (await getNavOrder()).length === 0);
    } finally {
      await db.delete(appSurfaceFlags).where(like(appSurfaceFlags.surfaceKey, "order:%"));
    }

    console.log("\naudit");
    const entries = await db
      .select({ action: adminAuditLog.action, resourceId: adminAuditLog.resourceId })
      .from(adminAuditLog)
      .where(eq(adminAuditLog.adminUserId, ADMIN));
    check(
      "every toggle wrote an audit row",
      entries.some((e) => e.action === "product.surface.hide") &&
        entries.some((e) => e.action === "product.surface.show") &&
        entries.some((e) => e.action === "product.surface.tiers"),
      JSON.stringify(entries)
    );
  } finally {
    // Restore exactly. Anything hidden before this ran stays hidden; anything this run
    // added goes, whether the assertions passed or threw.
    if (wrote) {
      await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, target.key));
    }
    await db.delete(adminAuditLog).where(eq(adminAuditLog.adminUserId, ADMIN));

    const after = await hiddenKeysFresh();
    const leaked = [...after].filter((k) => !before.has(k));
    const lost = [...before].filter((k) => !after.has(k));
    if (leaked.length || lost.length) {
      throw new Error(
        `app_surface_flags was not restored — leaked: [${leaked}], lost: [${lost}]`
      );
    }
    console.log("\n  ok  app_surface_flags restored to its pre-run state");
  }

  console.log("\nAll surface visibility checks passed.");
}

main()
  .then(() => {
    // The pooled DB connection keeps the event loop alive; exit explicitly, for the same
    // reason every sibling script does.
    process.exit(0);
  })
  .catch((e) => {
    console.error("\nFAILED:", e);
    process.exit(1);
  });
