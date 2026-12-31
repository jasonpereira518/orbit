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

import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  chatMessages,
  chatThreads,
  contacts,
  feedback,
  feedbackMessages,
  gmailConnections,
  outreachCampaigns,
  outreachMessages,
  outreachProspects,
  reminders,
  userSettings,
} from "../src/db/schema";
import { encrypt } from "../src/lib/crypto";
import { signOAuthState } from "../src/lib/connectors/oauth";
import { GOOGLE_SCOPES } from "../src/lib/google-scopes";
import { OPENROUTER_STATE_COOKIE, encodeState } from "../src/lib/openrouter-oauth";
import { assertDeliverable } from "../src/lib/net-guard";
import { setSurfaceComingSoon } from "../src/lib/surface-visibility";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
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
(nodeRequire("next/server") as { after: (fn: unknown) => void }).after = () => {};
(nodeRequire("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
(nodeRequire("next/headers") as { cookies: () => Promise<unknown> }).cookies = async () => {
  if (jar.broken) throw new Error("smoke refused");
  return { get: (name: string) => (jar.cookies.has(name) ? { value: jar.cookies.get(name) } : undefined), set: () => {}, delete: () => {} };
};

const chatActions = nodeRequire("../src/actions/chat-actions") as typeof import("../src/actions/chat-actions");
const { createChatThread, refineChatDraft } = nodeRequire("../src/actions/chat") as typeof import("../src/actions/chat");
const { rateContacts, refreshContactsFromLinkedIn } = nodeRequire("../src/actions/contacts") as typeof import("../src/actions/contacts");
const { checkDriveReadiness } = nodeRequire("../src/actions/drive") as typeof import("../src/actions/drive");
const { sendFeedbackMessage } = nodeRequire("../src/actions/feedback") as typeof import("../src/actions/feedback");
const { startGmailRecruiterScan } = nodeRequire("../src/actions/gmail") as typeof import("../src/actions/gmail");
const { bulkSendMailMergeAction, generateDueFollowUps } = nodeRequire("../src/actions/outreach") as typeof import("../src/actions/outreach");
const { refreshRadarNow, scanRadarOpportunitiesNow } = nodeRequire("../src/actions/radar") as typeof import("../src/actions/radar");
const { AiAccess } = nodeRequire("../src/lib/ai-access") as typeof import("../src/lib/ai-access");
const { addManualInterestListSignupsFromPaste } = nodeRequire("../src/lib/admin-interest-list") as typeof import("../src/lib/admin-interest-list");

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

/** Answers for the services, set per case. Anything else a case reaches is refused as offline. */
let service: ((url: string) => Response | null) | null = null;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const answer = service?.(url);
  if (answer) return answer;
  throw new TypeError("fetch failed");
}) as typeof fetch;
const providerDown = (url: string) => (/openai|googleapis/.test(url) ? Response.json({ error: { message: "Internal error" } }, { status: 500 }) : null);

type Case = {
  name: string;
  /** Tables taken away while the call runs. */
  away?: string[];
  /** Tables that refuse every change while the call runs. */
  refuse?: string[];
  service?: (url: string) => Response | null;
  /** Any other way to break it, and back. */
  broken?: () => () => void;
  call: () => Promise<unknown>;
  /** What the person reads, wherever the answer holds it. */
  words: string;
  /** ...and when the page has the words, not the answer: what it says. */
  read?: string;
  /** Where the saved error says it happened. Left out: nothing may be saved, and no code comes back. */
  place?: string;
  /** The saved error's own message, in part. */
  cause?: RegExp;
  /** The answer has no room for a code (an empty list, a screen of text, a redirect). */
  noCode?: true;
  /** Reported, and not saved: nobody reads words there, or somebody else's code asks again. */
  reportedOnly?: true;
  fixable?: true;
};

run(async () => {
  const t = checker();
  const db = await getDb();
  await ensureUserSettings(USER);
  for (const page of ["page.outreach", "page.radar", "page.recruiters", "page.chat"]) await setSurfaceComingSoon("smoke-admin", page, false);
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
    .values({ campaignId: campaign!.id, externalId: "p1", fullName: "Alan Turing", email: "alan@hut-eight.dev", status: "selected" })
    .returning();
  const [first] = await db.insert(outreachMessages).values({ prospectId: prospect!.id, channel: "email", subject: "Hello", body: "Hi Alan", status: "approved", stepIndex: 0 }).returning();
  await db.insert(outreachMessages).values({ prospectId: prospect!.id, channel: "email", body: "", status: "scheduled", stepIndex: 1, scheduledFor: new Date(Date.now() - 86_400_000) });

  const [report] = await db.insert(feedback).values({ userId: USER, kind: "freeform", text: "Search ignores accents" } as never).returning();
  await db.insert(feedbackMessages).values({ feedbackId: report!.id, author: "operator", body: "Looking", userId: "operator" } as never);
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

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
    {
      name: "a rewrite the AI provider broke on",
      service: providerDown,
      call: () => refineChatDraft("Hi Ada, coffee next week? Best, Grace", "shorter"),
      words: "Couldn’t rewrite that — your draft is unchanged",
      place: "action.chat.refine-draft",
    },
    {
      name: "rating a screen of contacts",
      refuse: ["contacts"],
      call: () => rateContacts([{ contactId: ada!.id, closeness: 80 }, { contactId: grace!.id, closeness: 60 }]),
      words: "",
      place: "action.contacts.rate",
      cause: /smoke refused/,
    },
    {
      name: "refreshing contacts from LinkedIn",
      refuse: ["contacts"],
      service: (url) =>
        /linkedin\.com\/in\//.test(url)
          ? new Response(
              `<html><head><meta property="og:title" content="Ada Lovelace - Analyst at Engines | LinkedIn" /><script type="application/ld+json">{"@context":"https://schema.org","@type":"Person","name":"Ada Lovelace","jobTitle":"Analyst","worksFor":{"@type":"Organization","name":"Engines"}}</script></head></html>`,
              { status: 200, headers: { "content-type": "text/html" } }
            )
          : null,
      call: () => refreshContactsFromLinkedIn([ada!.id, grace!.id]),
      words: "",
      place: "action.contacts.linkedin-refresh",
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
    {
      name: "due follow-ups the AI provider broke on",
      service: providerDown,
      call: () => generateDueFollowUps(campaign!.id),
      words: "",
      place: "action.outreach.follow-ups",
      noCode: true,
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
      call: () => addManualInterestListSignupsFromPaste({ paste: "Ada Lovelace\tada@analytical.test\nAlan Turing\talan@turing.test", eventLabel: "Smoke" }),
      words: "Couldn’t add that signup",
      place: "action.admin.add-interest-signups",
      noCode: true,
    },
  ];

  cases.push(
    {
      name: "opening a chat while the account can't be read",
      away: ["user_settings"],
      call: () => route("chat", "POST", { body: {} }),
      words: "Sign in to chat",
      place: "route.chat.gate",
    },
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
    },
    ...(
      [
        ["gmail", "gmail-callback", "reason=oauth_failed", "Couldn’t connect Google — try again?"],
        ["outlook", "outlook-callback", "reason=oauth_failed", "Couldn’t connect Microsoft — try again?"],
        ["events/eventbrite", "eventbrite-callback", "reason=oauth_failed", "Couldn’t connect Eventbrite — try again?"],
        ["granola", "granola-callback", "granola=error", "That didn’t connect. Try again."],
      ] as const
    ).map(([path, place, words, read]): Case => ({
      name: `coming back from ${path}`,
      call: callback(`${path}/callback`),
      words,
      read,
      place: `route.${place}`,
      noCode: true,
    })),
    {
      name: "coming back from Notion",
      service: (url) => (/notion/.test(url) ? new Response("no", { status: 500 }) : null),
      call: () =>
        route("notion/callback", "GET", {
          at: `/api/notion/callback?code=smoke&state=${encodeURIComponent(signOAuthState({ userId: USER, connectorId: "notion", returnTo: "/settings" }))}`,
        }),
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

  const kept: ErrorToSave[] = [];
  setErrorSaver((e) => kept.push(e));
  await db.execute(sql`create or replace function smoke_refuse() returns trigger as $$ begin raise exception 'smoke refused'; end $$ language plpgsql`);
  let logged = "";
  const quietly = async (call: () => Promise<unknown>) => {
    const real = { error: console.error, warn: console.warn };
    logged = "";
    console.error = console.warn = (line: unknown) => void (logged += `${String(line)}\n`);
    try {
      return { answer: await call() };
    } catch (thrown) {
      return { thrown };
    } finally {
      Object.assign(console, real);
    }
  };

  const only = process.argv[2];
  for (const c of cases) {
    if (only && !c.name.includes(only)) continue;
    for (const table of c.away ?? []) await db.execute(sql.raw(`alter table ${table} rename to ${table}_away`));
    for (const table of c.refuse ?? []) {
      await db.execute(sql.raw(`create trigger smoke_refuse_t before insert or update or delete on ${table} for each row execute function smoke_refuse()`));
    }
    service = c.service ?? null;
    const mend = c.broken?.();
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
    const seen = said + JSON.stringify({ thrown: String(got.thrown ?? ""), kept: kept.map((k) => [k.place, k.words, k.fixable, String(k.err).slice(0, 160)]) });
    const reads = got.thrown === undefined && said.includes(JSON.stringify(c.words).slice(1, -1));
    t.check(`${c.name}: reads as before`, reads, reads ? "" : seen);
    const words = c.read ?? c.words;
    if (c.reportedOnly) {
      const reported = kept.length === 0 && logged.includes(`[orbit:${c.place}]`);
      t.check("...and what broke is reported, not saved", reported, reported ? "" : seen + logged.slice(0, 300));
      continue;
    }
    const saved = c.place
      ? mine.length === 1 &&
        Boolean(mine[0]!.words) &&
        (!words || mine[0]!.words === words) &&
        mine[0]!.fixable === Boolean(c.fixable) &&
        (!c.cause || c.cause.test(`${mine[0]!.err} ${(mine[0]!.err as Error).cause ?? ""}`)) &&
        (c.noCode || said.includes(`"ref":"${mine[0]!.code}"`))
      : kept.length === 0 && !/"ref":"/.test(said);
    t.check(c.place ? "...and what broke is saved, under the code that came back" : "...and nothing is saved", saved, saved ? "" : seen);
  }

  {
    await db.execute(sql`alter table chat_threads rename to chat_threads_away`);
    const { thrown } = await quietly(() => createChatThread());
    await db.execute(sql`alter table chat_threads_away rename to chat_threads`);
    const cause = (thrown as Error | undefined)?.cause;
    t.check("a chat that couldn't start is thrown with what broke behind it", /chat_threads/.test(`${cause} ${(cause as Error | undefined)?.cause}`), String(thrown));
  }

  const typo = await quietly(() => assertDeliverable("https://nothing.invalid/hook"));
  t.check("a webhook address nobody answers for is said in words, not the resolver's", (typo.thrown as Error | undefined)?.message === "Host did not resolve", String(typo.thrown));

  setErrorSaver(null);
  t.done("silent failures");
});
