"use server";

/**
 * The `/radar` page's server actions. Each derives the user from the session and checks
 * the surface first (`requireUserForReleasedSurface`), then calls the request-free functions in
 * `src/lib/radar/actions-core.ts`, so the smoke drives the same code.
 */
import { cookies, headers } from "next/headers";
import { parsePushSubscription, removePushSubscription, savePushSubscription } from "@/lib/push";
import { after } from "next/server";
import { z } from "zod";
import { parseInput } from "@/lib/action";
import {
  confirmCalendarInviteSchema,
  pushSubscriptionSchema,
  scheduleFromRecommendationSchema,
  setRadarAutopilotSchema,
  snoozeRecommendationSchema,
} from "@/lib/radar/action-input";
import { addInboxPersonForUser, dismissInboxPersonForUser } from "@/lib/email-intel/inbox-actions";
import { reconcileEmailChunkContacts } from "@/lib/email-intel/search-index";
import { AI_ACCESS_COPY } from "@/lib/ai-access-copy";
import type { CalendarProvider } from "@/lib/calendar-write";
import { friendlyError } from "@/lib/errors";
import { requireUserForReleasedSurface } from "@/lib/plan-guards";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { revalidatePathIfRequestScoped, revalidateReminderPaths } from "@/lib/reminder-paths";
import {
  dismissRecommendationForUser,
  neverForContactForUser,
  restoreRecommendationForUser,
  scheduleRecommendationForUser,
  snoozeRecommendationForUser,
  type ScheduleDays,
  type SnoozeLength,
} from "@/lib/radar/actions-core";
import { explainRecommendation } from "@/lib/radar/explain";
import {
  loadRadarActivation,
  loadRadarBriefing,
  loadRadarPage,
  type RadarActivation,
  type RadarBriefing,
  type RadarPageData,
} from "@/lib/radar/page-data";
import { claimRadarLease, ensureRadarRun, loadRadarState, maybeRefreshRadar, refreshRadarAfterResponse, refreshRadarForNewContact, runRadarForUser, triggerReactiveRadarRefresh, turnOnRadarForUser } from "@/lib/radar/run";
import { dismissProjectForUser, listActiveProjectsForUser, updateProjectForUser, upsertProjectForUser } from "@/lib/projects/store";
import { runRadarWebForUser } from "@/lib/radar/opportunities";
import { advanceDoubleOptInIntroForUser, saveRadarSteeringForUser, trackRadarOpportunityForUser } from "@/lib/radar/plays";
import { rebuildContactEmbedding } from "@/lib/search";
import { markOpportunitiesSeen, markRecommendationsSeen, stampRadarOpened } from "@/lib/radar/store";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { eq } from "drizzle-orm";
import { setRadarAutopilotForUser, undoAutopilotForUser } from "@/lib/radar/autopilot";
import { captureRadarTimeZone } from "@/lib/radar/digest";
import { TZ_COOKIE } from "@/lib/reminder-due-bucket";
import { AUTOPILOT_KINDS, KIND_LABELS, isRadarDismissReason, type RadarPlayState, type RadarSteering, type RecommendationKind } from "@/lib/radar/types";
import { dismissOpportunityForUser, saveOpportunityForUser } from "@/lib/radar/opportunity-actions";
import type { NetworkStats } from "@/lib/network-stats";

const SURFACE = "page.radar";

function revalidateRadar() {
  revalidatePathIfRequestScoped("/radar");
  revalidatePathIfRequestScoped("/dashboard");
}

/** Is Radar on for this account, and if not, the people the turn-on scene draws. Builds nothing. */
export async function fetchRadarActivation(): Promise<RadarActivation> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return loadRadarActivation(userId);
}

/**
 * The page's data. A first visit builds the list inline (bounded, no AI) so nobody lands
 * on an empty page; a list older than a day is rebuilt after the response.
 */
export async function fetchRadar(): Promise<{ page: RadarPageData; networkStats: NetworkStats | null }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await ensureRadarRun(userId).catch(() => false);
  after(() => maybeRefreshRadar(userId).catch(() => undefined));
  const { getNetworkStats } = await import("@/lib/network-stats");
  const [page, networkStats] = await Promise.all([
    loadRadarPage(userId),
    getNetworkStats(userId).catch(() => null),
  ]);
  const shown = page.recommendations.map((r) => r.id);
  const shownFinds = page.opportunities.map((o) => o.id);
  after(() => markRecommendationsSeen(userId, shown).catch(() => undefined));
  after(() => markOpportunitiesSeen(userId, shownFinds).catch(() => undefined));
  // Opening the page is what clears the nav's green "new suggestions" pulse.
  after(() => stampRadarOpened(userId).catch(() => undefined));
  // The zone Radar's Monday email is timed by: the browser's, as the cookie last reported it.
  const tz = (await cookies()).get(TZ_COOKIE)?.value;
  after(() => captureRadarTimeZone(userId, tz).catch(() => undefined));
  return { page, networkStats };
}

/**
 * The dashboard's morning briefing. Never blocks the dashboard on a build: an account that
 * has never run gets its first build after the response and keeps the legacy card until then.
 */
export async function fetchRadarBriefing(): Promise<RadarBriefing> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const briefing = await loadRadarBriefing(userId);
  const shown = briefing.top.map((r) => r.id);
  const shownFinds = (briefing.topFinds ?? []).map((o) => o.id);
  after(() => markRecommendationsSeen(userId, shown).catch(() => undefined));
  after(() => markOpportunitiesSeen(userId, shownFinds).catch(() => undefined));
  after(() =>
    (briefing.hasRun ? maybeRefreshRadar(userId) : ensureRadarRun(userId).then(() => undefined)).catch(() => undefined)
  );
  return briefing;
}

/** `busy`: a run is already under way, so the page shows its progress instead of an error. */
export type RadarActionResult = { ok: true; message?: string } | { ok: false; message: string; busy?: true };

/** A request whose arguments failed their schema (`parseInput`), in this file's result shape. */
const refused = (message: string): RadarActionResult => ({ ok: false, message });

export async function scheduleFromRecommendation(id: string, days: ScheduleDays): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(scheduleFromRecommendationSchema, { id, days }, "radar.schedule-from-recommendation");
  if (!parsed.ok) return refused(parsed.error);
  const result = await scheduleRecommendationForUser(userId, parsed.value.id, parsed.value.days);
  if (!result.ok) return { ok: false, message: "That card has already changed — refresh to see the latest" };
  revalidateReminderPaths(result.contactId);
  revalidateRadar();
  return { ok: true };
}

export async function snoozeRecommendation(id: string, length: SnoozeLength): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(snoozeRecommendationSchema, { id, length }, "radar.snooze-recommendation");
  if (!parsed.ok) return refused(parsed.error);
  const result = await snoozeRecommendationForUser(userId, parsed.value.id, parsed.value.length);
  revalidateRadar();
  return result.ok ? { ok: true } : { ok: false, message: "That card has already changed — refresh to see the latest" };
}

export async function dismissRecommendation(id: string, reason?: string | null): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await dismissRecommendationForUser(userId, id, isRadarDismissReason(reason) ? reason : null);
  revalidateRadar();
  return result.ok ? { ok: true } : { ok: false, message: "That card has already changed — refresh to see the latest" };
}

export async function neverForContact(id: string): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await neverForContactForUser(userId, id);
  revalidateRadar();
  return result.ok ? { ok: true } : { ok: false, message: "That card has already changed — refresh to see the latest" };
}

export async function restoreRecommendation(id: string): Promise<{ restored: boolean }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await restoreRecommendationForUser(userId, id);
  revalidateRadar();
  return result;
}

/**
 * "Add to Orbit" on a person the strip offered. The key is all the client sends: the contact is
 * built from the stored event (`addInboxPersonForUser`). Radar then updates, bounded, so the
 * cards the new contact makes possible are there when the page redraws.
 */
export async function addInboxPerson(key: string): Promise<RadarActionResult & { contactId?: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await addInboxPersonForUser(userId, key);
  if (!result.ok) return { ok: false, message: result.message };
  after(() => rebuildContactEmbedding(userId, result.contactId).catch(() => undefined));
  // The new contact is named in emails already indexed for chat: make them findable from this person.
  after(() => reconcileEmailChunkContacts(userId).catch(() => undefined));
  await refreshRadarForNewContact(userId).catch(() => false);
  revalidatePathIfRequestScoped("/contacts");
  revalidatePathIfRequestScoped("/graph");
  revalidateRadar();
  return {
    ok: true,
    contactId: result.contactId,
    message: result.created ? `${result.name} is in your orbit` : `${result.name} was already in your orbit`,
  };
}

/** "Dismiss" on the strip: not offered again. They stay on Capture's Ignored people list if you change your mind. */
export async function dismissInboxPerson(key: string): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await dismissInboxPersonForUser(userId, key);
  revalidateRadar();
  return { ok: true, message: "Dismissed. You can still add them from Ignored people on Capture" };
}

/** Keep a find from the Opportunities lane: an event, a contact or a reminder, by its kind. */
export async function saveRadarOpportunity(id: string): Promise<RadarActionResult & { href?: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  try {
    const result = await saveOpportunityForUser(userId, id);
    if (!result.ok) return result;
    if (result.kind === "event") revalidatePathIfRequestScoped("/events");
    const contactId = result.contactId;
    if (contactId) {
      after(() => rebuildContactEmbedding(userId, contactId).catch(() => undefined));
      revalidatePathIfRequestScoped("/contacts");
    }
    if (result.kind === "program") revalidatePathIfRequestScoped("/reminders");
    revalidateRadar();
    return { ok: true, message: result.message, href: result.href };
  } catch (err) {
    return { ok: false, message: friendlyError(err, "Couldn’t save that just now — try again?") };
  }
}

export async function dismissRadarOpportunity(id: string, reason?: string | null): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await dismissOpportunityForUser(userId, id, isRadarDismissReason(reason) ? reason : null);
  revalidateRadar();
  return result.ok ? { ok: true } : { ok: false, message: "That find has already changed — refresh to see the latest" };
}

/** "Refresh now": the same run the nightly pass does, inline and rate-limited. */
export async function refreshRadarNow(): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  try {
    await consumeBucket("radarRefresh", userId, RATE_LIMITS.radarRefresh);
  } catch (err) {
    if (isRateLimitedError(err)) return { ok: false, message: err.message };
    throw err;
  }
  const state = await loadRadarState(userId);
  if (!state || state.paused) return { ok: false, message: "Turn on Radar first" };
  if (!(await claimRadarLease(userId))) {
    return { ok: false, message: "Radar is already updating", busy: true };
  }
  const stats = await runRadarForUser(userId, { trigger: "manual", ai: true, budgetMs: 20_000 });
  revalidateRadar();
  if (!stats.ok) return { ok: false, message: "Couldn’t update Radar just now — try again in a minute" };
  return {
    ok: true,
    message: stats.recommendations === 0 ? "Nothing needs you right now" : "Radar is up to date",
  };
}

export async function explainRecommendationAction(id: string): Promise<RadarActionResult & { why?: string; opener?: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await explainRecommendation(userId, id);
  if (result.ok) {
    revalidateRadar();
    return { ok: true, why: result.note.why, opener: result.note.opener };
  }
  if (result.reason === "no_key") return { ok: false, message: AI_ACCESS_COPY.key_required };
  if (result.reason === "not_found") return { ok: false, message: "That card has already changed — refresh to see the latest" };
  return { ok: false, message: result.message ?? friendlyError(null, "Couldn’t write that just now — try again?") };
}

/** Undo one autopilot action: the follow-up it set goes, and so does the card. */
export async function undoAutopilot(id: string): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await undoAutopilotForUser(userId, id);
  if (!result.ok) return { ok: false, message: "That card has already changed — refresh to see the latest" };
  revalidateReminderPaths();
  revalidateRadar();
  return {
    ok: true,
    message: result.cleared ? "Follow-up removed" : "Card cleared — the follow-up had already changed, so it stays",
  };
}

/** Turn autopilot on or off for one kind of card. Autopilot schedules; it never sends. */
export async function setRadarAutopilot(kind: RecommendationKind, on: boolean): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(setRadarAutopilotSchema, { kind, on }, "radar.set-autopilot");
  if (!parsed.ok) return refused(parsed.error);
  ({ kind, on } = parsed.value);
  if (!(AUTOPILOT_KINDS as readonly string[]).includes(kind)) return { ok: false, message: "Autopilot doesn’t run on that kind of card" };
  await setRadarAutopilotForUser(userId, kind, on);
  revalidateRadar();
  return { ok: true, message: on ? `Autopilot on for ${KIND_LABELS[kind]}` : `Autopilot off for ${KIND_LABELS[kind]}` };
}

/**
 * "Turn on Radar". Radar is off by default (schema v225): this stamps the first time it was
 * turned on (kept forever, so a later turn-on plays the short animation), clears a pause, and
 * builds the first plan with AI after the response, while the animation plays.
 */
export async function turnOnRadar(): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await turnOnRadarForUser(userId);
  after(async () => {
    if (await claimRadarLease(userId).catch(() => false)) {
      await runRadarForUser(userId, { trigger: "manual", ai: true, budgetMs: 60_000 }).catch(() => undefined);
    }
  });
  // No revalidation here on purpose: it would re-render /radar as "on" in this action's own
  // response and unmount the turn-on animation mid-play. The client refreshes when it lands.
  return { ok: true, message: "Radar is on" };
}

export async function setRadarPaused(paused: boolean): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const db = await getDb();
  await db.update(userSettings).set({ radarPaused: paused ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidateRadar();
  return { ok: true, message: paused ? "Radar is off" : "Radar is on" };
}

/** Radar's Monday email on or off. Also reachable from Settings and the email's own link. */
export async function setRadarDigest(on: boolean): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const db = await getDb();
  await db.update(userSettings).set({ radarDigestEnabled: on ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidateRadar();
  revalidatePathIfRequestScoped("/settings");
  return { ok: true, message: on ? "Monday email on" : "Monday email off" };
}

/** The same-day email Radar sends when a Today item won't keep (at most one a day). */
export async function setRadarMomentEmail(on: boolean): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const db = await getDb();
  await db.update(userSettings).set({ radarMomentEmailEnabled: on ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidateRadar();
  return { ok: true, message: on ? "Same-day email on" : "Same-day email off" };
}

/** "Turn on" push for this browser: the subscription the browser just made, saved for the account. */
export async function saveRadarPushSubscription(raw: unknown): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(pushSubscriptionSchema, raw, "radar.save-push-subscription");
  if (!parsed.ok) return refused(parsed.error);
  const target = parsePushSubscription(parsed.value);
  if (!target) return { ok: false, message: "This browser gave Orbit a subscription it can’t use — try again?" };
  const ua = (await headers()).get("user-agent");
  await savePushSubscription(userId, target, ua);
  return { ok: true, message: "Push on for this device" };
}

export async function removeRadarPushSubscription(endpoint: string): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  if (typeof endpoint !== "string" || endpoint.length > 1000) return { ok: false, message: "Couldn’t turn that off — try again?" };
  await removePushSubscription(userId, endpoint);
  return { ok: true, message: "Push off for this device" };
}

/** Whether the extension may save LinkedIn posts by known contacts as Radar activity. */
export async function setRadarCaptureLinkedin(on: boolean): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const db = await getDb();
  await db.update(userSettings).set({ radarCaptureLinkedinActivity: on ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidateRadar();
  return { ok: true, message: on ? "The extension can save LinkedIn posts to Radar" : "LinkedIn post saving off" };
}

/** A Radar card's "Add to calendar". `grant` names the provider to ask when Orbit may only read it. */
export async function confirmCalendarInvite(
  recommendationId: string,
  overrides?: { startTime?: string; title?: string; agenda?: string }
): Promise<RadarActionResult & { eventId?: string; grant?: CalendarProvider }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(confirmCalendarInviteSchema, { recommendationId, overrides }, "radar.confirm-calendar-invite");
  if (!parsed.ok) return refused(parsed.error);
  const { confirmCalendarInviteFromRecommendation } = await import("@/lib/radar/invites");
  const result = await confirmCalendarInviteFromRecommendation(userId, parsed.value.recommendationId, parsed.value.overrides);
  if (result.ok) {
    revalidateReminderPaths();
    revalidateRadar();
  }
  return result;
}

/** Toggles the 5:00 AM daily pass on or off (off = Monday mornings only, from the next run). */
export async function setRadarDailyEnabled(enabled: boolean): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const db = await getDb();
  await db.update(userSettings).set({ radarDailyEnabled: enabled ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidateRadar();
  return { ok: true, message: enabled ? "Radar will refresh every morning" : "Radar will refresh on Monday mornings" };
}

/** Whether Radar keeps finding active projects on its own (`radar_auto_projects`). */
export async function setRadarAutoProjects(enabled: boolean): Promise<RadarActionResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const db = await getDb();
  await db.update(userSettings).set({ radarAutoProjects: enabled ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidateRadar();
  return { ok: true, message: enabled ? "Radar will find projects for you" : "Radar will only use the projects you add" };
}

export type RadarProjectView = { id: string; title: string; summary: string | null; topics: string[]; detectedFrom: string };

/** The active projects Radar matches people against, for the settings sheet. Read when it opens. */
export async function listRadarProjects(): Promise<RadarProjectView[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const rows = await listActiveProjectsForUser(userId, { limit: 20 });
  return rows.map((p) => ({ id: p.id, title: p.title, summary: p.summary, topics: p.topics ?? [], detectedFrom: p.detectedFrom }));
}

const projectFields = {
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().max(300).nullable().optional(),
  topics: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
};
const addRadarProjectSchema = z.object(projectFields);
const updateRadarProjectSchema = z.object({ id: z.string().uuid(), ...projectFields });

/** Add a project by hand. Brings back one the person removed earlier, if the title matches. */
export async function addRadarProject(input: {
  title: string;
  summary?: string | null;
  topics?: string[];
}): Promise<RadarV2Result<{ project: RadarProjectView }>> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(addRadarProjectSchema, input, "radar.add-project");
  if (!parsed.ok) return parsed;
  const p = await upsertProjectForUser(userId, {
    title: parsed.value.title,
    summary: parsed.value.summary ?? null,
    topics: parsed.value.topics ?? [],
    status: "active",
    detectedFrom: "manual",
    confidence: 100,
  });
  refreshRadarAfterResponse(userId);
  revalidateRadar();
  return {
    ok: true,
    message: "Project added",
    project: { id: p.id, title: p.title, summary: p.summary, topics: p.topics ?? [], detectedFrom: p.detectedFrom },
  };
}

export async function updateRadarProject(input: {
  id: string;
  title: string;
  summary?: string | null;
  topics?: string[];
}): Promise<RadarV2Result<{ project: RadarProjectView }>> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(updateRadarProjectSchema, input, "radar.update-project");
  if (!parsed.ok) return parsed;
  const p = await updateProjectForUser(userId, parsed.value.id, {
    title: parsed.value.title,
    summary: parsed.value.summary ?? null,
    topics: parsed.value.topics ?? [],
  });
  if (!p) return { ok: false, error: "That project has already changed — refresh to see the latest" };
  refreshRadarAfterResponse(userId);
  revalidateRadar();
  return {
    ok: true,
    message: "Project saved",
    project: { id: p.id, title: p.title, summary: p.summary, topics: p.topics ?? [], detectedFrom: p.detectedFrom },
  };
}

/** Stop matching against a project. It stays removed even if Radar sees it in mail again. */
export async function removeRadarProject(id: string): Promise<RadarV2Result> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "That project has already changed — refresh to see the latest" };
  const removed = await dismissProjectForUser(userId, id);
  if (!removed) return { ok: false, error: "That project has already changed — refresh to see the latest" };
  refreshRadarAfterResponse(userId);
  revalidateRadar();
  return { ok: true, message: "Project removed" };
}

export type RadarV2Result<T = undefined> =
  | ({ ok: true; message?: string } & (T extends object ? T : Record<never, never>))
  | { ok: false; error: string };

/** Save live steering preferences (focus topics, target orgs, cadence mode, play filter) and trigger a fast reactive pass. */
/**
 * The shape the steering bar sends. `sanitizeRadarSteering` still trims, dedupes and caps every
 * list; this only refuses what is not a steering object at all before any of it runs.
 */
const steeringTags = z.array(z.string().max(200)).max(50).optional();
const saveRadarSteeringSchema = z.object({
  topics: steeringTags,
  targetRoles: steeringTags,
  targetOrgs: steeringTags,
  avoidTopics: steeringTags,
  horizonDays: z.number().finite().optional(),
  cadenceMode: z.enum(["reactive", "weekly"]).optional(),
});

export async function saveRadarSteering(
  input: Partial<RadarSteering>
): Promise<RadarV2Result<{ steering: RadarSteering }>> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(saveRadarSteeringSchema, input, "radar.save-steering");
  if (!parsed.ok) return parsed;
  try {
    const steering = await saveRadarSteeringForUser(userId, parsed.value);
    await triggerReactiveRadarRefresh(userId, { ai: false, budgetMs: 8_000 }).catch(() => false);
    revalidateRadar();
    return { ok: true, steering, message: "Radar focus updated" };
  } catch (err) {
    return { ok: false, error: friendlyError(err, "Couldn’t update Radar focus — try again?") };
  }
}

/** Force-scan external web opportunities + run reactive engine refresh under steering, rate-limited. */
export async function scanRadarOpportunitiesNow(): Promise<RadarV2Result> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  try {
    await consumeBucket("radarRefresh", userId, RATE_LIMITS.radarRefresh);
  } catch (err) {
    if (isRateLimitedError(err)) return { ok: false, error: err.message };
    throw err;
  }
  const state = await loadRadarState(userId);
  if (!state || state.paused) return { ok: false, error: "Turn on Radar first" };
  const webStats = await runRadarWebForUser(userId, { force: true }).catch(() => null);
  await triggerReactiveRadarRefresh(userId, { ai: true, budgetMs: 25_000 }).catch(() => false);
  revalidateRadar();
  if (!webStats) return { ok: false, error: "Couldn’t scan opportunities right now — try again soon" };
  const found = webStats.written;
  return {
    ok: true,
    message: found > 0 ? `Found ${found} fresh ${found === 1 ? "opportunity" : "opportunities"}` : "Scan complete — Radar is up to date",
  };
}

/** Advance a double-opt-in introduction play (`draft_opt_in` -> `awaiting_opt_in` -> `draft_intro` -> `completed`). */
const advanceDoubleOptInIntroSchema = z.object({
  recommendationId: z.string().uuid(),
  step: z.enum(["draft_opt_in", "awaiting_opt_in", "draft_intro", "completed"]),
});

export async function advanceDoubleOptInIntro(
  recommendationId: string,
  step: RadarPlayState["step"]
): Promise<RadarV2Result<{ playState: RadarPlayState }>> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(advanceDoubleOptInIntroSchema, { recommendationId, step }, "radar.advance-double-opt-in");
  if (!parsed.ok) return parsed;
  const res = await advanceDoubleOptInIntroForUser(userId, parsed.value.recommendationId, parsed.value.step);
  revalidateRadar();
  return res.ok ? { ok: true, playState: res.playState } : { ok: false, error: res.message };
}

/** Save any recommendation or opportunity find to Orbit's Contacts -> Opportunities tab and set a follow-up reminder. */
const trackRadarOpportunitySchema = z.object({
  source: z.enum(["recommendation", "opportunity"]),
  id: z.string().uuid(),
  dueDays: z.number().int().min(1).max(60).optional(),
});

export async function trackRadarOpportunity(input: {
  source: "recommendation" | "opportunity";
  id: string;
  dueDays?: number;
}): Promise<RadarV2Result<{ contactId: string; href: string }>> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(trackRadarOpportunitySchema, input, "radar.track-opportunity");
  if (!parsed.ok) return parsed;
  try {
    const res = await trackRadarOpportunityForUser(userId, parsed.value);
    if (!res.ok) return { ok: false, error: res.message };
    revalidateReminderPaths();
    revalidateRadar();
    return { ok: true, contactId: res.contactId, message: res.message, href: res.href };
  } catch (err) {
    return { ok: false, error: friendlyError(err, "Couldn’t track that opportunity — try again?") };
  }
}
