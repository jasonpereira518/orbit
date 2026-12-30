"use server";

import { recordAccountAudit } from "@/lib/account-audit";
/**
 * Server actions for the events surface.
 *
 * Every export is an async function, per the house rule — non-async helpers would fail the
 * "use server" contract, which is why shared logic lives in `src/lib/events/*` instead.
 *
 * Every action re-asserts auth itself. Layouts do not re-run for server-action POSTs, and
 * actions are reachable by direct POST, so a check anywhere else is not a check.
 */
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireSyncUser, requireUserForReleasedSurface } from "@/lib/plan-guards";
import { requireReleasedSurface } from "@/lib/surface-visibility";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { fetchEventPage, EventPageError } from "@/lib/events/fetch-page";
import { canonicalizeEventUrl } from "@/lib/events/canonical-url";
import { enrichEvent } from "@/lib/events/enrich";
import { IcsFeedGoneError, syncIcsFeed } from "@/lib/events/discovery/from-ics-feed";
import {
  dismissEventForUser,
  restoreEventForUser,
  tombstoneAliasesForEvent,
} from "@/lib/events/discovery/aliases";
import { findOrCreateEventByLink } from "@/lib/events/discovery/record";
import {
  eventsTogetherForRoster,
  listEventsTogetherForContact,
  listRepeatCoAttendees,
  type EventTogether,
  type RepeatPerson,
} from "@/lib/events/people-store";
import { loadSelfIdentity } from "@/lib/events/self";
import {
  dismissEventCompany,
  loadEventCompanyPanel,
  upsertEventCompanies,
  type EventCompanyRow,
} from "@/lib/events/companies";
import { parseCompanyList } from "@/lib/events/company-list-parse";
import { addTargetCompany } from "@/lib/events/target-companies";
import { whoToTalkTo, type WhoToTalkTo } from "@/lib/events/who-to-talk-to";
import { explainAttendeeForUser } from "@/lib/events/explain";
import { userCanUseAi } from "@/lib/ai";
import { getAiAccessStatus } from "@/lib/ai-access";
import { refusalCopyFor } from "@/lib/ai-access-copy";
import { diffEventAgainstPage, type EventFieldChange } from "@/lib/events/resync";
import { parseRosterCsv, parseRosterText } from "@/lib/events/parse-roster";
import {
  deleteEventForUser,
  getEventForUser,
  listEventsForUser,
  listRosterForUser,
  setSpokeToForUser,
  unlinkAttendeeForUser,
  updateEventForUser,
  updateAttendeeForUser,
  deleteAttendeeForUser,
  upsertEventAttendees,
  type CreateEventInput,
  type EventListRow,
  type UpdateAttendeeResult,
} from "@/lib/events/store";
import {
  previewConnect,
  restampEventInteractions,
  type ConnectPreviewRow,
} from "@/lib/events/connect";
import {
  deleteEventConnection,
  deleteSyncedProviderEvents,
  findGmailGrant,
  listEventConnections,
  upsertEventConnection,
  type EventConnectionSummary,
} from "@/lib/events/connections";
import { buildEventbriteAuthUrl, eventbriteOAuthConfig } from "@/lib/events/connectors/eventbrite-oauth";
import {
  EventbriteAuthError,
  listEventAttendees,
  listOrganizationEvents,
  listOrganizations,
} from "@/lib/events/connectors/eventbrite";
import {
  upsertProviderAttendees,
  upsertProviderEvent,
} from "@/lib/events/provider-writes";
import { LumaAuthError, listCalendarEvents } from "@/lib/events/connectors/luma";
import { isDemoWorkspace } from "@/lib/demo-workspace";
import { listCalendarSources } from "@/lib/calendar-sources";
import type {
  AttendeeRole,
  EventConnectionProvider,
  RosterRow,
} from "@/lib/events/types";
import {
  dismissRecommendedEventForUser,
  getRecommendedEventsStatus,
  getRecommendedUpcomingEvents,
  restoreRecommendedEventForUser,
  type RecommendedEvent,
  type RecommendedEventsStatus,
} from "@/lib/events/recommendations";
import { eventStart } from "@/lib/radar/find-day";
import { markOpportunitySaved } from "@/lib/radar/opportunities";
import {
  findAttendeeLinkedIn,
  batchFindRosterLinkedIns,
} from "@/lib/events/linkedin-finder";
import { getDb } from "@/db";
import { eventProviderConnections } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { decryptOrNull } from "@/lib/crypto";
import type { EventRecord } from "@/db/schema";
import { type ActionResult, asActionResult, UserFacingError } from "@/lib/errors";
import { GOOGLE_SCOPES, hasScope } from "@/lib/google-scopes";
import { actionFailure } from "@/lib/action-failure";
import { optionalClientDate } from "@/lib/input/dates";
import { parseInput } from "@/lib/action";
import { disconnectInputSchema } from "@/lib/connectors/action-input";
import {
  EVENT_ATTENDANCE_MODES,
  EVENT_ROLES,
  EVENT_TEXT_MAX,
  createEventInputSchema,
  recommendedEventSchema,
  repeatCoAttendeesOptionsSchema,
  updateAttendeePatchSchema,
  updateEventPatchSchema,
} from "@/lib/events/action-input";
import { viewerTimeZone } from "@/lib/viewer-time-zone";

const OAUTH_STATE_COOKIE = "orbit_eventbrite_oauth_state";
const SURFACE = "page.events";

function revalidateEvents(eventId?: string) {
  revalidatePath("/events");
  if (eventId) revalidatePath(`/events/${eventId}`);
}

/**
 * The events page's two tabs, read together: one auth check, two queries in parallel.
 *
 * A read, and only a read. Casual parties are hidden once, when discovery creates them
 * (`recordCandidates`); hiding them again here undid "Add back" on the next page load.
 */
export async function listEventsByTab(): Promise<{
  upcoming: EventListRow[];
  past: EventListRow[];
}> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const now = new Date();
  const tz = await viewerTimeZone(userId);
  const [upcoming, past] = await Promise.all([
    listEventsForUser(userId, 100, { when: "upcoming", now, tz }),
    listEventsForUser(userId, 100, { when: "past", now, tz }),
  ]);
  return { upcoming, past };
}

/** Everything the user has said "not mine" to, so a mistake is one click from undone. */
export async function listHiddenEvents(): Promise<EventListRow[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return listEventsForUser(userId, 100, { hidden: true });
}

/**
 * The people the user keeps running into.
 *
 * Name-only clusters are excluded unless asked for: two different David Kims at two meetups
 * are not a pattern, and a panel that claims they are is worse than an empty one.
 */
export async function getRepeatCoAttendees(options?: {
  limit?: number;
  includeWeak?: boolean;
}): Promise<RepeatPerson[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(repeatCoAttendeesOptionsSchema, options, "events.get-repeat-co-attendees");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const self = await loadSelfIdentity(userId);
  return listRepeatCoAttendees(userId, {
    limit: parsed.value?.limit ?? 8,
    includeWeak: parsed.value?.includeWeak ?? false,
    // The user is on every one of their own rosters; without this they are the top result.
    selfKeys: self.keyStrings,
  });
}

/** Every event a contact shares with the user. Rendered on the contact page. */
export async function getEventsWithContact(contactId: string): Promise<EventTogether[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return listEventsTogetherForContact(userId, contactId);
}

export async function getEvent(eventId: string): Promise<EventRecord | null> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return getEventForUser(userId, eventId);
}

export async function getRoster(eventId: string): Promise<RosterRow[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return listRosterForUser(userId, eventId);
}

/**
 * How many events each person on this roster has shared with the user.
 *
 * A separate read from the roster itself so the badge can stream in without holding up the
 * list — it is an aggregate over the user's whole history, and the names matter more.
 */
export async function getRosterHistory(
  eventId: string
): Promise<Array<{ attendeeId: string; eventsTogether: number }>> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const history = await eventsTogetherForRoster(userId, eventId);
  return [...history.entries()]
    .filter(([, value]) => value.count > 1)
    .map(([attendeeId, value]) => ({ attendeeId, eventsTogether: value.count }));
}

export async function createEvent(input: {
  title: string;
  startsAt?: string | null;
  venue?: string | null;
  city?: string | null;
  url?: string | null;
  role?: "attended" | "hosted";
  notes?: string | null;
}): Promise<ActionResult<{ id: string; existing?: boolean }>> {
  return asActionResult(async () => {
    const userId = await requireUserForReleasedSurface(SURFACE);
    const parsed = parseInput(createEventInputSchema, input, "events.create-event");
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    input = parsed.value;
    const title = input.title.trim();
    if (!title) throw new UserFacingError("Give the event a name first");

    // Cleaned before the row is written, not just before it is fetched. Enrichment can fail —
    // the host is down, the link needs a login — and the pasted URL would otherwise persist
    // with the user's own Luma guest token in it, rendered back as a link on the event page.
    const outcome = input.url ? canonicalizeEventUrl(input.url) : null;
    const url = outcome?.kind === "ok" ? outcome.candidates[0] : input.url ?? null;

    // Already here? Discovery may have added this event days ago, and a user pasting its link
    // means "show me this", not "make me a second one". Taking them to the row they already
    // have is also how they find the roster they have already built on it.
    const found = await findOrCreateEventByLink(
      userId,
      {
        title,
        startsAt: optionalClientDate(input.startsAt, "start time"),
        venue: input.venue ?? null,
        city: input.city ?? null,
        url,
        role: input.role ?? "attended",
        notes: input.notes ?? null,
      },
      "manual"
    );
    if (found.existing) {
      revalidateEvents(found.id);
      return { id: found.id, existing: true };
    }
    // No background page read here: the dialog awaits `enrichEventFromUrl` right after this,
    // and a second read in `after()` fetched the same page twice for every link.
    revalidateEvents();
    return { id: found.id };
  });
}

/**
 * Pull details from a public event page.
 *
 * Rate-limited per user because it makes an outbound request to an address the user chose:
 * without a bucket this action is an open proxy for scanning, and the SSRF guard stops it
 * reaching anything internal but does not stop the volume.
 */
export async function enrichEventFromUrl(
  eventId: string,
  url: string
): Promise<{ ok: boolean; error?: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  try {
    await consumeBucket("eventEnrich", userId, RATE_LIMITS.eventEnrich);
  } catch (error) {
    if (isRateLimitedError(error)) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
  const result = await enrichEvent(userId, eventId, url);
  if (result.restamped > 0) revalidatePath("/contacts");
  revalidateEvents(eventId);
  return result;
}

/**
 * The fields an edit may change, copied one by one and type-checked.
 *
 * Never spread the argument: this is a public POST endpoint, and `updateEventForUser`'s
 * `.set()` writes any key that names a real column — `userId` included, which moved an
 * event (with a phishing link or a tracking cover) into someone else's account.
 */
function pickEventEdits(patch: Record<string, unknown>) {
  const text = (key: string, nullable = true): string | null | undefined => {
    const value = patch[key];
    if (value === undefined) return undefined;
    if (value === null && nullable) return null;
    if (typeof value !== "string") throw new UserFacingError(`Invalid ${key}`);
    return value.slice(0, EVENT_TEXT_MAX);
  };
  const out: Partial<Record<string, unknown>> = {};
  const title = text("title", false);
  if (title !== undefined) out.title = title;
  for (const key of ["venue", "city", "description", "organizerName", "organizerUrl", "notes"]) {
    const value = text(key);
    if (value !== undefined) out[key] = value;
  }
  if (patch.attendanceMode !== undefined) {
    const mode = patch.attendanceMode;
    if (mode !== null && !EVENT_ATTENDANCE_MODES.includes(mode as never)) {
      throw new UserFacingError("Invalid attendance mode");
    }
    out.attendanceMode = mode;
  }
  if (patch.role !== undefined) {
    if (!EVENT_ROLES.includes(patch.role as never)) throw new UserFacingError("Invalid role");
    out.role = patch.role;
  }
  return out as Pick<
    CreateEventInput,
    "title" | "venue" | "city" | "description" | "organizerName" | "organizerUrl" | "notes" | "attendanceMode" | "role"
  >;
}

/**
 * Edit an event by hand.
 *
 * Dates arrive as ISO instants already converted from the venue's wall clock by
 * `wall-clock.ts` — deliberately NOT as the raw `datetime-local` string, which carries no
 * zone and would be read here in the server's.
 */
export async function updateEvent(
  eventId: string,
  patch: {
    title?: string;
    startsAt?: string | null;
    endsAt?: string | null;
    venue?: string | null;
    city?: string | null;
    url?: string | null;
    description?: string | null;
    organizerName?: string | null;
    organizerUrl?: string | null;
    attendanceMode?: "offline" | "online" | "mixed" | null;
    notes?: string | null;
    role?: "attended" | "hosted";
  }
): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(updateEventPatchSchema, patch, "events.update-event");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  patch = parsed.value;
  // Read before and after so the interactions already written from this event can be brought
  // back in step — the note and date they carry are derived from exactly these fields.
  const before = await getEventForUser(userId, eventId);

  // A link pasted here goes through the same cleaning as one pasted into "Add event",
  // or editing would be a way to put a personal ticket token back into the database.
  let url = patch.url;
  if (typeof url === "string" && url.trim()) {
    const outcome = canonicalizeEventUrl(url);
    if (outcome.kind === "ok") url = outcome.candidates[0]!;
  }

  const asDate = (value: string | null | undefined) =>
    value === undefined ? undefined : optionalClientDate(value, "event time");

  await updateEventForUser(userId, eventId, {
    ...pickEventEdits(patch),
    ...(url === undefined ? {} : { url: url || null }),
    startsAt: asDate(patch.startsAt),
    endsAt: asDate(patch.endsAt),
  });
  await restampFromEvent(userId, eventId, before);
  revalidateEvents(eventId);
}

/**
 * What a resync would change, without changing it.
 *
 * Rate-limited on the same bucket as enrichment: it is the same outbound request to a
 * user-chosen address, and a preview that were free would make the bucket meaningless.
 */
export async function previewResync(
  eventId: string
): Promise<{ ok: true; changes: EventFieldChange[] } | { ok: false; error: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const event = await getEventForUser(userId, eventId);
  if (!event) return { ok: false, error: "That event no longer exists" };
  if (!event.url) return { ok: false, error: "This event has no link to refresh from" };

  try {
    await consumeBucket("eventEnrich", userId, RATE_LIMITS.eventEnrich);
  } catch (error) {
    if (isRateLimitedError(error)) {
      return { ok: false, error: "Too many lookups just now — try again in a few minutes" };
    }
    throw error;
  }

  try {
    const details = await fetchEventPage(event.url);
    return { ok: true, changes: diffEventAgainstPage(event, details) };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof EventPageError
          ? error.message
          : await actionFailure(error, "Couldn’t read that page — try again?", "events.preview-resync"),
    };
  }
}

/**
 * Apply the refresh.
 *
 * Fetches again rather than trusting values round-tripped through the client: this writes to
 * the database, and a preview's output arriving back from a browser is not evidence of what
 * the page says. The cost is a second request; the alternative is letting the client dictate
 * the contents of a row.
 */
export async function resyncEvent(eventId: string): Promise<{ ok: boolean; error?: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const event = await getEventForUser(userId, eventId);
  if (!event) return { ok: false, error: "That event no longer exists" };
  if (!event.url) return { ok: false, error: "This event has no link to refresh from" };

  try {
    await consumeBucket("eventEnrich", userId, RATE_LIMITS.eventEnrich);
  } catch (error) {
    if (isRateLimitedError(error)) {
      return { ok: false, error: "Too many lookups just now — try again in a few minutes" };
    }
    throw error;
  }

  const result = await enrichEvent(userId, eventId, event.url, { mode: "replace" });
  if (result.restamped > 0) revalidatePath("/contacts");
  revalidateEvents(eventId);
  return result;
}

/**
 * Re-derive this event's interactions after its details changed.
 *
 * Never allowed to fail the edit that triggered it: the user's change is already committed,
 * and a restamp failure means some notes are stale, not that the edit should be undone.
 */
async function restampFromEvent(
  userId: string,
  eventId: string,
  before: EventRecord | null
): Promise<void> {
  if (!before) return;
  try {
    const after = await getEventForUser(userId, eventId);
    if (!after) return;
    const touched = await restampEventInteractions(userId, before, after);
    if (touched > 0) revalidatePath("/contacts");
  } catch {
    // Deliberately swallowed — see above.
  }
}

export async function deleteEvent(eventId: string): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  // Before the delete, not after: the FK would null these anyway, but a discovery pass
  // running in the gap could otherwise re-create the event from the very keys we are about
  // to orphan — and it would come back with the same link, minutes later, looking like a bug.
  await tombstoneAliasesForEvent(userId, eventId).catch(() => {});
  await deleteEventForUser(userId, eventId);
  revalidateEvents();
}

/**
 * "Not mine" — hide an event discovery added.
 *
 * Hidden rather than deleted, because the user may have connected people from it already and
 * a mis-click must not take their work with it. The keys stay behind pointing at this row,
 * which is what stops the next sync of the same calendar adding it straight back.
 */
export async function dismissEvent(eventId: string): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await dismissEventForUser(userId, eventId);
  revalidateEvents(eventId);
}

export async function restoreEvent(eventId: string): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await restoreEventForUser(userId, eventId);
  revalidateEvents(eventId);
}

/** The dominant cover colour, sampled in the browser. Ignored once the user picks their own. */
export async function setEventThemeColor(
  eventId: string,
  color: string,
  source: "image" | "manual"
): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  if (!/^#[0-9a-f]{6}$/i.test(color)) return;
  const existing = await getEventForUser(userId, eventId);
  if (!existing) return;
  // A probe must never overwrite a colour the user chose, or the hero would flicker back
  // every time the hero image reloads.
  if (existing.themeLocked === 1 && source === "image") return;
  await updateEventForUser(userId, eventId, {
    themeColor: color.toLowerCase(),
    themeSource: source === "manual" ? "meta" : "image",
    themeLocked: source === "manual" ? 1 : 0,
  });
  revalidateEvents(eventId);
}

export async function importAttendeesFromText(
  eventId: string,
  text: string,
  kind: "paste" | "screenshot" = "paste"
): Promise<{ added: number; skipped: number; deduped: number }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseRosterText(text);
  await upsertEventAttendees(userId, eventId, parsed.attendees, kind);
  revalidateEvents(eventId);
  return { added: parsed.attendees.length, skipped: parsed.skipped, deduped: parsed.deduped };
}

export async function importAttendeesFromCsv(
  eventId: string,
  csv: string
): Promise<{ added: number; skipped: number; deduped: number }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseRosterCsv(csv);
  await upsertEventAttendees(userId, eventId, parsed.attendees, "csv");
  revalidateEvents(eventId);
  return { added: parsed.attendees.length, skipped: parsed.skipped, deduped: parsed.deduped };
}

export async function setSpokeTo(
  eventId: string,
  attendeeIds: string[],
  spokeTo: boolean
): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await setSpokeToForUser(userId, eventId, attendeeIds, spokeTo);
  revalidateEvents(eventId);
}

/**
 * Correct one attendee's details.
 *
 * Returns the failure rather than throwing it, because both failure modes are things the
 * user resolves in the dialog: nothing identifying left, or another row on this roster
 * already holding the new identity. See `updateAttendeeForUser` for why the second is a
 * refusal rather than a merge.
 */
export async function updateAttendee(
  eventId: string,
  attendeeId: string,
  patch: {
    fullName: string | null;
    email: string | null;
    company: string | null;
    title: string | null;
    linkedinUrl: string | null;
    xHandle: string | null;
    attendeeRole: AttendeeRole | null;
  }
): Promise<UpdateAttendeeResult> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseInput(updateAttendeePatchSchema, patch, "events.update-attendee");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  patch = parsed.value;
  const blank = (value: string | null) => {
    const text = value?.trim();
    return text ? text : null;
  };
  const result = await updateAttendeeForUser(userId, attendeeId, {
    fullName: blank(patch.fullName),
    email: blank(patch.email)?.toLowerCase() ?? null,
    company: blank(patch.company),
    title: blank(patch.title),
    linkedinUrl: blank(patch.linkedinUrl),
    xHandle: blank(patch.xHandle)?.replace(/^@/, "") ?? null,
    attendeeRole: patch.attendeeRole,
  });
  if (result.ok) revalidateEvents(eventId);
  return result;
}

/**
 * Remove one person from the roster.
 *
 * Leaves their contact and this event's interaction alone if they were connected — the
 * roster row is a guest-list entry, not the record of having met them.
 */
export async function deleteAttendee(eventId: string, attendeeId: string): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await deleteAttendeeForUser(userId, attendeeId);
  revalidateEvents(eventId);
}

/**
 * Who on this roster is already in your network.
 *
 * Built on `previewConnect` rather than a second, cheaper matcher on purpose. The badge this
 * feeds and the old connect preview had to agree at the same threshold against the same index,
 * and ingest still matches at that floor.
 *
 * Only unconnected rows are asked about: a row with a `contactId` is already known to be
 * linked, and asking would pay for a match we already have.
 */
export async function matchRosterToNetwork(eventId: string): Promise<ConnectPreviewRow[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const event = await getEventForUser(userId, eventId);
  if (!event) return [];
  const roster = await listRosterForUser(userId, eventId);
  const unlinked = roster.filter((r) => !r.contactId).map((r) => r.id);
  if (unlinked.length === 0) return [];
  return previewConnect(userId, event, unlinked);
}

export async function removeSpokenToConnection(
  eventId: string,
  attendeeId: string
): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  // Deliberately does not delete the contact — see the confirmation copy in the roster.
  await unlinkAttendeeForUser(userId, attendeeId);
  revalidateEvents(eventId);
  revalidatePath("/contacts");
}

// --- Who to talk to ------------------------------------------------------------------------

/**
 * The ranked shortlist for one event: a plan beforehand, a follow-up list afterwards.
 *
 * `aiAvailable` rides along so the card can hide a button that would only ever return "add a
 * key in Settings" — an offer the product cannot keep is worse than no offer.
 */
export async function getWhoToTalkTo(
  eventId: string
): Promise<(WhoToTalkTo & { aiAvailable: boolean }) | null> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const event = await getEventForUser(userId, eventId);
  if (!event) return null;
  const [result, aiAvailable] = await Promise.all([
    whoToTalkTo(userId, event, { limit: 5 }),
    userCanUseAi(userId).catch(() => false),
  ]);
  return { ...result, aiAvailable };
}

/**
 * One AI line about a person the SCORE already chose.
 *
 * On demand only, and never part of rendering: a 200-person roster would otherwise be 200
 * model calls against the user's own key, every time the page loads. It also never changes
 * the ranking — the order has to be stable and explainable without a model in the loop.
 *
 * What it is given is the roster row and the reasons already computed. Not the user's notes,
 * not their mail, not anything from `event_aliases`.
 */
export async function explainAttendee(
  eventId: string,
  attendeeId: string
): Promise<{ ok: boolean; why?: string; opener?: string; error?: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const ai = await getAiAccessStatus(userId);
  if (!ai.ready) {
    // The gate's own words: "add a key", "this month's included AI is used", "still clearing".
    return { ok: false, error: refusalCopyFor(ai.reason, ai.plan) };
  }

  try {
    await consumeBucket("eventWhy", userId, RATE_LIMITS.eventWhy);
  } catch (error) {
    if (isRateLimitedError(error)) {
      return { ok: false, error: "That's a lot of suggestions — try again in a bit." };
    }
    throw error;
  }

  const result = await explainAttendeeForUser(userId, eventId, attendeeId);
  if (result.ok) revalidateEvents(eventId);
  return result;
}

// --- Companies at an event ---------------------------------------------------------------

/** Who was there as an organisation, and who you already know at each. */
export async function getEventCompanies(eventId: string): Promise<EventCompanyRow[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return loadEventCompanyPanel(userId, eventId);
}

/**
 * Add the employer list from a career fair.
 *
 * Pasted rather than fetched: a fair's exhibitor list is a PDF, a slide, or a page behind a
 * university login as often as it is a web page, and the user already has it on screen.
 */
export async function importEventCompanies(
  eventId: string,
  text: string,
  role: "exhibitor" | "sponsor" | "host" | "employer" = "employer"
): Promise<{ added: number; skipped: number; deduped: number }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const parsed = parseCompanyList(text);
  const added = await upsertEventCompanies(
    userId,
    eventId,
    parsed.names.map((name) => ({ name, role, source: "paste" as const }))
  );
  revalidateEvents(eventId);
  return { added, skipped: parsed.skipped, deduped: parsed.deduped };
}

/** Wrong ones are hidden rather than deleted, so a bad paste is one click undone. */
export async function dismissEventCompanyRow(
  eventId: string,
  id: string
): Promise<void> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  await dismissEventCompany(userId, id);
  revalidateEvents(eventId);
}

/** Star a company from the event panel, where noticing it is most likely. */
export async function addTargetCompanyFromEvent(
  eventId: string,
  name: string,
  priority: 1 | 2 | 3 = 2
): Promise<{ ok: boolean; error?: string }> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const result = await addTargetCompany(userId, name, priority);
  revalidateEvents(eventId);
  return result;
}

// --- Provider connections -------------------------------------------------------------------

export async function getEventConnections(): Promise<{
  connections: EventConnectionSummary[];
  eventbriteConfigured: boolean;
  /**
   * A calendar calendar-discovery reads: Google with the calendar scope, or an Outlook or iCloud
   * calendar source.
   */
  calendarConnected: boolean;
}> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  const [connections, grant, sources, demo] = await Promise.all([
    listEventConnections(userId),
    findGmailGrant(userId),
    listCalendarSources(userId),
    isDemoWorkspace(userId),
  ]);
  return {
    // The gmail rows are the retired confirmation-email scan; nothing reads them any more.
    connections: connections.filter((c) => c.provider !== "gmail"),
    eventbriteConfigured: eventbriteOAuthConfig().configured,
    // The demo workspace stores no OAuth grant but reads as connected everywhere else.
    calendarConnected:
      demo || hasScope(grant?.scopes, GOOGLE_SCOPES.calendar) || sources.some((s) => s.provider !== "google"),
  };
}

/**
 * Store a Luma API key.
 *
 * Validated by making one real call before it is saved: a key that cannot list a calendar is
 * a key that will fail silently in a background sync three hours from now, and the user is
 * standing right here with the ability to fix it.
 */
export async function connectLuma(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  const userId = await requireSyncUser();
  await requireReleasedSurface(userId, SURFACE);
  const key = apiKey.trim();
  if (!key) return { ok: false, error: "Paste your Luma API key first" };

  try {
    await listCalendarEvents(key, null);
  } catch (error) {
    // Only a 401/403 means the key is wrong. A Luma outage or a network error used to get
    // the same "didn't accept that key" line, sending people to fix a key that was fine.
    if (!(error instanceof LumaAuthError)) {
      return { ok: false, error: await actionFailure(error, "Couldn’t reach Luma just now — try again", "events.connect-luma") };
    }
    return {
      ok: false,
      error: "Luma didn’t accept that key — it needs to be a calendar key from a Luma Plus account",
    };
  }

  await upsertEventConnection(userId, {
    provider: "luma",
    authKind: "api_key",
    secret: key,
    label: "Luma calendar",
  });
  revalidateEvents();
  return { ok: true };
}

/**
 * Store an Eventbrite Private Token (API Key).
 *
 * Validated by checking organization access before saving: an invalid token fails
 * immediately with clear guidance rather than silently failing later.
 */
export async function connectEventbriteKey(
  apiKey: string
): Promise<{ ok: boolean; error?: string }> {
  const userId = await requireSyncUser();
  await requireReleasedSurface(userId, SURFACE);
  const token = apiKey.trim();
  if (!token) return { ok: false, error: "Paste your Eventbrite token first" };

  try {
    const orgs = await listOrganizations(token);
    const org = orgs[0];
    if (!org) {
      return {
        ok: false,
        error: "That Eventbrite account has no organization to sync — create one on Eventbrite first",
      };
    }

    await upsertEventConnection(userId, {
      provider: "eventbrite",
      authKind: "api_key",
      secret: token,
      label: org.name || "Eventbrite",
      accountRef: org.id,
    });

    try {
      const events = await listOrganizationEvents(token, org.id, null);
      for (const ev of events.items) {
        const eventId = await upsertProviderEvent(userId, "eventbrite", ev);
        const attendees = await listEventAttendees(token, ev.providerEventId, null);
        await upsertProviderAttendees(userId, eventId, attendees.items, "eventbrite");
      }
    } catch {
      // Background sync will catch up if network is constrained
    }

    revalidateEvents();
    return { ok: true };
  } catch (error) {
    if (error instanceof EventbriteAuthError) {
      return {
        ok: false,
        error: "Eventbrite didn’t accept that token — check your private token and try again",
      };
    }
    return {
      ok: false,
      error: await actionFailure(
        error,
        "Couldn’t reach Eventbrite just now — try again",
        "events.connect-eventbrite"
      ),
    };
  }
}

/**
 * Connect a personal Luma or Partiful calendar feed.
 *
 * The most valuable connection in the feature and the cheapest to make: no OAuth app, no paid
 * plan, no scraping — the user pastes the "subscribe to my calendar" link their platform
 * already offers, and every event they register for from then on appears on its own.
 *
 * Validated by fetching it once before it is stored, for the same reason `connectLuma` makes
 * a live call: a link that does not resolve is a link that will fail silently in a background
 * job three hours from now, and the user is standing right here able to fix it.
 *
 * The URL is a secret — it lists everything its holder has registered for — so it is stored
 * encrypted and never echoed back with its query string intact.
 */
export async function connectEventFeed(
  provider: "luma_ics" | "partiful_ics",
  feedUrl: string
): Promise<{ ok: boolean; error?: string; found?: number }> {
  const userId = await requireSyncUser();
  await requireReleasedSurface(userId, SURFACE);
  const raw = feedUrl.trim();
  if (!raw) return { ok: false, error: "Paste your calendar link first" };

  // `webcal:` is what these platforms hand out for a one-click subscribe, and it is https
  // underneath. Rewriting it here means the user can paste exactly what they copied.
  const normalized = raw.replace(/^webcal:\/\//i, "https://");
  if (!/^https:\/\//i.test(normalized)) {
    return { ok: false, error: "That link needs to start with https:// or webcal://" };
  }

  try {
    // Fetching the feed IS the validation, and it is not wasted work: whatever it holds is
    // recorded now, so the user sees their events immediately rather than in fifteen minutes.
    const stats = await syncIcsFeed(userId, normalized, provider);
    await upsertEventConnection(userId, {
      provider,
      authKind: "ics",
      secret: normalized,
      label: provider === "luma_ics" ? "Luma calendar feed" : "Partiful calendar feed",
    });
    revalidateEvents();
    return { ok: true, found: stats.created + stats.attached };
  } catch (error) {
    if (error instanceof IcsFeedGoneError) return { ok: false, error: error.message };
    if (error instanceof EventPageError) {
      // `net-guard` and the fetcher both produce user-facing messages already.
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: await actionFailure(error, "That calendar link couldn’t be read — check it and try again?", "events.connect-feed", { provider }),
    };
  }
}

export async function startEventbriteOAuth(): Promise<{ url: string }> {
  const userId = await requireSyncUser();
  await requireReleasedSurface(userId, SURFACE);
  const config = eventbriteOAuthConfig();
  if (!config.configured) {
    throw new Error(
      "Eventbrite is not configured. Set EVENTBRITE_CLIENT_ID and EVENTBRITE_CLIENT_SECRET."
    );
  }
  const state = `${userId}:${crypto.randomUUID()}`;
  const jar = await cookies();
  jar.set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return { url: buildEventbriteAuthUrl(state) };
}

/** Read once and delete, so a state cannot be replayed. */
export async function consumeEventbriteOAuthState(state: string | null): Promise<string> {
  const jar = await cookies();
  const expected = jar.get(OAUTH_STATE_COOKIE)?.value;
  jar.delete(OAUTH_STATE_COOKIE);
  if (!state || !expected || state !== expected) throw new Error("Invalid OAuth state");
  const [userId] = state.split(":");
  if (!userId) throw new Error("Invalid OAuth state");
  return userId;
}

export async function disconnectEventProvider(
  provider: EventConnectionProvider,
  rawOpts: { alsoDelete?: boolean } = {}
): Promise<{ eventsDeleted: number }> {
  const parsed = parseInput(disconnectInputSchema, rawOpts, "events.disconnect-event-provider");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const userId = await requireSyncUser();
  await deleteEventConnection(userId, provider);
  await recordAccountAudit({ userId, action: "integration.disconnect", resourceType: provider });
  // Neither Luma nor Eventbrite offers an app-side revoke; what Orbit can do is not keep what
  // it synced, if the person asks (privacy audit F-12). Only for the two providers whose sync
  // creates events.
  const eventsDeleted =
    parsed.value.alsoDelete === true && (provider === "luma" || provider === "eventbrite")
      ? await deleteSyncedProviderEvents(userId, provider)
      : 0;
  revalidateEvents();
  return { eventsDeleted };
}

/**
 * Get personalized upcoming event recommendations relative to past event history.
 */
export async function getRecommendedEvents(): Promise<RecommendedEvent[]> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return getRecommendedUpcomingEvents(userId);
}

/**
 * Add a recommended event to the user's upcoming events.
 */
export async function addRecommendedEvent(
  rec: RecommendedEvent
): Promise<ActionResult<{ id: string; existing?: boolean }>> {
  return asActionResult(async () => {
    const userId = await requireUserForReleasedSurface(SURFACE);
    const parsed = parseInput(recommendedEventSchema, rec, "events.add-recommended-event");
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    rec = parsed.value;
    const found = await findOrCreateEventByLink(
      userId,
      {
        title: rec.title,
        startsAt: eventStart(rec.startsAt ? new Date(rec.startsAt) : null),
        endsAt: rec.endsAt ? new Date(rec.endsAt) : null,
        venue: rec.venue,
        city: rec.city,
        url: rec.url,
        description: rec.description,
        organizerName: rec.organizerName,
        attendanceMode: rec.attendanceMode,
        coverImageUrl: rec.coverImageUrl,
        themeColor: rec.themeColor,
        role: "attended",
        rsvpStatus: "going",
      },
      "page"
    );
    // A Radar find (the Recommended tab's ids are `radar_opportunities` rows) is now the person's.
    await markOpportunitySaved(userId, rec.id);

    revalidateEvents(found.id);
    return { id: found.id, existing: found.existing };
  });
}

/** Whether Radar is on and which city it searches: what the Recommended tab's empty state says. */
export async function getRecommendedEventsState(): Promise<RecommendedEventsStatus> {
  const userId = await requireUserForReleasedSurface(SURFACE);
  return getRecommendedEventsStatus(userId);
}

/** Hide a suggestion for good. It is a Radar find, so it leaves Radar's list as well. */
export async function dismissRecommendedEvent(id: string): Promise<ActionResult<{ dismissed: true }>> {
  return asActionResult(async () => {
    const userId = await requireUserForReleasedSurface(SURFACE);
    const result = await dismissRecommendedEventForUser(userId, id);
    if (!result.ok) throw new UserFacingError("That suggestion has already changed — refresh to see the latest");
    revalidateEvents();
    revalidatePath("/radar");
    return { dismissed: true as const };
  });
}

/** Undo for `dismissRecommendedEvent`. */
export async function restoreRecommendedEvent(id: string): Promise<ActionResult<{ restored: true }>> {
  return asActionResult(async () => {
    const userId = await requireUserForReleasedSurface(SURFACE);
    const result = await restoreRecommendedEventForUser(userId, id);
    if (!result.ok) throw new UserFacingError("Couldn’t bring that suggestion back — refresh to see the latest");
    revalidateEvents();
    revalidatePath("/radar");
    return { restored: true as const };
  });
}

/**
 * Save the user's notes on an event. They live on `events.notes` only: chat reads them through
 * `get_event_roster`. (They are not mirrored to `interactions`, whose rows belong to a contact.)
 */
export async function saveEventNotes(
  eventId: string,
  notes: string
): Promise<ActionResult<{ success: boolean; savedAt: string }>> {
  return asActionResult(async () => {
    const userId = await requireUserForReleasedSurface(SURFACE);
    await updateEventForUser(userId, eventId, { notes: notes.trim() || null });
    revalidateEvents(eventId);
    return { success: true, savedAt: new Date().toISOString() };
  });
}

/**
 * Automatically locate and update the LinkedIn profile for an individual attendee.
 */
export async function findAttendeeLinkedInAction(
  eventId: string,
  attendeeId: string
): Promise<ActionResult<{ linkedinUrl: string | null; source?: string }>> {
  return asActionResult(async () => {
    const userId = await requireUserForReleasedSurface(SURFACE);
    const result = await findAttendeeLinkedIn(userId, eventId, attendeeId);
    if (!result.ok) {
      throw new UserFacingError(result.error ?? "Couldn’t find a verified LinkedIn profile");
    }
    revalidateEvents(eventId);
    return { linkedinUrl: result.linkedinUrl, source: result.source };
  });
}

/**
 * Batch resolve LinkedIn profiles for all attendees missing one on this roster.
 */
export async function batchFindRosterLinkedInsAction(
  eventId: string
): Promise<ActionResult<{ found: number; total: number; urls: Record<string, string> }>> {
  return asActionResult(async () => {
    const userId = await requireUserForReleasedSurface(SURFACE);
    const result = await batchFindRosterLinkedIns(userId, eventId);
    revalidateEvents(eventId);
    return result;
  });
}

/**
 * Trigger an immediate sync for a connected event provider (Luma, Partiful, Eventbrite).
 */
export async function triggerProviderSync(
  provider: EventConnectionProvider
): Promise<ActionResult<{ count: number }>> {
  return asActionResult(async () => {
    const userId = await requireSyncUser();
    const db = await getDb();
    const [row] = await db
      .select({
        provider: eventProviderConnections.provider,
        accountRef: eventProviderConnections.accountRef,
        apiKeyEncrypted: eventProviderConnections.apiKeyEncrypted,
        accessTokenEncrypted: eventProviderConnections.accessTokenEncrypted,
      })
      .from(eventProviderConnections)
      .where(
        and(
          eq(eventProviderConnections.userId, userId),
          eq(eventProviderConnections.provider, provider)
        )
      )
      .limit(1);

    if (!row) {
      throw new UserFacingError(`${provider} is not connected`);
    }

    const secret = decryptOrNull(row.apiKeyEncrypted ?? row.accessTokenEncrypted);
    if (!secret) {
      throw new UserFacingError(`Connection credentials missing or expired`);
    }

    let found = 0;
    if (provider === "luma_ics" || provider === "partiful_ics") {
      const stats = await syncIcsFeed(userId, secret, provider);
      found = stats.created + stats.attached;
    } else if (provider === "luma") {
      const result = await listCalendarEvents(secret, null);
      found = result.items.length;
    } else if (provider === "eventbrite") {
      const orgs = await listOrganizations(secret);
      const orgId = row.accountRef ?? orgs[0]?.id;
      if (orgId) {
        const events = await listOrganizationEvents(secret, orgId, null);
        for (const ev of events.items) {
          const eventId = await upsertProviderEvent(userId, "eventbrite", ev);
          found++;
          const attendees = await listEventAttendees(secret, ev.providerEventId, null);
          await upsertProviderAttendees(userId, eventId, attendees.items, "eventbrite");
        }
      }
    }

    revalidateEvents();
    return { count: found };
  });
}

