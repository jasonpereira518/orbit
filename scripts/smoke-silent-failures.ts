/**
 * What was a silent failure: a `catch` that answered with words, or with an empty result, and told
 * no one why.
 *
 * Each case breaks the thing underneath (a table, a service) and calls the real action, route or
 * library function. The person reads the same words as before, and the error behind them is saved
 * under the code that came back. The cases that are no fault (a thing that is gone, a check nobody
 * asked for) stay unsaved.
 *
 * Runs as demo mode's `demo-user`, on a throwaway PGlite, with every service stubbed at `fetch`.
 *
 * Run: npx tsx scripts/smoke-silent-failures.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getDb } from "../src/db";
import {
  aiResultCache,
  calendarEvents,
  calendarSources,
  capturePhotos,
  chatMessages,
  chatThreads,
  closenessCohorts,
  companies,
  connectorConnections,
  constellationVersions,
  contacts,
  errorEvents,
  eventAttendees,
  events,
  feedback,
  feedbackMessages,
  gmailConnections,
  interestListSignups,
  memoryChunks,
  noteBatches,
  outreachCampaigns,
  outreachMessages,
  outreachProspects,
  radarRuns,
  recommendations,
  recruiters,
  reminderLists,
  reminders,
  userErrors,
  userRecruiterLinks,
  userSettings,
} from "../src/db/schema";
import { encrypt } from "../src/lib/crypto";
import { signOAuthState } from "../src/lib/connectors/oauth";
import { GOOGLE_SCOPES } from "../src/lib/google-scopes";
import { OPENROUTER_STATE_COOKIE, encodeState } from "../src/lib/openrouter-oauth";
import { noteParseSchema } from "../src/lib/ai";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { assertDeliverable } from "../src/lib/net-guard";
import { setSurfaceComingSoon } from "../src/lib/surface-visibility";
import { DEFAULT_COMING_SOON_KEYS } from "../src/lib/surfaces";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { ReauthRequiredError, friendlyError } from "../src/lib/errors";
import { GoneError } from "../src/lib/report-error";
import { POLL_ERROR } from "../src/lib/waitlist-poll";
import { saveErrorRead, saveUserError } from "../src/lib/user-errors/save";
import { ensureUserSettings } from "../src/lib/user-settings";
import { checker } from "./smoke/check";

delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
delete process.env.BLOB_READ_WRITE_TOKEN;
process.env.GOOGLE_CLIENT_ID = "smoke-client";
process.env.GOOGLE_CLIENT_SECRET = "smoke-secret";
process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

const USER = "demo-user";
const nodeRequire = createRequire(__filename);
/** The request's cookies. Broken on demand: it is the first thing most sign-in callbacks read. */
const jar = { cookies: new Map<string, string>(), broken: false };
// Request-only Next APIs, shimmed so the actions and routes can run outside a request.
let afterwards: () => Promise<unknown> = async () => {};
(nodeRequire("next/server") as { after: (fn: typeof afterwards) => void }).after = (fn) => void (afterwards = fn);
(nodeRequire("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
(nodeRequire("next/headers") as { cookies: () => Promise<unknown> }).cookies = async () => {
  if (jar.broken) throw new Error("smoke refused");
  return { get: (name: string) => (jar.cookies.has(name) ? { value: jar.cookies.get(name) } : undefined), set: () => {}, delete: () => {} };
};

/** The part of a drawn page that was given `prop`. */
function partOf(node: ReactNode, prop: string): ReactElement<Record<string, unknown>> | undefined {
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  if (prop in node.props) return node;
  return Children.toArray(node.props.children as ReactNode).map((child) => partOf(child, prop)).find(Boolean);
}

// Node can't read a stylesheet, and nothing here looks at a class name.
nodeRequire.extensions[".css"] = (module) => { module.exports = {}; };

const chatActions = nodeRequire("../src/actions/chat-actions") as typeof import("../src/actions/chat-actions");
const { createChatThread, getEvidenceSnippet, refineChatDraft } = nodeRequire("../src/actions/chat") as typeof import("../src/actions/chat");
const { prepareChatContext } = nodeRequire("../src/lib/chat-context") as typeof import("../src/lib/chat-context");
const { factLane, filterLane, personLane } = nodeRequire("../src/lib/chat-lanes") as typeof import("../src/lib/chat-lanes");
const { getAttentionBrief, renderAttentionLite } = nodeRequire("../src/lib/chat-attention") as typeof import("../src/lib/chat-attention");
const { executorFor } = nodeRequire("../src/lib/tools/chat-executor") as typeof import("../src/lib/tools/chat-executor");
const { DAILY_BRIEFING_TOOL } = nodeRequire("../src/lib/voice/tools") as typeof import("../src/lib/voice/tools");
const { runChatAgent } = nodeRequire("../src/lib/chat-agent-loop") as typeof import("../src/lib/chat-agent-loop");
const { getMeetingContext } = nodeRequire("../src/lib/meeting-context") as typeof import("../src/lib/meeting-context");
const { discoverPeopleAdvanced } = nodeRequire("../src/lib/discovery") as typeof import("../src/lib/discovery");
const { NULL_STEPS } = nodeRequire("../src/lib/chat-steps") as typeof import("../src/lib/chat-steps");
const { searchMemories } = nodeRequire("../src/lib/memory-search") as typeof import("../src/lib/memory-search");
const { runCaptureParse } = nodeRequire("../src/lib/capture-parse") as typeof import("../src/lib/capture-parse");
const { attachmentPrefixFor, setAttachmentBlobClientForTests } = nodeRequire("../src/lib/email/attachments") as typeof import("../src/lib/email/attachments");
const { sendComposed } = nodeRequire("../src/lib/email/compose") as typeof import("../src/lib/email/compose");
const { gmailProvider } = nodeRequire("../src/lib/email/providers/gmail") as typeof import("../src/lib/email/providers/gmail");
const TwilioRequests = nodeRequire("twilio/lib/base/RequestClient") as { prototype: { request: () => Promise<unknown> } };
const { loadKnowledgeDossier } = nodeRequire("../src/lib/knowledge-dossier") as typeof import("../src/lib/knowledge-dossier");
const { loadKnowledgeTimeline } = nodeRequire("../src/lib/knowledge-timeline") as typeof import("../src/lib/knowledge-timeline");
const { generateTalkingPoints } = nodeRequire("../src/lib/meeting-talking-points") as typeof import("../src/lib/meeting-talking-points");
const { trackRadarOpportunityForUser } = nodeRequire("../src/lib/radar/plays") as typeof import("../src/lib/radar/plays");
const { rateContacts, refreshContactsFromLinkedIn } = nodeRequire("../src/actions/contacts") as typeof import("../src/actions/contacts");
const { checkDriveReadiness } = nodeRequire("../src/actions/drive") as typeof import("../src/actions/drive");
const { sendFeedbackMessage, unwrapFeedbackThanks } = nodeRequire("../src/actions/feedback") as typeof import("../src/actions/feedback");
const { startGmailRecruiterScan } = nodeRequire("../src/actions/gmail") as typeof import("../src/actions/gmail");
const { generateRecruiterDrafts } = nodeRequire("../src/actions/recruiter-messages") as typeof import("../src/actions/recruiter-messages");
const { confirmBulkCapture, ingestCaptureMedia, listCaptureHistory } = nodeRequire("../src/actions/capture") as typeof import("../src/actions/capture");
const { CaptureHistory } = nodeRequire("../src/components/capture/capture-history") as typeof import("../src/components/capture/capture-history");
const { DossierPane } = nodeRequire("../src/components/knowledge/dossier-pane") as typeof import("../src/components/knowledge/dossier-pane");
const { default: EventDetailPage } = nodeRequire("../src/app/(clerk)/(app)/(main)/events/[id]/page") as typeof import("../src/app/(clerk)/(app)/(main)/events/[id]/page");
const { default: ContactPage } = nodeRequire("../src/app/(clerk)/(app)/(main)/contacts/[id]/page") as typeof import("../src/app/(clerk)/(app)/(main)/contacts/[id]/page");
const { default: OutreachCampaignPage } = nodeRequire("../src/app/(clerk)/(app)/(main)/outreach/[id]/page") as typeof import("../src/app/(clerk)/(app)/(main)/outreach/[id]/page");
const { batchFindRosterLinkedInsAction, enrichEventFromUrl, findAttendeeLinkedInAction } = nodeRequire("../src/actions/events") as typeof import("../src/actions/events");
const { findContactWorkHistory } = nodeRequire("../src/actions/contact-profile") as typeof import("../src/actions/contact-profile");
const { saveContactFromExtension } = nodeRequire("../src/lib/extension/writes") as typeof import("../src/lib/extension/writes");
const { parseProfileFields } = nodeRequire("../src/lib/extension/parse-profile") as typeof import("../src/lib/extension/parse-profile");
const { generateOutreachDraftsBatch } = nodeRequire("../src/lib/outreach-drafts") as typeof import("../src/lib/outreach-drafts");
const { runCampaignDeepSearch } = nodeRequire("../src/lib/campaign-deep-search") as typeof import("../src/lib/campaign-deep-search");
const { rollBackApplied } = nodeRequire("../src/lib/chat-auto-apply") as typeof import("../src/lib/chat-auto-apply");
const { lookUpSelfForUser } = nodeRequire("../src/lib/about-you-server") as typeof import("../src/lib/about-you-server");
const { ORBIT_TOOLS } = nodeRequire("../src/lib/tools/definitions") as typeof import("../src/lib/tools/definitions");
const { bulkSendMailMergeAction, bulkSendOutreach, generateDueFollowUps, getOutreachSendQuotaAction, sendOutreachMessageAction, searchPeopleWithBrightDataAction, triggerCampaignBackgroundSearchAction } = nodeRequire("../src/actions/outreach") as typeof import("../src/actions/outreach");
const { fetchRadar, refreshRadarNow, scanRadarOpportunitiesNow } = nodeRequire("../src/actions/radar") as typeof import("../src/actions/radar");
const { AiAccess, forgetManagedAiPause, managedPoolState } = nodeRequire("../src/lib/ai-access") as typeof import("../src/lib/ai-access");
const { getEffectiveBrightDataConfig, searchPeopleWithBrightData } = nodeRequire("../src/lib/brightdata") as typeof import("../src/lib/brightdata");
const { releaseCheckFor } = nodeRequire("../src/lib/tools/released") as typeof import("../src/lib/tools/released");
const { addManualInterestListSignupsFromPaste } = nodeRequire("../src/lib/admin-interest-list") as typeof import("../src/lib/admin-interest-list");
const { default: AdminAccessPage } = nodeRequire("../src/app/(clerk)/(admin)/admin/access/invites/page") as typeof import("../src/app/(clerk)/(admin)/admin/access/invites/page");
const { submitContactMessageCore } = nodeRequire("../src/lib/contact-message-submit") as typeof import("../src/lib/contact-message-submit");
const { setStarsCore } = nodeRequire("../src/lib/waitlist-poll-votes") as typeof import("../src/lib/waitlist-poll-votes");
const { confirmCalendarInviteFromRecommendation } = nodeRequire("../src/lib/radar/invites") as typeof import("../src/lib/radar/invites");

type Handler = (req: Request, ctx: never) => Promise<Response>;
/** Calls a route as a page of Orbit's would. */
const route = async (path: string, method: "GET" | "POST", opts: { at?: string; body?: unknown; headers?: Record<string, string>; params?: Record<string, string> } = {}) => {
  const handler = (nodeRequire(`../src/app/api/${path}/route`) as Record<string, Handler>)[method]!;
  const request = new Request(`http://localhost:3000${opts.at ?? `/api/${path}`}`, {
    method,
    headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json", ...opts.headers },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  return handler(request, { params: Promise.resolve(opts.params ?? {}) } as never);
};
/** A sign-in come back from its provider, with the cookies this browser holds unreadable. */
const callback = (path: string) => async () => {
  jar.broken = true;
  try {
    return await route(path, "GET", { at: `/api/${path}?code=smoke&state=smoke` });
  } finally {
    jar.broken = false;
  }
};

const backFromNotion = () =>
  route("notion/callback", "GET", {
    at: `/api/notion/callback?code=smoke&state=${encodeURIComponent(signOAuthState({ userId: USER, connectorId: "notion", returnTo: "/settings" }))}`,
  });

/** Answers for the services, set per case. Anything else a case reaches is refused as offline. */
let service: ((url: string, body: string) => Response | null) | null = null;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const answer = service?.(url, typeof init?.body === "string" ? init.body : "");
  if (answer) return answer;
  throw new TypeError("fetch failed");
}) as typeof fetch;
const providerDown = (url: string) => (/openai|googleapis/.test(url) ? Response.json({ error: { message: "Internal error" } }, { status: 500 }) : null);
const keyRefused = () => Response.json({ error: { message: "Incorrect API key provided", code: "invalid_api_key" } }, { status: 401 });
/** Twilio's answers: to a number that replied STOP, and to any number while it is down. */
const stopped = { statusCode: 400, body: { code: 21610, message: "Attempt to send to unsubscribed recipient" } };
const twilioDown = { statusCode: 500, body: { code: 20500, message: "Twilio broke" } };

type Case = {
  name: string;
  /** Tables taken away while the call runs. */
  away?: string[];
  /** Tables that refuse every change while the call runs. */
  refuse?: string[];
  service?: (url: string, body: string) => Response | null;
  /** Any other way to break it, and back. */
  broken?: () => () => void;
  call: () => Promise<unknown>;
  /** What the person reads, wherever the answer holds it. A case has this, `has`, or both. */
  words?: string;
  /** What the answer holds, by name. */
  has?: Record<string, unknown>;
  /** ...and when the page has the words, not the answer: what it says. */
  read?: string;
  /** Where the saved error says it happened. Left out: nothing may be saved, and no code comes back. */
  place?: string;
  /** The saved error's own message, in part. */
  cause?: RegExp;
  /** The answer has no room for a code (an empty list, a screen of text, a redirect). */
  noCode?: true;
  /** Shown where no browser reports what was read, so the error itself says that it was. */
  seen?: true;
  /** Reported, and not saved: nobody reads words there, or somebody else's code asks again. */
  reportedOnly?: true;
  /** ...as this. A warning unless it says otherwise. */
  level?: "error";
  /** Whose the error is, when not this account's; null when nobody could be named there. */
  by?: string | null;
  /** What isn't there is no fault: nothing is logged either. */
  quiet?: true;
  fixable?: true;
  /** An earlier case reported from the same place, and a warning is logged once a minute. */
  aMinuteLater?: true;
};

run(async () => {
  const t = checker();
  const db = await getDb();
  await ensureUserSettings(USER);
  const pages = ["page.outreach", "page.radar", "page.recruiters", "page.chat", "page.events", "page.find", "page.knowledge"];
  for (const page of pages) await setSurfaceComingSoon("smoke-admin", page, false);
  await db
    .update(userSettings)
    .set({
      compedPlan: "orbit",
      compedAt: new Date(),
      radarEnabledAt: new Date(),
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      openaiApiKeyEncrypted: encrypt("fake-openai"),
    })
    .where(eq(userSettings.userId, USER));

  const [ada, grace] = await db
    .insert(contacts)
    .values([
      { userId: USER, fullName: "Ada Lovelace", linkedinUrl: "https://www.linkedin.com/in/ada-lovelace-smoke" },
      { userId: USER, fullName: "Grace Hopper", linkedinUrl: "https://www.linkedin.com/in/grace-hopper-smoke" },
    ])
    .returning();
  await db.insert(gmailConnections).values({
    userId: USER,
    emailAddress: "ada@example.com",
    scopes: Object.values(GOOGLE_SCOPES).join(" "),
    status: "active",
    accessTokenEncrypted: encrypt("access"),
    refreshTokenEncrypted: encrypt("refresh"),
    tokenExpiresAt: new Date(Date.now() - 3_600_000),
  });

  const [thread] = await db.insert(chatThreads).values({ userId: USER }).returning();
  let cards = 0;
  /** An answer with one card on it, in the state given. */
  const card = async (tool: string, input: Record<string, unknown>, more: Record<string, unknown> = {}) => {
    const id = `card-${++cards}`;
    const [row] = await db
      .insert(chatMessages)
      .values({
        threadId: thread!.id,
        userId: USER,
        role: "assistant",
        content: "Here you go",
        proposedActions: [{ id, kind: "write", status: "proposed", preview: "x", args: { tool, input }, ...more }] as never,
      })
      .returning();
    return [row!.id, id] as const;
  };
  const nowhere = "00000000-0000-4000-8000-00000000abcd";
  const [cited] = await db
    .insert(chatMessages)
    .values({
      threadId: thread!.id,
      userId: USER,
      role: "assistant",
      content: "She offered [e1]",
      evidence: {
        email_events: { kind: "email_event", sourceId: nowhere, contactId: null, date: null },
        interactions: { kind: "interaction", sourceId: nowhere, contactId: null, date: null },
      },
    })
    .returning();
  // A saved search with something in it that the scoring can't take.
  await db.insert(aiResultCache).values({
    userId: USER,
    operation: "brightdata.lookup",
    inputHash: createHash("sha256").update(JSON.stringify({ titles: [], seniorities: [], industries: [], locations: [], skills: [], company: "", query: "engines" })).digest("hex"),
    result: [{ id: "1", fullName: "Mary Jackson", linkedinUrl: 1 }] as never,
  });
  const reminderCard = await card("create_reminder", { title: "Renew the domain" });
  const goneCard = await card("create_reminder", { title: "Write to them", contactId: "00000000-0000-4000-8000-00000000abcd" });
  const undoCard = await card("create_reminder", {}, { status: "done", undo: { tool: "remove_created_meeting", input: { reminderId: "00000000-0000-4000-8000-00000000abcd" } } });
  const [meeting] = await db
    .insert(reminders)
    .values({ userId: USER, title: "Coffee", actionKind: "meet", dueDate: new Date(Date.now() + 86_400_000), status: "pending" } as never)
    .returning();
  const meetingCard = await card("create_meeting", {}, { status: "done", resultId: meeting!.id });

  const [campaign] = await db.insert(outreachCampaigns).values({ userId: USER, name: "Smoke", audienceQuery: "engineers", sequenceSteps: [] } as never).returning();
  const [prospect] = await db
    .insert(outreachProspects)
    .values({ campaignId: campaign!.id, externalId: "p1", fullName: "Alan Turing", email: "alan@hut-eight.internal", phone: "+15550100", status: "selected" })
    .returning();
  const [first] = await db.insert(outreachMessages).values({ prospectId: prospect!.id, channel: "email", subject: "Hello", body: "Hi Alan", status: "approved", stepIndex: 0 }).returning();
  const due = { channel: "email", body: "", status: "scheduled", stepIndex: 1, scheduledFor: new Date(Date.now() - 86_400_000) } as const;
  await db.insert(outreachMessages).values({ prospectId: prospect!.id, ...due });
  // Nowhere to write to: no address, no number.
  const [unreachable] = await db.insert(outreachProspects).values({ campaignId: campaign!.id, externalId: "p2", fullName: "Joan Clarke", status: "selected" }).returning();
  const messages = async (prospectId: string, channels: string[], more: Record<string, unknown> = {}) =>
    (await db.insert(outreachMessages).values(channels.map((channel) => ({ prospectId, channel, subject: "Hello", body: `Hi Alan, hi Joan (${channel})`, status: "approved", stepIndex: 0, ...more })) as never).returning()).map((row) => row.id);
  const errorsOf = (ids: string[], results: { messageId: string; error?: string }[]) => ids.map((id) => results.find((r) => r.messageId === id)?.error);
  const sendAll = async (ids: string[]) => {
    const sent = await bulkSendMailMergeAction({ campaignId: campaign!.id, messageIds: ids });
    return { ...sent, errors: errorsOf(ids, sent.results) };
  };
  /** One message for each way to fail, met in that order. `said` is each one's words, in the same order. */
  const failingWith = async (kind: "mail-merge" | "bulk-send", channel: "sms" | "email", ways: unknown[]) => {
    const left = [...ways];
    const twilio = { twilioAccountSidEncrypted: encrypt("AC-smoke"), twilioAuthTokenEncrypted: encrypt("smoke"), twilioFromNumber: "+15550199" };
    await db.update(userSettings).set(twilio).where(eq(userSettings.userId, USER));
    const { request } = TwilioRequests.prototype;
    const { send } = gmailProvider;
    TwilioRequests.prototype.request = async () => left.shift();
    gmailProvider.send = async () => {
      throw left.shift();
    };
    try {
      const input = { campaignId: campaign!.id, messageIds: await messages(prospect!.id, ways.map(() => channel)) };
      const sent = kind === "mail-merge" ? await bulkSendMailMergeAction(input) : await bulkSendOutreach({ ...input, ignoreWarnings: true });
      return { ...sent, said: sent.results?.map((r) => r.error) };
    } finally {
      TwilioRequests.prototype.request = request;
      gmailProvider.send = send;
      await db.update(userSettings).set({ twilioAccountSidEncrypted: null, twilioAuthTokenEncrypted: null, twilioFromNumber: null }).where(eq(userSettings.userId, USER));
    }
  };
  /** With a follow-up due to each of the two, Alan Turing's first. */
  const dueAgain = async (call: () => Promise<unknown>) => {
    await db.delete(outreachMessages).where(eq(outreachMessages.stepIndex, 1));
    await db.insert(outreachMessages).values([{ prospectId: prospect!.id, ...due }, { prospectId: unreachable!.id, ...due }]);
    return call().finally(() => db.delete(outreachMessages).where(eq(outreachMessages.prospectId, unreachable!.id)));
  };

  const [report] = await db.insert(feedback).values({ userId: USER, kind: "freeform", text: "Search ignores accents", thanksCredits: 50 } as never).returning();
  await db.insert(feedbackMessages).values({ feedbackId: report!.id, author: "operator", body: "Looking", userId: "operator" } as never);
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  const [recruiter] = await db.insert(recruiters).values({ fullName: "Rita Recruiter", nameNormalized: "rita recruiter", firm: "Search Co", createdByUserId: USER }).returning();
  await db.insert(userRecruiterLinks).values({ userId: USER, recruiterId: recruiter!.id });
  const [event] = await db.insert(events).values({ userId: USER, title: "Demo night" } as never).returning();
  const [guest] = await db.insert(eventAttendees).values({ userId: USER, eventId: event!.id, fullName: "Katherine Johnson", company: "Orbits Inc", identityKey: "katherine johnson" } as never).returning();
  await db.insert(eventAttendees).values({ userId: USER, eventId: event!.id, fullName: "Mary Jackson", company: "Orbits Inc", identityKey: "mary jackson" } as never);
  await db.insert(memoryChunks).values({ userId: USER, sourceKind: "interaction", sourceId: crypto.randomUUID(), contactId: ada!.id, contactIds: [ada!.id], content: "Ada offered to look at the turbines", contentHash: "turbines" });
  const [calendar] = await db.insert(calendarSources).values({ userId: USER, provider: "google", connectionId: crypto.randomUUID(), calendarId: "smoke" }).returning();
  const [visit] = await db
    .insert(calendarEvents)
    .values({
      userId: USER, sourceId: calendar!.id, providerEventId: "visit", icalUid: "visit@smoke", title: "Engines with Babbage",
      startAt: new Date(Date.now() + 7_200_000), endAt: new Date(Date.now() + 10_800_000),
    } as never)
    .returning();
  const page = {
    schemaVersion: 1,
    site: "linkedin",
    adapterVersion: "smoke",
    kind: "profile",
    url: "https://www.linkedin.com/in/hedy-lamarr-smoke",
    sourceUrl: "https://www.linkedin.com/in/hedy-lamarr-smoke",
    capturedAt: new Date().toISOString(),
    identity: { name: { value: "Hedy Lamarr" } },
    text: { blob: "Hedy Lamarr, inventor at Frequency Labs" },
    warnings: [],
  } as never;
  const tool = (name: string, args: Record<string, unknown>) => ORBIT_TOOLS.find((t) => t.name === name)!.run(USER, args as never, {} as never);
  const chatReply = (content: string) =>
    Response.json({
      id: "c1", object: "chat.completion", created: 0, model: "gpt-4o-mini",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });

  /** A picture with `name` after its last byte, so that each can be told from the others. */
  const photo = (name: string) => Buffer.concat([Buffer.from(PNG.split(",")[1]!, "base64"), Buffer.from(name)]).toString("base64");
  const findEveryone = async () => {
    const result = await batchFindRosterLinkedInsAction(event!.id);
    return result.ok ? result.value : result;
  };
  const drafts = (...names: string[]) =>
    generateOutreachDraftsBatch(USER, names.map((fullName) => ({ channel: "linkedin", tone: "professional", messageIntent: "Say hello", userGoals: [], prospect: { fullName } })) as never);
  /** Already on the waitlist, so adding them again is refused in plain words. */
  const WAITING = "joan@example.com";
  await db.insert(interestListSignups).values({ email: WAITING });

  /** The first change to a contact finds nobody there, which is no fault. The next ones meet what is. */
  const firstOneGone = () => {
    // `getDb` makes a new database object for each call: this is what they all come from.
    const every = Object.getPrototypeOf(Object.getPrototypeOf(db)) as typeof db;
    const update = every.update;
    const mend = () => void (every.update = update);
    every.update = function (this: typeof every, table: never) {
      if (table !== contacts) return update.call(this, table);
      mend();
      throw new GoneError("Contact not found");
    } as typeof update;
    return mend;
  };

  const cases: Case[] = [
    {
      name: "confirming a change in chat",
      refuse: ["reminders"],
      call: () => chatActions.commitProposedAction(...reminderCard),
      words: "Couldn’t do that — try again?",
      place: "action.chat.commit-action",
      cause: /smoke refused/,
    },
    {
      name: "...about somebody who is gone",
      call: () => chatActions.commitProposedAction(...goneCard),
      words: "Couldn’t do that — try again?",
    },
    {
      name: "undoing a change in chat",
      away: ["reminders"],
      call: () => chatActions.undoProposedAction(...undoCard),
      words: "Couldn’t undo that — try again?",
      place: "action.chat.undo-action",
    },
    {
      name: "adding a meeting to a calendar",
      service: providerDown,
      call: () => chatActions.addMeetingToCalendar(...meetingCard),
      words: "Couldn’t reach your calendar — try again?",
      place: "action.chat.add-to-calendar",
      cause: /500/,
    },
    ...(["email_events", "interactions"] as const).map((table): Case => ({
      name: `opening a source while ${table} can't be read`,
      away: [table],
      call: () => getEvidenceSnippet(cited!.id, table),
      words: "Couldn’t open that source — try again?",
      place: "action.chat.open-source",
      cause: new RegExp(table),
    })),
    {
      name: "opening a source that is gone",
      call: async () => JSON.stringify([await getEvidenceSnippet(cited!.id, "email_events"), await getEvidenceSnippet(cited!.id, "interactions")]) === '[{"found":false},{"found":false}]' ? "removed" : "something else",
      words: "removed",
      quiet: true,
    },
    {
      name: "people found, and not matched to your network",
      call: async () => ({ people: (await searchPeopleWithBrightData(USER, { query: "engines" })).candidates.map((person) => person.fullName) }),
      has: { people: ["Mary Jackson"] },
      place: "outreach.people-search.scores",
      reportedOnly: true,
    },
    {
      name: "your own people-search key when it can't be read",
      away: ["user_settings"],
      call: () => getEffectiveBrightDataConfig(USER),
      has: { isConfigured: false },
      place: "outreach.people-search.settings",
      reportedOnly: true,
    },
    {
      name: "chat's tools when nobody can tell what is released",
      away: ["user_settings"],
      call: async () => ({ radar: (await releaseCheckFor(USER))("page.radar") }),
      has: { radar: false },
      place: "tool.release-check",
      reportedOnly: true,
    },
    {
      name: "Orbit's AI when its switch can't be read",
      away: ["site_settings"],
      broken: () => {
        forgetManagedAiPause();
        return forgetManagedAiPause;
      },
      call: () => managedPoolState(),
      has: { paused: true, webSearchPaused: false },
      place: "ai.managed-pool",
      by: null,
      reportedOnly: true,
    },
    {
      name: "a gift of credits without the balance after it",
      away: ["credit_grants"],
      call: () => unwrapFeedbackThanks(report!.id),
      has: { credits: 50, balance: null },
      place: "action.feedback.unwrap-thanks",
      reportedOnly: true,
    },
    {
      name: "a link to a merged person that couldn't be followed",
      away: ["contact_merges"],
      call: () => ContactPage({ params: Promise.resolve({ id: "00000000-0000-4000-8000-00000000abcd" }) }).catch((err: Error) => err.message),
      words: "NEXT_HTTP_ERROR_FALLBACK;404",
      place: "page.contact.merged-into",
      reportedOnly: true,
    },
    ...([
      ["action_items", "list-open-action-items"],
      ["contact_opportunities", "list-opportunities-for-contact"],
      ["contact_briefs", "get-contact-brief"],
    ] as const).map(([table, read]): Case => ({
      name: `a person's page without ${table.replaceAll("_", " ")}`,
      away: [table],
      call: async () => isValidElement(await ContactPage({ params: Promise.resolve({ id: ada!.id }) })) && "a page",
      words: "a page",
      place: `page.contact.${read}`,
      reportedOnly: true,
    })),
    {
      name: "a rewrite the AI provider broke on",
      service: providerDown,
      call: () => refineChatDraft("Hi Ada, coffee next week? Best, Grace", "shorter"),
      words: "Couldn’t rewrite that — your draft is unchanged",
      place: "action.chat.refine-draft",
    },
    {
      name: "rating a screen of contacts, the first of them gone",
      refuse: ["contacts"],
      broken: firstOneGone,
      call: () => rateContacts([{ contactId: ada!.id, closeness: 80 }, { contactId: grace!.id, closeness: 60 }]),
      has: { updated: 0, failedContactIds: [ada!.id, grace!.id] },
      read: "Some ratings didn’t save — try again?",
      place: "action.contacts.rate",
      cause: /smoke refused/,
    },
    {
      name: "refreshing contacts from LinkedIn, the first of them gone",
      refuse: ["contacts"],
      broken: firstOneGone,
      service: (url) =>
        /linkedin\.com\/in\//.test(url)
          ? new Response(
              `<html><head><meta property="og:title" content="Ada Lovelace - Analyst at Engines | LinkedIn" /><script type="application/ld+json">{"@context":"https://schema.org","@type":"Person","name":"Ada Lovelace","jobTitle":"Analyst","worksFor":{"@type":"Organization","name":"Engines"}}</script></head></html>`,
              { status: 200, headers: { "content-type": "text/html" } }
            )
          : null,
      call: () => refreshContactsFromLinkedIn([ada!.id, grace!.id]),
      has: { refreshed: 0, failed: 2 },
      read: "Some contacts didn’t refresh — try again?",
      place: "action.contacts.linkedin-refresh",
      cause: /smoke refused/,
    },
    {
      name: "refreshing them while Apollo is down",
      service: (url) => (/apollo\.io/.test(url) ? Response.json({ error: "Internal error" }, { status: 500 }) : new Response("", { status: 404 })),
      call: async () => {
        await db.update(userSettings).set({ apolloApiKeyEncrypted: encrypt("fake-apollo") }).where(eq(userSettings.userId, USER));
        const { unmatched } = await refreshContactsFromLinkedIn([ada!.id, grace!.id]);
        await db.update(userSettings).set({ apolloApiKeyEncrypted: null }).where(eq(userSettings.userId, USER));
        return `${unmatched} unmatched`;
      },
      words: "2 unmatched",
      place: "action.contacts.linkedin-refresh.apollo",
      reportedOnly: true,
    },
    {
      name: "pressing Import from Drive with Google down",
      service: providerDown,
      call: () => checkDriveReadiness(true),
      words: "Couldn’t reach Google — try again in a moment",
      place: "action.drive.readiness",
    },
    {
      name: "...and only passing over the button",
      service: providerDown,
      call: () => checkDriveReadiness(),
      words: "Couldn’t reach Google — try again in a moment",
    },
    {
      name: "starting a recruiter scan with the AI gate broken",
      broken: () => {
        const open = AiAccess.open;
        AiAccess.open = async () => {
          throw new Error("smoke refused");
        };
        return () => void (AiAccess.open = open);
      },
      call: () => startGmailRecruiterScan(),
      words: "Add an AI API key in Settings before scanning — the scan uses it to identify recruiters and summarize your threads",
      place: "action.gmail.start-recruiter-scan",
    },
    {
      name: "a mail merge with the mailbox down",
      service: providerDown,
      call: () => bulkSendMailMergeAction({ campaignId: campaign!.id, messageIds: [first!.id] }),
      words: "That didn’t send — try again?",
      place: "action.outreach.mail-merge",
    },
    ...([
      ["a mail merge", sendAll],
      ["a bulk send", async (ids) => {
        const sent = await bulkSendOutreach({ campaignId: campaign!.id, messageIds: ids, ignoreWarnings: true });
        return sent.status === "sent" ? { ...sent, errors: errorsOf(ids, sent.results) } : sent;
      }],
    ] satisfies [string, (ids: string[]) => Promise<unknown>][]).map(([name, send]): Case => ({
      name: `${name} to somebody with no address, no number and no way to write on LinkedIn`,
      call: async () => send(await messages(unreachable!.id, ["email", "sms", "linkedin"])),
      has: {
        sent: 0,
        failed: 3,
        errors: [
          "Email address is required",
          "Phone number is required",
          "Direct LinkedIn send requires Browser Use automation — use the “Connect via LinkedIn (Browser Use)” option",
        ],
      },
    })),
    ...(["mail-merge", "bulk-send"] as const).flatMap((kind) => {
      const name = `a ${kind.replace("-", " ")}`;
      const place = `action.outreach.${kind}`;
      const STOP = "That number replied STOP, so Orbit can’t text it again";
      const LOST = "That didn’t send — try again?";
      const ended = new ReauthRequiredError("Gmail session expired — reconnect");
      const broke = new Error("Gmail broke");
      return [
        { name: `${name} to a number that replied STOP, then with Twilio down`, call: () => failingWith(kind, "sms", [stopped, twilioDown]), has: { failed: 2, said: [STOP, LOST] }, read: LOST, place, cause: /Twilio broke/ },
        { name: `${name} with Twilio down, then to a number that replied STOP`, call: () => failingWith(kind, "sms", [twilioDown, stopped]), has: { failed: 2, said: [LOST, STOP] }, read: LOST, place, cause: /Twilio broke/ },
        { name: `${name} to a number that replied STOP, and nothing else wrong`, call: () => failingWith(kind, "sms", [stopped]), has: { failed: 1, said: [STOP] }, read: STOP, place, cause: /21610/, fixable: true },
        { name: `${name} whose sign-in ended, then with the mailbox down`, call: () => failingWith(kind, "email", [ended, broke]), has: { failed: 2, said: [LOST, LOST] }, read: LOST, place, cause: /Gmail broke/ },
        { name: `${name} with the mailbox down, then a sign-in that ended`, call: () => failingWith(kind, "email", [broke, ended]), has: { failed: 2, said: [LOST, LOST] }, read: LOST, place, cause: /Gmail broke/ },
      ] satisfies Case[];
    }),
    {
      name: "one message to somebody with no address",
      call: async () => sendOutreachMessageAction((await messages(unreachable!.id, ["email"]))[0]!),
      has: { ok: false, error: "Email address is required" },
    },
    {
      name: "a mail merge past the day's limit",
      call: async () => {
        // Fifty is also what the Orbit plan sends in five hours, and that is checked first.
        await db.update(userSettings).set({ compedPlan: "max" }).where(eq(userSettings.userId, USER));
        const today = await messages(prospect!.id, Array(50).fill("email"), { status: "sent", sentAt: new Date() });
        return sendAll([first!.id]).finally(async () => {
          await db.delete(outreachMessages).where(inArray(outreachMessages.id, today));
          await db.update(userSettings).set({ compedPlan: "orbit" }).where(eq(userSettings.userId, USER));
        });
      },
      has: { sent: 0, failed: 1, errors: ["Daily send limit of 50 reached"] },
    },
    {
      name: "a mail merge with nothing set up to send from",
      call: async () => {
        await db.update(gmailConnections).set({ status: "needs_reauth" }).where(eq(gmailConnections.userId, USER));
        return sendAll([first!.id, ...(await messages(prospect!.id, ["sms"]))]).finally(() => db.update(gmailConnections).set({ status: "active" }).where(eq(gmailConnections.userId, USER)));
      },
      has: {
        sent: 0,
        failed: 2,
        errors: [
          "No sending account configured — connect Gmail, Outlook, or add a Resend key in Settings",
          "Twilio is not fully configured — add credentials in Settings",
        ],
      },
    },
    {
      name: "due follow-ups the AI provider broke on",
      service: providerDown,
      call: () => generateDueFollowUps(campaign!.id),
      has: { generated: 0 },
      read: "No follow-ups are due",
      place: "action.outreach.follow-ups",
      cause: /500/,
      noCode: true,
      seen: true,
    },
    {
      name: "due follow-ups with one missing",
      service: (url, body) => (!/openai/.test(url) ? null : body.includes("Joan Clarke") ? providerDown(url) : chatReply(JSON.stringify({ subject: "Hello again", body: "Hi Alan" }))),
      call: () => dueAgain(() => generateDueFollowUps(campaign!.id)),
      has: { generated: 1 },
      place: "action.outreach.follow-ups",
      reportedOnly: true,
      aMinuteLater: true,
    },
    {
      name: "scanning Radar for opportunities",
      away: ["user_goals"],
      call: () => scanRadarOpportunitiesNow(),
      words: "Couldn’t scan opportunities right now — try again soon",
      place: "action.radar.scan-opportunities",
    },
    {
      name: "updating Radar",
      away: ["recommendations"],
      call: () => refreshRadarNow(),
      words: "Couldn’t update Radar just now — try again in a minute",
      place: "action.radar.refresh",
    },
    {
      name: "a screenshot in a feedback conversation",
      refuse: ["feedback_screenshots"],
      call: () => sendFeedbackMessage(report!.id, "Here", [{ dataUrl: PNG }]),
      words: "Your message sent, but a screenshot didn’t — try attaching it again",
      place: "action.feedback.send-screenshots",
      cause: /smoke refused/,
    },
    {
      name: "adding pasted signups",
      refuse: ["interest_list_signups"],
      call: () => addManualInterestListSignupsFromPaste({ paste: "Ada Lovelace\tada@analytical.test\nAlan Turing\talan@turing.test", eventLabel: "Smoke", adminUserId: "smoke-admin" }),
      words: "Couldn’t add that signup",
      place: "action.admin.add-interest-signups",
      by: "smoke-admin",
      noCode: true,
      seen: true,
    },
    {
      name: "adding pasted signups, when the one that broke isn't the one the admin is told about",
      refuse: ["interest_list_signups"],
      call: () => addManualInterestListSignupsFromPaste({ paste: `Joan Clarke\t${WAITING}\nAlan Turing\talan@turing.test`, eventLabel: "Smoke", adminUserId: "smoke-admin" }),
      words: "Couldn’t add that signup",
      place: "action.admin.add-interest-signups",
      by: "smoke-admin",
      noCode: true,
    },
    {
      name: "the invitations Clerk couldn't list",
      broken: () => {
        process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = `pk_test_${Buffer.from("clerk.example.com$").toString("base64")}`;
        process.env.CLERK_SECRET_KEY = "sk_test_smoke";
        return () => {
          delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
          delete process.env.CLERK_SECRET_KEY;
        };
      },
      call: () => AdminAccessPage(),
      words: "Couldn’t load invitations from Clerk. Reload to try again.",
      place: "admin.access.invites",
      by: null,
      noCode: true,
      seen: true,
    },
    ...(
      [
        ["when nobody could count the messages", ["rate_limit_buckets"], undefined, "Something went wrong sending that. Please try again, or reach out via jasonpereira.live", "action.contact.limiter"],
        ["that Resend refused", [], async () => ({ error: { name: "validation_error", statusCode: 422 } }), "The message couldn't be delivered. Please try again, or reach out via jasonpereira.live", "action.contact.send"],
        ["that didn't reach Resend", [], async () => { throw new TypeError("fetch failed"); }, "Something went wrong sending that. Please try again, or reach out via jasonpereira.live", "action.contact.send"],
      ] as const
    ).map(([how, away, send, words, place]): Case => ({
      name: `a message from the contact page ${how}`,
      away: [...away],
      broken: () => {
        Object.assign(process.env, { RESEND_API_KEY: "re_smoke", CONTACT_INBOX_EMAIL: "inbox@example.com", CONTACT_FROM_EMAIL: "orbit@example.com" });
        return () => {
          for (const name of ["RESEND_API_KEY", "CONTACT_INBOX_EMAIL", "CONTACT_FROM_EMAIL"]) delete process.env[name];
        };
      },
      call: () =>
        submitContactMessageCore(
          { name: "Ada Lovelace", email: "ada@example.com", topic: "idea", message: "The engine weaves algebraic patterns.", website: "", elapsedMs: 9_000 },
          { ip: "203.0.113.7", send }
        ),
      words,
      place,
      by: null,
      seen: true,
    })),
    ...(
      [
        ["when nobody could count the votes", "rate_limit_buckets", "waitlist-poll.limiter"],
        ["that couldn't be kept", "waitlist_poll_votes", "waitlist-poll.stars"],
      ] as const
    ).map(([how, table, place]): Case => ({
      name: `a vote on the waitlist ${how}`,
      away: [table],
      call: () => setStarsCore({ allocation: {} }, { ip: "203.0.113.7" }),
      words: POLL_ERROR,
      place,
      by: null,
      noCode: true,
      seen: true,
    })),
    {
      name: "a meeting Radar couldn't put in the calendar",
      away: ["recommendations"],
      call: () => confirmCalendarInviteFromRecommendation(USER, "00000000-0000-4000-8000-00000000abcd"),
      words: "Couldn’t add that to your calendar — try again?",
      place: "confirmCalendarInviteFromRecommendation",
      noCode: true,
      seen: true,
    },
  ];

  cases.push(
    {
      name: "opening a chat while the account can't be read",
      away: ["user_settings"],
      call: () => route("chat", "POST", { body: {} }),
      words: "Sign in to chat",
      place: "route.chat.gate",
      by: null,
    },
    {
      name: "downloading everything while the account can't be read",
      away: ["user_settings"],
      call: () => route("export", "GET"),
      words: "Couldn’t build your export — try again?",
      place: "route.export.gate",
      by: null,
    },
    {
      name: "attaching a file while the account can't be read",
      away: ["user_settings"],
      broken: () => {
        process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_smoke";
        return () => void delete process.env.BLOB_READ_WRITE_TOKEN;
      },
      call: () => route("email/attachments/upload", "POST", { body: {} }),
      words: "null",
      read: "Didn’t upload",
      place: "route.email-attachment-upload.gate",
      by: null,
      noCode: true,
      seen: true,
    },
    ...(
      [
        ["looking yourself up", "onboarding/self-lookup", "POST", "Sign in to continue", "route.self-lookup.gate"],
        ["a meeting's live transcript", "capture/meetings/[id]/stream-token", "POST", "Sign in to record a meeting", "route.meeting-stream-token.gate"],
        ["dictating", "speech/token", "POST", "Sign in to dictate", "route.speech-token.gate"],
        ["downloading an imported file", "imports/files/[fileId]", "GET", "null", "route.import-file.gate"],
      ] as const
    ).map(([name, path, method, words, place]): Case => ({
      name: `${name} while the account can't be read`,
      away: ["user_settings"],
      call: () => route(path, method, { params: { id: "00000000-0000-4000-8000-00000000abcd", fileId: "00000000-0000-4000-8000-00000000abcd" } }),
      words,
      place,
      by: null,
      reportedOnly: true,
    })),
    {
      name: "...and a poll that meets the same",
      away: ["user_settings"],
      call: () => route("speech/usage", "POST", { body: {} }),
      words: "Sign in to dictate",
    },
    {
      name: "refreshing a brief",
      away: ["relationship_digests"],
      call: () => route("knowledge/refresh", "POST", { body: { contactId: ada!.id, force: true } }),
      words: "Not found",
      place: "route.knowledge-refresh",
      cause: /relationship_digests/,
    },
    {
      name: "...of somebody who is gone",
      call: () => route("knowledge/refresh", "POST", { body: { contactId: "00000000-0000-4000-8000-00000000abcd", force: true } }),
      words: "Not found",
    },
    {
      name: "looking yourself up",
      refuse: ["user_settings"],
      call: () =>
        route("onboarding/self-lookup", "POST", { body: { linkedinUrl: "https://www.linkedin.com/in/ada-lovelace-smoke" }, headers: { "x-orbit-research": "1" } }),
      words: "The lookup didn’t finish",
      place: "route.self-lookup",
      reportedOnly: true,
    },
    {
      name: "suggesting organizations",
      away: ["rate_limit_buckets"],
      call: () => route("orgs/suggest", "GET", { at: "/api/orgs/suggest?q=goo" }),
      words: "Suggestions aren’t available right now",
      place: "route.orgs-suggest",
      reportedOnly: true,
    },
    {
      name: "an import's progress",
      away: ["imports"],
      call: () => route("imports/[id]/status", "POST", { params: { id: "00000000-0000-4000-8000-00000000abcd" } }),
      words: "Couldn't read that import's progress",
      place: "route.import-status",
      by: null,
      reportedOnly: true,
    },
    {
      name: "coming back from OpenRouter",
      service: (url) => (/openrouter/.test(url) ? new Response("no", { status: 500 }) : null),
      call: () => {
        jar.cookies.set(OPENROUTER_STATE_COOKIE, encodeState({ userId: USER, verifier: "smoke", returnTo: "/settings" }));
        return route("openrouter/callback", "GET", { at: "/api/openrouter/callback?code=smoke" });
      },
      words: "reason=exchange_failed",
      place: "route.openrouter-callback",
      reportedOnly: true,
      level: "error",
    },
    {
      name: "coming back from OpenRouter with a code that ran out",
      service: (url) => (/openrouter/.test(url) ? new Response("no", { status: 400 }) : null),
      call: () => {
        jar.cookies.set(OPENROUTER_STATE_COOKIE, encodeState({ userId: USER, verifier: "smoke", returnTo: "/settings" }));
        return route("openrouter/callback", "GET", { at: "/api/openrouter/callback?code=smoke" });
      },
      words: "reason=exchange_failed",
      place: "route.openrouter-callback",
      reportedOnly: true,
    },
    ...(
      [
        // Each lands where a connect lands that nobody asked to go elsewhere: on Recruiters, which
        // says "Gmail", on Imports, which says nothing, on Events, and in Settings. There nothing is
        // said when there was an account before, and here nobody could look.
        ["gmail", "gmail-callback", "reason=oauth_failed", "Couldn’t connect Gmail — try again?", true],
        ["outlook", "outlook-callback", "reason=oauth_failed", "Couldn’t connect Microsoft — try again?", undefined],
        ["events/eventbrite", "eventbrite-callback", "reason=oauth_failed", "Couldn’t connect Eventbrite — try again?", true],
        ["granola", "granola-callback", "granola=error", "That didn’t connect. Try again.", undefined],
      ] as const
    ).map(([path, place, words, read, seen]): Case => ({
      name: `coming back from ${path}`,
      call: callback(`${path}/callback`),
      words,
      read,
      place: `route.${place}`,
      noCode: true,
      seen,
    })),
    {
      name: "coming back from Notion",
      service: (url) => (/notion/.test(url) ? new Response("no", { status: 500 }) : null),
      call: backFromNotion,
      words: "notion=error",
      read: "That didn’t connect. Try again.",
      place: "route.notion-callback",
      noCode: true,
      seen: true,
    },
    {
      name: "coming back from Notion, connected before, which Settings goes on to say",
      service: (url) => (/notion/.test(url) ? new Response("no", { status: 500 }) : null),
      call: async () => {
        await db.insert(connectorConnections).values({ userId: USER, connectorId: "notion", authKind: "oauth2", label: "Notion" });
        return backFromNotion().finally(() => db.delete(connectorConnections).where(eq(connectorConnections.userId, USER)));
      },
      words: "notion=error",
      read: "That didn’t connect. Try again.",
      place: "route.notion-callback",
      noCode: true,
    },
    {
      name: "coming back too late",
      call: () => route("gmail/callback", "GET", { at: "/api/gmail/callback?code=smoke&state=smoke" }),
      words: "reason=oauth_failed",
    }
  );

  cases.push(
    {
      name: "a photo the AI provider broke on",
      service: providerDown,
      call: () => ingestCaptureMedia({ files: [{ filename: "page.png", mimeType: "image/png", base64: PNG.split(",")[1]! }] }),
      words: "OpenAI couldn’t answer that — try again in a moment",
      place: "capture.photo-pages",
      cause: /500/,
    },
    {
      name: "three photos, one past the AI provider's rate limit and one it broke on",
      service: (url, body) =>
        !/openai/.test(url) ? null : body.includes(photo("two")) ? Response.json({ error: { message: "Rate limit reached" } }, { status: 429 }) : body.includes(photo("three")) ? providerDown(url) : chatReply(JSON.stringify({ text: "Met Ada" })),
      call: () => ingestCaptureMedia({ files: ["one", "two", "three"].map((name) => ({ filename: `${name}.png`, mimeType: "image/png", base64: photo(name) })) }),
      words: "photos:1/3",
      read: "Some pages could not be read",
      place: "capture.photo-pages",
      cause: /500/,
      noCode: true,
    },
    {
      // Whoever sends a file says what it is. In the cause that would be a new problem for each word.
      name: "a file of a type nobody has heard of",
      call: () => ingestCaptureMedia({ files: [{ filename: "notes.zzz", mimeType: "made/up", base64: photo("one") }] }),
      words: "Couldn’t read that file — try a different one?",
      place: "action.capture.ingest-capture-media",
      cause: /^Error: Unsupported file type\s*$/,
    },
    {
      name: "recruiter drafts the AI provider broke on",
      service: providerDown,
      call: () => generateRecruiterDrafts([recruiter!.id], "set_up_chat"),
      words: "None of the drafts came through — check your AI key in Settings",
      place: "action.recruiter-messages.drafts",
      cause: /500/,
    },
    {
      name: "an event's page Orbit couldn't keep",
      away: ["event_attendees"],
      service: () =>
        new Response(
          `<html><head><title>Demo night</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"Event","name":"Demo night","startDate":"2027-02-01T18:00:00Z","performer":[{"@type":"Person","name":"Katherine Johnson"}]}</script></head><body>Demo night</body></html>`,
          { headers: { "content-type": "text/html" } }
        ),
      call: () => enrichEventFromUrl(event!.id, "https://93.184.216.34/demo-night"),
      words: "Couldn’t read that event’s page",
      place: "events.enrich",
      cause: /event_attendees/,
    },
    {
      name: "finding a guest on LinkedIn",
      service: providerDown,
      call: () => findAttendeeLinkedInAction(event!.id, guest!.id),
      words: "Couldn’t find a verified LinkedIn profile",
      read: "LinkedIn profile not found",
      place: "events.linkedin-finder",
      cause: /500/,
    },
    {
      name: "finding every guest on LinkedIn, kept once and not once a guest",
      service: providerDown,
      call: findEveryone,
      has: { found: 0, total: 2 },
      read: "No additional LinkedIn profiles found",
      place: "events.linkedin-finder.batch",
      cause: /500/,
      noCode: true,
      seen: true,
    },
    {
      name: "finding every guest on LinkedIn, with the key refused for the first of them",
      service: (url, body) => (body.includes("Katherine Johnson") ? keyRefused() : providerDown(url)),
      call: findEveryone,
      has: { found: 0, total: 2 },
      read: "No additional LinkedIn profiles found",
      place: "events.linkedin-finder.batch",
      cause: /500/,
      noCode: true,
      seen: true,
    },
    {
      name: "searching the web for a work history",
      service: providerDown,
      call: () => findContactWorkHistory(ada!.id),
      words: "error",
      read: "Couldn’t search for their work history — try again?",
      place: "action.contacts.find-work-history",
      cause: /500/,
    },
    {
      name: "searching for people",
      service: providerDown,
      call: () => searchPeopleWithBrightDataAction({ query: "engineers in Chicago" }),
      words: "People search failed. Try again in a minute.",
      place: "outreach.people-search",
      cause: /500/,
    },
    {
      name: "a note the extension couldn't add",
      refuse: ["interactions"],
      call: () =>
        saveContactFromExtension(USER, {
          mode: "create",
          page,
          fields: { fullName: "Hedy Lamarr" },
          note: { rawNotes: "Met at the demo night" },
        } as never),
      words: "The contact was saved, but the note could not be added.",
      place: "extension.partial-save",
      cause: /smoke refused/,
      noCode: true,
    },
    {
      name: "a profile the extension couldn't read",
      service: providerDown,
      call: () => parseProfileFields(USER, page),
      words: "ai_error",
      place: "extension.parse-profile",
      reportedOnly: true,
    },
    {
      name: "an agent adding a contact",
      refuse: ["contacts"],
      call: () => tool("create_contact", { fullName: "Dorothy Vaughan" }),
      words: "Could not create contact.",
      place: "tool.create-contact",
      cause: /smoke refused/,
      noCode: true,
    },
    {
      name: "an agent scheduling a follow-up",
      refuse: ["reminders"],
      call: () => tool("schedule_follow_up", { contactId: ada!.id, days: 3 }),
      words: "No such contact.",
      place: "tool.schedule-follow-up",
      reportedOnly: true,
    },
    {
      name: "one draft missing from a batch",
      service: (url, body) => (!/openai/.test(url) ? null : body.includes("Lost Prospect") ? providerDown(url) : chatReply(JSON.stringify({ subject: "Hello", body: "Hi there" }))),
      call: async () => (await drafts("Found Prospect", "Lost Prospect")).map((draft) => (draft ? "written" : "missing")).join(),
      words: "written,missing",
      place: "outreach.drafts",
      reportedOnly: true,
    },
    {
      name: "one draft lost to a refused key and one to the AI provider",
      service: (url, body) =>
        !/openai/.test(url) ? null : body.includes("Refused Prospect") ? keyRefused() : body.includes("Lost Prospect") ? providerDown(url) : chatReply(JSON.stringify({ subject: "Hello", body: "Hi there" })),
      call: async () => (await drafts("Refused Prospect", "Found Prospect", "Lost Prospect")).map((draft) => (draft ? "written" : "missing")).join(),
      words: "missing,written,missing",
      place: "outreach.drafts",
      reportedOnly: true,
      aMinuteLater: true,
    },
    {
      name: "every draft lost, to a refused key and to the AI provider",
      service: (url, body) => (body.includes("Refused Prospect") ? keyRefused() : providerDown(url)),
      call: () => drafts("Refused Prospect", "Lost Prospect").catch((err: unknown) => friendlyError(err, "generic")),
      words: "OpenAI didn’t accept your API key — check it in Settings",
      place: "outreach.drafts",
      reportedOnly: true,
      aMinuteLater: true,
    },
    {
      name: "a change of a stopped answer that couldn't be undone",
      away: ["reminders"],
      call: async () => ({
        undone: await rollBackApplied(USER, [
          { id: "x", kind: "write", status: "done", preview: "x", autoApplied: true, args: { tool: "create_meeting", input: {} }, undo: { tool: "remove_created_meeting", input: { reminderId: meeting!.id } } },
        ] as never),
      }),
      has: { undone: 0 },
      place: "chat.roll-back",
      reportedOnly: true,
      level: "error",
    },
    {
      name: "looking yourself up while the AI is down",
      service: providerDown,
      call: async () => {
        await db.update(userSettings).set({ firstName: "Ada", lastName: "Lovelace" }).where(eq(userSettings.userId, USER));
        return lookUpSelfForUser(USER, "https://www.linkedin.com/in/ada-lovelace-smoke");
      },
      words: "unavailable",
      place: "onboarding.self-lookup",
      reportedOnly: true,
    },
    {
      name: "searching for people in the background",
      service: providerDown,
      call: async () => {
        await runCampaignDeepSearch(USER, campaign!.id);
        return (await db.query.outreachCampaigns.findFirst({ where: eq(outreachCampaigns.id, campaign!.id) }))?.backgroundJob;
      },
      words: "Deep search found nobody: People search failed. Try again in a minute.",
      place: "job.outreach.people-search",
      reportedOnly: true,
    },
    {
      name: "a campaign's search in the background",
      call: async () => {
        const started = await triggerCampaignBackgroundSearchAction(campaign!.id);
        await db.execute(sql`create trigger smoke_refuse_t before update on outreach_campaigns for each row execute function smoke_refuse()`);
        await afterwards().finally(() => db.execute(sql`drop trigger smoke_refuse_t on outreach_campaigns`));
        return started;
      },
      words: "Searching in the background. You can keep working.",
      place: "job.outreach.deep-search",
      reportedOnly: true,
    }
  );
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  cases.push(
    {
      name: "a guest list the event's page couldn't read",
      away: ["event_attendees"],
      call: async () => {
        await EventDetailPage(params(event!.id));
        await new Promise((done) => setTimeout(done, 200));
        return "drawn";
      },
      words: "drawn",
      read: "The guest list could not be loaded just now. Refresh to try again — nothing has been lost.",
      place: "page.event.get-roster",
      cause: /event_attendees/,
      noCode: true,
    },
    {
      name: "a history the capture page couldn't read",
      away: ["note_batches"],
      call: () => CaptureHistory({ userId: USER }),
      words: "null",
      place: "page.capture.list-capture-history",
      reportedOnly: true,
    },
    {
      name: "a person the knowledge page couldn't read",
      away: ["contacts"],
      call: () => DossierPane({ contactId: ada!.id }),
      words: "We couldn’t find that person",
      place: "page.knowledge.load-knowledge-dossier",
      reportedOnly: true,
    },
    {
      name: "a campaign that couldn't be read, on the page for one that isn't there",
      away: ["outreach_messages"],
      call: () => OutreachCampaignPage(params(campaign!.id)).catch((err: Error) => err.message),
      words: "NEXT_HTTP_ERROR_FALLBACK;404",
      place: "page.campaign",
      reportedOnly: true,
    },
    {
      name: "a campaign that isn't there",
      call: () => OutreachCampaignPage(params("11111111-1111-4111-8111-111111111111")).catch((err: Error) => err.message),
      words: "NEXT_HTTP_ERROR_FALLBACK;404",
      quiet: true,
    },
    {
      name: "a campaign's link mistyped",
      call: () => OutreachCampaignPage(params("not-an-id")).catch((err: Error) => err.message),
      words: "NEXT_HTTP_ERROR_FALLBACK;404",
      quiet: true,
    }
  );

  // What an answer was put together without: the person reads the rest as if it were all there.
  const parsed = { semanticQuery: "", filters: {}, expansionTerms: [], shape: "fact" as const };
  const upload = { pathname: `${attachmentPrefixFor(USER)}1/notes.pdf`, filename: "notes.pdf" };
  const sendWith = (refusal: Error) => async () => {
    await db.update(gmailConnections).set({ status: "active" }).where(eq(gmailConnections.userId, USER));
    setAttachmentBlobClientForTests({ head: async () => { throw refusal; } } as never);
    try {
      return await sendComposed(USER, { to: ["ada@example.com"], cc: [], bcc: [], subject: "Hello", body: "Hi", contactId: null, fromName: null, attachments: [upload] });
    } finally {
      setAttachmentBlobClientForTests(null);
    }
  };
  cases.push(
    {
      name: "an attachment the file storage couldn't look up",
      call: sendWith(new Error("Vercel Blob: This store does not exist")),
      words: "One of those files isn’t available — attach it again",
      place: "email.attachments",
      cause: /store does not exist/,
    },
    {
      name: "an attachment that is gone",
      call: sendWith(new Error("Vercel Blob: The requested blob does not exist")),
      words: "One of those files isn’t available — attach it again",
    },
    {
      name: "a page of the capture history without what is still being read",
      away: ["capture_jobs"],
      call: async () => {
        // With a saved note in the list, the page itself needs the table that is away.
        await db.delete(noteBatches).where(eq(noteBatches.userId, USER));
        return `${(await listCaptureHistory()).pending.length} pending`;
      },
      words: "0 pending",
      place: "capture.history-pending",
      reportedOnly: true,
    },
    {
      name: "a note read without its dates",
      service: (url, body) => (!/openai/.test(url) ? null : body.includes("You extract dated commitments") ? providerDown(url) : chatReply(JSON.stringify({ people: [{ name: "Joan Clarke", company: "Hut Eight" }] }))),
      call: async () => (await runCaptureParse(USER, "Met Joan Clarke of Hut Eight. Call her on Friday.", null, { goals: [], engines: { jev: null, llm: null } })).items.map((i) => i.parsed.name),
      words: "Joan Clarke",
      place: "capture.dates",
      reportedOnly: true,
    },
    {
      name: "a note saved without the photo it came from",
      away: ["capture_photos"],
      call: async () => {
        const saved = await confirmBulkCapture(
          [{ notes: "Met Joan Clarke", parsed: noteParseSchema.parse({ name: "Joan Clarke" }), mergeContactId: null, createReminder: false, relationshipScore: 3, closenessChosen: false, tagNames: [], followUpDays: 30, interactionDate: null, interactionType: "meeting" }],
          { sourceHash: hashSourceNote("Met Joan Clarke"), sourceText: "Met Joan Clarke", anchorIso: new Date().toISOString(), anchorBasis: "note", entryPoint: "capture", seedContactId: null, commitments: [], mentions: [], skipped: { relative: 0, unverifiable: 0, past: 0 }, photoIds: ["00000000-0000-4000-8000-00000000abcd"], sources: ["photos"], meeting: null } as never
        );
        return `${saved.created} saved`;
      },
      words: "1 saved",
      place: "action.capture.attach-photos",
      reportedOnly: true,
    },
    {
      name: "radar without its network numbers",
      away: ["companies"],
      call: async () => (await fetchRadar()).networkStats,
      words: "null",
      place: "action.radar.network-stats",
      reportedOnly: true,
    },
    {
      name: "outreach's mailboxes that couldn't be read",
      away: ["outlook_connections"],
      call: async () => ((await getOutreachSendQuotaAction()).providers.outlook.connected ? "connected" : "not connected"),
      words: "not connected",
      place: "action.outreach.outlook-identity",
      reportedOnly: true,
    },
    {
      name: "a radar card tracked without its follow-up",
      refuse: ["reminders"],
      call: async () => {
        const [suggestion] = await db
          .insert(recommendations)
          .values({
            userId: USER, contactId: grace!.id, kind: "warm_path", score: 70, bucket: "today",
            reasons: [{ code: "goal_fit", label: "Works on engines", points: 10 }],
            expiresAt: new Date(Date.now() + 86_400_000), inputsHash: "smoke",
          } as never)
          .returning();
        return trackRadarOpportunityForUser(USER, { source: "recommendation", id: suggestion!.id });
      },
      words: "Opportunity tracked",
      place: "radar.track.follow-up",
      reportedOnly: true,
    },
    {
      name: "talking points while the AI is down",
      service: providerDown,
      call: () =>
        generateTalkingPoints(USER, {
          event: { title: "Coffee", agenda: null }, people: [{ contactId: ada!.id, name: "Ada Lovelace", dueBefore: ["Send the deck"], fromNotes: [] }], lastTime: null, notInOrbit: [],
        } as never),
      words: "facts",
      place: "prep.talking-points",
      reportedOnly: true,
    },
    {
      name: "a person's history on the knowledge page",
      away: ["interactions"],
      call: async () => `${(await loadKnowledgeTimeline(USER, ada!.id)).items.length} moments`,
      words: "0 moments",
      place: "knowledge.timeline",
      reportedOnly: true,
    },
    {
      name: "a person's tags on the knowledge page",
      away: ["contact_tags"],
      call: async () => (await loadKnowledgeDossier(USER, ada!.id))?.contact.fullName,
      words: "Ada Lovelace",
      place: "knowledge.dossier.tags",
      reportedOnly: true,
    },
    {
      name: "notes the search couldn't read",
      away: ["memory_chunks"],
      call: () => searchMemories(USER, { query: "engines" }),
      words: "[]",
      place: "search.notes",
      reportedOnly: true,
    },
    {
      name: "a list chat couldn't read",
      away: ["contacts"],
      call: () => filterLane(USER, { ...parsed, shape: "list", filters: { companies: ["Engines"] } }, NULL_STEPS),
      words: "null",
      place: "chat.lane.list",
      reportedOnly: true,
    },
    {
      name: "a name chat couldn't look up",
      away: ["contacts"],
      call: () => personLane(USER, { ...parsed, shape: "person", person: "Ada" }, NULL_STEPS),
      words: "null",
      place: "chat.lane.person",
      reportedOnly: true,
    },
    {
      name: "meetings chat couldn't search",
      away: ["meeting_sessions"],
      call: async () => (await factLane(USER, "Who builds engines?", parsed, { embedding: null, person: null }, NULL_STEPS)).passages,
      words: "[]",
      place: "chat.lane.meetings",
      reportedOnly: true,
    },
    {
      name: "a lookup of chat's that broke",
      away: ["reminders"],
      call: () => executorFor(USER, [...ORBIT_TOOLS])({ id: "1", name: "list_reminders", args: {} } as never).catch(() => "the model hears of it"),
      words: "the model hears of it",
      place: "chat.tool.list_reminders",
      reportedOnly: true,
    },
    {
      name: "chat's overdue people without Radar's",
      away: ["recommendations"],
      call: async () => `${(await getAttentionBrief(USER, undefined, { radar: true })).suggestions.length} suggestions`,
      words: "0 suggestions",
      place: "chat.context.radar",
      reportedOnly: true,
    },
    {
      name: "a spoken briefing without the meetings",
      away: ["calendar_events"],
      call: () => DAILY_BRIEFING_TOOL.run(USER, { day: "2030-01-04" } as never, {} as never),
      words: "couldn't be read just now",
      place: "voice.daily-briefing.meetings",
      reportedOnly: true,
    },
    ...(
      [
        ["reminders", "reminders"],
        ["action_items", "commitments"],
        ["events", "events"],
        ["calendar_events", "calendar.ahead"],
      ] as const
    ).map(([table, read]) => ({
      name: `a chat answered without its ${read}`,
      away: [table],
      call: async () => (await prepareChatContext(USER, "Who builds engines?", {})).q,
      words: "Who builds engines?",
      place: `chat.context.${read}`,
      reportedOnly: true as const,
    })),
    ...(
      [
        ["chat_memories", "memories"],
        ["contact_career_moves", "moves"],
        ["contact_profiles", "profile"],
        ["reminders", "contact-reminders"],
        ["contact_briefs", "brief"],
        ["contact_opportunities", "ended-offers"],
      ] as const
    ).map(([table, read]) => ({
      name: `a chat about one person without their ${read}`,
      away: [table],
      call: async () => (await prepareChatContext(USER, "What about Ada?", { focusContactId: ada!.id })).q,
      words: "What about Ada?",
      place: `chat.context.${read}`,
      reportedOnly: true as const,
    })),
    {
      name: "a question about your calendar without it",
      away: ["calendar_events"],
      call: async () => (await prepareChatContext(USER, "What's on my calendar next week?", {})).q,
      words: "What's on my calendar next week?",
      place: "chat.context.calendar.asked",
      reportedOnly: true,
    },
    {
      name: "notes with an offer nobody could check",
      away: ["contact_opportunities"],
      call: async () => `${((await tool("search_notes", { query: "turbines", limit: 5 })) as unknown[]).length} note`,
      words: "1 note",
      place: "tool.search-notes.ended-offers",
      reportedOnly: true,
    },
    {
      name: "an answer whose lookups the AI provider cut short",
      call: async () => {
        let round = 0;
        const run = await runChatAgent({
          userId: USER,
          driver: {
            step: async (_signal, options) => {
              if (options?.noTools) return { text: "Here is what I found", calls: [] };
              if (round++) throw Object.assign(new Error("Overloaded"), { status: 529 });
              return { text: "", calls: [{ id: "1", name: "list_reminders", args: {} }] };
            },
            addResults: () => {},
            addUserText: () => {},
          },
          execute: async () => ({ ok: true, result: [] }),
          lookupDeadline: Date.now() + 60_000,
          answerDeadline: Date.now() + 60_000,
          signal: new AbortController().signal,
        });
        return run.stoppedBy;
      },
      words: "error",
      place: "chat.lookups",
      reportedOnly: true,
    },
    ...(
      [
        ["contact_experiences", "network", ["Katherine Johnson", "Mary Jackson"]],
        ["event_attendees", "rosters", []],
        ["user_settings", "known-people.own-profile", ["Katherine Johnson", "Mary Jackson"]],
      ] as const
    ).map(([table, read, people]) => ({
      name: `people to meet without the ${read}`,
      away: [table],
      call: async () => ({ people: (await discoverPeopleAdvanced(USER)).map((person) => person.fullName) }),
      has: { people },
      place: `outreach.discovery.${read}`,
      reportedOnly: true as const,
    })),
    {
      name: "a meeting's prep without its event",
      away: ["event_aliases"],
      call: async () => (await getMeetingContext(USER, { eventId: visit!.id }, new Date()))?.event.title,
      words: "Engines with Babbage",
      place: "prep.linked-event",
      reportedOnly: true,
    }
  );

  const kept: ErrorToSave[] = [];
  setErrorSaver((e) => kept.push(e));
  await db.execute(sql`create or replace function smoke_refuse() returns trigger as $$ begin raise exception 'smoke refused'; end $$ language plpgsql`);
  let logged = "";
  const quietly = async (call: () => Promise<unknown>) => {
    const real = { error: console.error, warn: console.warn };
    logged = "";
    console.error = (line: unknown) => void (logged += `error ${String(line)}\n`);
    console.warn = (line: unknown) => void (logged += `warning ${String(line)}\n`);
    try {
      return { answer: await call() };
    } catch (thrown) {
      return { thrown };
    } finally {
      Object.assign(console, real);
    }
  };

  let clock = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + clock;
  const only = process.argv[2];
  for (const c of cases) {
    if (only && !c.name.includes(only)) continue;
    for (const table of c.away ?? []) await db.execute(sql.raw(`alter table ${table} rename to ${table}_away`));
    for (const table of c.refuse ?? []) {
      await db.execute(sql.raw(`create trigger smoke_refuse_t before insert or update or delete on ${table} for each row execute function smoke_refuse()`));
    }
    service = c.service ?? null;
    const mend = c.broken?.();
    if (c.aMinuteLater) clock += 61_000;
    kept.length = 0;
    const got = await quietly(c.call);
    service = null;
    mend?.();
    for (const table of c.refuse ?? []) await db.execute(sql.raw(`drop trigger smoke_refuse_t on ${table}`));
    for (const table of c.away ?? []) await db.execute(sql.raw(`alter table ${table}_away rename to ${table}`));

    const answer = got.answer;
    const said =
      answer instanceof Response ? (answer.headers.get("location") ?? JSON.stringify(await answer.json().catch(() => null))) : JSON.stringify(answer ?? null);
    const mine = kept.filter((k) => !c.place || k.place === c.place);
    const seen = said + JSON.stringify({ thrown: String(got.thrown ?? ""), kept: kept.map((k) => [k.place, k.userId, k.words, k.fixable, k.seen, String(k.err).slice(0, 160)]) });
    const holds = Object.entries(c.has ?? {}).every(([name, value]) => JSON.stringify((answer as Record<string, unknown> | null)?.[name]) === JSON.stringify(value));
    const reads = got.thrown === undefined && Boolean(c.words || c.has) && holds && (!c.words || said.includes(JSON.stringify(c.words).slice(1, -1)));
    t.check(`${c.name}: reads as before`, reads, reads ? "" : seen);
    const words = c.read ?? c.words;
    if (c.quiet) {
      t.check("...and no word of it anywhere", !logged && kept.length === 0, logged.slice(0, 300));
      continue;
    }
    if (c.reportedOnly) {
      const line = logged.split("\n").find((l) => l.startsWith(`${c.level ?? "warning"} [orbit:${c.place}]`)) ?? "";
      const reported = kept.length === 0 && line !== "" && line.includes(` user=${USER}`) === (c.by === undefined);
      t.check("...and what broke is reported, not saved", reported, reported ? "" : seen + logged.slice(0, 300));
      continue;
    }
    const saved = c.place
      ? mine.length === 1 &&
        kept.length === 1 &&
        Boolean(words) &&
        mine[0]!.words === words &&
        mine[0]!.fixable === Boolean(c.fixable) &&
        mine[0]!.seen === c.seen &&
        mine[0]!.userId === (c.by === undefined ? USER : c.by) &&
        (!c.cause || c.cause.test(`${mine[0]!.err} ${(mine[0]!.err as Error).cause ?? ""}`)) &&
        (c.noCode || said.includes(`"ref":"${mine[0]!.code}"`))
      : kept.length === 0 && !/"ref":"/.test(said);
    t.check(c.place ? "...and what broke is saved, under the code that came back" : "...and nothing is saved", saved, saved ? "" : seen);
  }

  // Seven messages, one cause. A row keeps five codes, so the code that comes back must be one of them.
  for (const [name, send] of [["a mail merge", sendAll], ["a bulk send", (ids: string[]) => bulkSendOutreach({ campaignId: campaign!.id, messageIds: ids, ignoreWarnings: true })]] as const) {
    if (only && !name.includes(only)) continue;
    const ids = [...(await messages(unreachable!.id, ["email"])), ...(await messages(prospect!.id, Array(7).fill("email")))];
    const saves: Promise<void>[] = [];
    setErrorSaver((e) => void saves.push(saveUserError(e)));
    service = providerDown;
    const { answer, thrown } = await quietly(() => send(ids));
    service = null;
    await Promise.all(saves);
    const { ref, failed } = (answer ?? {}) as { ref?: string; failed?: number };
    const [row] = await db.select().from(userErrors).where(sql`${ref ?? ""} = any(${userErrors.codes})`);
    const found = failed === 8 && row?.userId === USER && row.count === 1 && row.words === "That didn’t send — try again?";
    t.check(`${name} that breaks for everyone is saved once, and its code finds it`, found, found ? "" : JSON.stringify({ ref, failed, row, saves: saves.length, thrown: String(thrown) }));
  }

  const guestList = "a guest list that can't be read, twice";
  if (!only || guestList.includes(only)) {
    const saves: Promise<void>[] = [];
    setErrorSaver((e) => void saves.push(saveUserError(e)));
    await db.execute(sql`alter table event_attendees rename to event_attendees_away`);
    const drawn: ReactElement<{ code?: string }>[] = [];
    await quietly(async () => {
      for (let i = 0; i < 2; i++) {
        const page = await EventDetailPage({ params: Promise.resolve({ id: event!.id }) });
        const list = partOf(page, "matchesPromise")!;
        drawn.push(await (list.type as (props: unknown) => Promise<ReactElement<{ code?: string }>>)(list.props));
      }
    });
    await db.execute(sql`alter table event_attendees_away rename to event_attendees`);
    await Promise.all(saves);
    const rows = () => db.select().from(userErrors).where(eq(userErrors.place, "page.event.get-roster"));
    const before = await rows();
    const once = before.length === 1 && before[0]!.userId === USER && before[0]!.count === 2;
    t.check(`${guestList}, is one row for whoever opened it`, once, once ? "" : JSON.stringify(before));
    const code = drawn[1]!.props.code ?? "";
    const html = renderToStaticMarkup(drawn[1]);
    t.check("...the page says so, and keeps the code to itself", code.length === 8 && html.includes("The guest list could not be loaded just now") && !html.includes(code), `${code} ${html}`);
    // What the browser posts once it has drawn the sentence.
    await saveErrorRead({ code, words: before[0]?.words ?? "", page: `/events/${event!.id}`, userId: USER });
    const after = await rows();
    const read = after.length === 1 && !before[0]?.seen && after[0]!.seen;
    t.check("...and is marked as read under that code, in the same row", read, read ? "" : JSON.stringify(after));
  }

  {
    await db.execute(sql`alter table chat_threads rename to chat_threads_away`);
    const { thrown } = await quietly(() => createChatThread());
    await db.execute(sql`alter table chat_threads_away rename to chat_threads`);
    const cause = (thrown as Error | undefined)?.cause;
    t.check("a chat that couldn't start is thrown with what broke behind it", /chat_threads/.test(`${cause} ${(cause as Error | undefined)?.cause}`), String(thrown));
  }

  {
    await db.execute(sql`alter table contacts rename to contacts_away`);
    const { answer } = await quietly(() => renderAttentionLite(USER));
    await db.execute(sql`alter table contacts_away rename to contacts`);
    t.check("chat isn't told that nobody is overdue when nobody could look", answer === undefined, String(answer));
  }

  const typo = await quietly(() => assertDeliverable("https://nothing.invalid/hook"));
  t.check("a webhook address nobody answers for is said in words, not the resolver's", (typo.thrown as Error | undefined)?.message === "Host did not resolve", String(typo.thrown));
  const resolver = (typo.thrown as Error | undefined)?.cause as NodeJS.ErrnoException | undefined;
  t.check("...with the resolver's behind them, which says whether the name is wrong or the resolver is", resolver?.code === "ENOTFOUND", String(resolver));

  setErrorSaver(null);
  // The next smoke of a batch reads the same database.
  for (const page of pages) await setSurfaceComingSoon("smoke-admin", page, DEFAULT_COMING_SOON_KEYS.has(page));
  await db.delete(recruiters).where(eq(recruiters.createdByUserId, USER));
  await db.delete(interestListSignups).where(eq(interestListSignups.email, WAITING));
  for (const table of [
    aiResultCache, calendarEvents, calendarSources, capturePhotos, noteBatches, memoryChunks, contacts, companies, closenessCohorts, constellationVersions,
    gmailConnections, chatThreads, reminders, reminderLists, radarRuns, events, outreachCampaigns, userRecruiterLinks, feedback, errorEvents, userErrors, userSettings,
  ]) {
    await db.delete(table).where(eq(table.userId, USER));
  }
  t.done("silent failures");
});
