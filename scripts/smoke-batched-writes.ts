/**
 * Pins the set-based rewrites of per-row write loops (outreach search/drafts/follow-ups,
 * recruiter drafts, the dashboard follow-up generator and outreach-suggestion rebuild, and
 * the chat thread read): same rows and same fields as the loops they replaced, nothing
 * written outside the caller's account.
 *
 * Runs the real server actions as demo mode's `demo-user` (like smoke-outreach-guards),
 * against a throwaway PGlite, with the model stubbed at `fetch`.
 *
 * Run: npx tsx scripts/smoke-batched-writes.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import {
  aiSuggestions,
  chatMessages,
  chatThreads,
  contacts,
  interactions,
  outreachCampaigns,
  outreachMessages,
  outreachProspects,
  recruiterMessages,
  recruiters,
  reminders,
  userRecruiterLinks,
  userSettings,
} from "../src/db/schema";
import { encrypt } from "../src/lib/crypto";
import { ensureUserSettings } from "../src/lib/user-settings";
import { setSurfaceComingSoon } from "../src/lib/surface-visibility";
import {
  generateDueFollowUps as generateOutreachFollowUps,
  generateOutreachDrafts,
  searchProspects,
} from "../src/actions/outreach";
import { generateRecruiterDrafts, listRecruiterDrafts } from "../src/actions/recruiter-messages";
import { getChatThread } from "../src/actions/chat";
import { generateDueFollowUps, refreshOutreachSuggestions } from "../src/lib/reminders";
import { cleanCause } from "../src/lib/user-errors/clean";
import { setErrorSaver, type ErrorToSave } from "../src/lib/user-errors/hook";
import { mockFetch, route } from "./smoke/http-mock";

delete process.env.RESEND_API_KEY;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.APOLLO_API_KEY;
// The prospect search below runs against a stubbed Bright Data page: with no provider it now
// finds nobody (it used to invent a sample), and there would be nothing to upsert.
process.env.BRIGHTDATA_API_KEY = "smoke-brightdata-key";
delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

const USER = "demo-user";
const OTHER = "smoke-batched-other-tenant";
const REM_USER = "smoke-batched-reminders";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

/** `revalidatePath` throws outside a request, after the action's writes have landed. */
async function outsideRequest<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof Error && err.message.includes("static generation store")) return undefined;
    throw err;
  }
}

// ---- model stub: every prompt the model is sent, and a reply that names who it is for ----
const prompts: string[] = [];
const NAMES = ["Ada Draft", "Bea Draft", "Cy Draft", "Fay Follow", "Gus Follow", "Rita Recruiter", "Sam Recruiter", "Fail Recruiter"];
let keyRefused = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (keyRefused && /api\.openai\.com/.test(url)) {
    return Response.json({ error: { message: "Incorrect API key provided: sk-ada", type: "invalid_request_error", code: "invalid_api_key" } }, { status: 401 });
  }
  if (/api\.openai\.com/.test(url)) {
    const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : "");
    const text = typeof raw === "string" ? raw : "";
    prompts.push(text);
    const who = NAMES.find((n) => text.includes(n)) ?? "someone";
    const reply = who === "Fail Recruiter" ? { subject: "", body: "" } : { subject: `Subject for ${who}`, body: `Body for ${who}` };
    return Response.json({
      id: "c1", object: "chat.completion", created: 0, model: "gpt-4o-mini",
      choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(reply) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  }
  return realFetch(input, init);
}) as typeof fetch;

async function distinctCreatedAt(table: "outreach_prospects" | "recruiter_messages", where: SQL): Promise<number> {
  const db = await getDb();
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`SELECT count(DISTINCT created_at)::int AS n FROM ${sql.raw(table)} WHERE ${where}`)
  );
  return Number(rows[0]?.n ?? 0);
}

async function cleanup() {
  const db = await getDb();
  const users = [USER, OTHER, REM_USER];
  await db.delete(outreachCampaigns).where(inArray(outreachCampaigns.userId, users));
  await db.delete(recruiterMessages).where(inArray(recruiterMessages.userId, users));
  await db.delete(userRecruiterLinks).where(inArray(userRecruiterLinks.userId, users));
  await db.delete(recruiters).where(inArray(recruiters.createdByUserId, users));
  await db.delete(reminders).where(inArray(reminders.userId, users));
  await db.delete(aiSuggestions).where(inArray(aiSuggestions.userId, users));
  await db.delete(chatThreads).where(inArray(chatThreads.userId, users));
  await db.delete(contacts).where(inArray(contacts.userId, users));
  await db.delete(userSettings).where(inArray(userSettings.userId, users));
  // The suite shares one PGlite across smokes: put page.outreach back to its coming-soon
  // default so a later script (smoke-surface-visibility) does not inherit the release below.
  await setSurfaceComingSoon("smoke-outreach-admin", "page.outreach", true);
}

run(async () => {
  await cleanup();
  const db = await getDb();
  await ensureUserSettings(USER);
  // page.outreach ships coming soon and its actions now refuse; this PGlite is throwaway (smoke/_env).
  await setSurfaceComingSoon("smoke-outreach-admin", "page.outreach", false);
  await db
    .update(userSettings)
    .set({ aiProvider: "openai", aiModel: "gpt-4o-mini", openaiApiKeyEncrypted: encrypt("fake-openai") })
    .where(eq(userSettings.userId, USER));

  // ------------------------------------------------------------------ outreach search
  console.log("searchProspects: one multi-row upsert, re-runnable");
  const [campaign] = await db
    .insert(outreachCampaigns)
    .values({
      userId: USER,
      name: "Smoke batched",
      audienceQuery: "engineers at Acme",
      audienceFilters: {},
      status: "active",
      defaultChannel: "email",
      sequenceSteps: [{ delayDays: 3, intent: "Gentle nudge" }],
    })
    .returning();
  const serp = `<html><body>${["ada-search", "bea-search", "cy-search"]
    .map(
      (slug) =>
        `<div class="result results_links results_links_deep web-result "><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(
          `https://www.linkedin.com/in/${slug}`
        )}&amp;rut=smoke">LinkedIn</a><a class="result__snippet" href="#">Engineer at Acme · Location: Austin, Texas</a></div>`
    )
    .join("")}</body></html>`;
  const http = mockFetch([
    route("POST", "https://api.brightdata.com/request", () => new Response(serp, { status: 200, headers: { "content-type": "text/html" } })),
  ]);
  await outsideRequest(searchProspects(campaign.id));
  const firstSearch = await db.query.outreachProspects.findMany({ where: eq(outreachProspects.campaignId, campaign.id) });
  check("the search stored prospects", firstSearch.length > 0, String(firstSearch.length));
  check(
    "one row per externalId",
    new Set(firstSearch.map((p) => p.externalId)).size === firstSearch.length
  );
  // Compared in SQL: the per-row offset is a microsecond, below a JS Date's resolution.
  check(
    "each new row has its own created_at (search order survives the single statement)",
    (await distinctCreatedAt("outreach_prospects", sql`campaign_id = ${campaign.id}`)) === firstSearch.length
  );
  await outsideRequest(searchProspects(campaign.id));
  http.restore();
  const secondSearch = await db.query.outreachProspects.findMany({ where: eq(outreachProspects.campaignId, campaign.id) });
  check("a re-run upserts instead of duplicating", secondSearch.length === firstSearch.length, `${firstSearch.length} → ${secondSearch.length}`);
  check(
    "a re-run keeps every row's id and created_at",
    firstSearch.every((p) => {
      const again = secondSearch.find((q) => q.id === p.id);
      return again && again.createdAt.getTime() === p.createdAt.getTime();
    })
  );
  check(
    "a re-run refreshes the updated columns",
    secondSearch.every((p) => p.updatedAt.getTime() >= firstSearch.find((q) => q.id === p.id)!.updatedAt.getTime())
  );

  // ------------------------------------------------------------------ outreach drafts
  console.log("\ngenerateOutreachDrafts: existing step-0 rows updated in place, missing ones inserted");
  const [ada, bea, cy] = await db
    .insert(outreachProspects)
    .values(
      ["Ada Draft", "Bea Draft", "Cy Draft"].map((fullName, i) => ({
        campaignId: campaign.id,
        externalId: `smoke-draft-${i}`,
        fullName,
        title: "Engineer",
        company: "Acme",
        email: `p${i}@example.org`,
        status: "selected",
      }))
    )
    .returning();
  const parentId = "00000000-0000-4000-8000-000000000001";
  const scheduledFor = new Date("2026-01-02T03:04:05.000Z");
  const [adaExisting] = await db
    .insert(outreachMessages)
    .values({ prospectId: ada.id, channel: "email", subject: "old", body: "old body", status: "draft", stepIndex: 0, parentMessageId: parentId, scheduledFor })
    .returning();
  const [adaLinkedin] = await db
    .insert(outreachMessages)
    .values({ prospectId: ada.id, channel: "linkedin", body: "other channel", status: "draft", stepIndex: 0 })
    .returning();
  await outsideRequest(
    generateOutreachDrafts({ campaignId: campaign.id, prospectIds: [ada.id, bea.id, cy.id], channel: "email", excludeLowSignal: false })
  );
  const drafted = await db.query.outreachMessages.findMany({
    where: inArray(outreachMessages.prospectId, [ada.id, bea.id, cy.id]),
  });
  const emailStep0 = (id: string) => drafted.filter((m) => m.prospectId === id && m.channel === "email" && m.stepIndex === 0);
  const adaRows = emailStep0(ada.id);
  check("Ada still has exactly one step-0 email, the same row", adaRows.length === 1 && adaRows[0].id === adaExisting.id);
  check(
    "Ada's row got the new draft and status",
    adaRows[0]?.subject === "Subject for Ada Draft" && adaRows[0]?.body === "Body for Ada Draft" && adaRows[0]?.status === "generated",
    JSON.stringify(adaRows[0])
  );
  check(
    "Ada's parent and schedule are left as they were",
    adaRows[0]?.parentMessageId === parentId && adaRows[0]?.scheduledFor?.getTime() === scheduledFor.getTime()
  );
  check("Ada's updated_at moved", (adaRows[0]?.updatedAt.getTime() ?? 0) > adaExisting.updatedAt.getTime());
  const other = drafted.find((m) => m.id === adaLinkedin.id);
  check("a different channel's message is untouched", other?.body === "other channel" && other?.status === "draft");
  for (const [p, name] of [[bea, "Bea Draft"], [cy, "Cy Draft"]] as const) {
    const rows = emailStep0(p.id);
    check(
      `${name} got one new step-0 email with its own draft`,
      rows.length === 1 &&
        rows[0].body === `Body for ${name}` &&
        rows[0].subject === `Subject for ${name}` &&
        rows[0].status === "generated" &&
        rows[0].parentMessageId === null &&
        rows[0].scheduledFor === null,
      JSON.stringify(rows)
    );
  }

  // ------------------------------------------------------------------ outreach follow-ups
  console.log("\noutreach generateDueFollowUps: set-based reads, one skip UPDATE");
  const yesterday = new Date(Date.now() - 86_400_000);
  const [dan, eve, fay, gus] = await db
    .insert(outreachProspects)
    .values([
      { campaignId: campaign.id, externalId: "fu-dan", fullName: "Dan Interested", status: "interested" },
      { campaignId: campaign.id, externalId: "fu-eve", fullName: "Eve Replied", status: "selected" },
      { campaignId: campaign.id, externalId: "fu-fay", fullName: "Fay Follow", status: "selected", company: "Acme", title: "PM" },
      { campaignId: campaign.id, externalId: "fu-gus", fullName: "Gus Follow", status: "selected", company: "Acme", title: "PM" },
    ])
    .returning();
  await db.insert(outreachMessages).values({ prospectId: eve.id, channel: "email", body: "sent", status: "sent", stepIndex: 0, outcome: "replied" });
  const [fayParent] = await db
    .insert(outreachMessages)
    .values({ prospectId: fay.id, channel: "email", body: "PARENT-BODY-FAY", status: "sent", stepIndex: 0 })
    .returning();
  const scheduled = await db
    .insert(outreachMessages)
    .values([
      { prospectId: dan.id, channel: "email", body: "", status: "scheduled", stepIndex: 1, scheduledFor: yesterday },
      { prospectId: eve.id, channel: "email", body: "", status: "scheduled", stepIndex: 1, scheduledFor: yesterday },
      { prospectId: fay.id, channel: "email", body: "", status: "scheduled", stepIndex: 1, scheduledFor: yesterday, parentMessageId: fayParent.id },
      { prospectId: gus.id, channel: "email", body: "", status: "scheduled", stepIndex: 1, scheduledFor: yesterday },
      // Not due yet: must stay scheduled.
      { prospectId: gus.id, channel: "email", body: "", status: "scheduled", stepIndex: 2, scheduledFor: new Date(Date.now() + 86_400_000) },
    ])
    .returning();
  prompts.length = 0;
  const followUps = await outsideRequest(generateOutreachFollowUps(campaign.id));
  const after = await db.query.outreachMessages.findMany({ where: inArray(outreachMessages.id, scheduled.map((m) => m.id)) });
  const byProspect = (id: string, step = 1) => after.find((m) => m.prospectId === id && m.stepIndex === step)!;
  check("an interested prospect's follow-up is skipped", byProspect(dan.id).status === "skipped");
  check("a prospect with a recorded outcome is skipped", byProspect(eve.id).status === "skipped");
  check(
    "the others are generated with their own drafts",
    byProspect(fay.id).status === "generated" && byProspect(fay.id).body === "Body for Fay Follow" &&
      byProspect(gus.id).status === "generated" && byProspect(gus.id).body === "Body for Gus Follow",
    JSON.stringify([byProspect(fay.id), byProspect(gus.id)])
  );
  check("a message not yet due is left scheduled", byProspect(gus.id, 2).status === "scheduled");
  check("the parent's body reached the model as previousBody", prompts.some((p) => p.includes("Fay Follow") && p.includes("PARENT-BODY-FAY")));
  check("only the two generated follow-ups called the model", prompts.length === 2, String(prompts.length));
  if (followUps) check("the action reports two generated", followUps.generated === 2, JSON.stringify(followUps));

  // ------------------------------------------------------------------ recruiter drafts
  console.log("\ngenerateRecruiterDrafts: one multi-row insert, rows matched by recruiter");
  const recs = await db
    .insert(recruiters)
    .values(
      ["Rita Recruiter", "Sam Recruiter", "Fail Recruiter"].map((fullName) => ({
        fullName,
        nameNormalized: fullName.toLowerCase(),
        firm: "Search Co",
        createdByUserId: USER,
      }))
    )
    .returning();
  await db.insert(userRecruiterLinks).values(
    recs.map((r, i) => ({ userId: USER, recruiterId: r.id, aiSummary: `History with ${r.fullName}`, gmailThreadId: `thread-${i}` }))
  );
  await outsideRequest(generateRecruiterDrafts(recs.map((r) => r.id), "set_up_chat"));
  const recRows = await db.query.recruiterMessages.findMany({ where: eq(recruiterMessages.userId, USER) });
  check("one draft per recruiter whose model call succeeded", recRows.length === 2, String(recRows.length));
  for (const row of recRows) {
    const rec = recs.find((r) => r.id === row.recruiterId)!;
    const i = recs.indexOf(rec);
    check(
      `${rec.fullName}'s row carries ${rec.fullName}'s draft and thread`,
      row.body === `Body for ${rec.fullName}` && row.subject === `Subject for ${rec.fullName}` && row.gmailThreadId === `thread-${i}` && row.status === "draft" && row.intent === "set_up_chat",
      JSON.stringify(row)
    );
  }
  check("the failed draft wrote nothing", !recRows.some((r) => r.recruiterId === recs[2].id));
  const listed = await listRecruiterDrafts();
  check(
    "created_at is distinct per row, so the list order is stable",
    (await distinctCreatedAt("recruiter_messages", sql`user_id = ${USER}`)) === recRows.length && listed.length === recRows.length
  );

  const saved: ErrorToSave[] = [];
  setErrorSaver((e) => saved.push(e));
  const blank = await generateRecruiterDrafts([recs[2].id], "set_up_chat");
  check(
    "a draft that came back empty is a fault, with a code beside the words, and nothing they can fix",
    !blank.ok && !!blank.ref && saved.length === 1 && saved[0].code === blank.ref && !saved[0].fixable && saved[0].words === blank.error,
    JSON.stringify([blank, saved.map((e) => cleanCause(e.err))])
  );
  saved.length = 0;
  keyRefused = true;
  const refused = await generateRecruiterDrafts([recs[0].id], "set_up_chat");
  keyRefused = false;
  setErrorSaver(null);
  check(
    "a refused key is saved, with a code beside the words",
    !refused.ok && !!refused.ref && saved.length === 1 && saved[0].code === refused.ref && saved[0].fixable && saved[0].userId === USER && cleanCause(saved[0].err) === "Error: OpenAI 401 invalid_api_key invalid_request_error",
    JSON.stringify([refused, saved.map((e) => cleanCause(e.err))])
  );

  // ------------------------------------------------------------------ chat thread read
  console.log("\ngetChatThread: parallel reads, ownership unchanged");
  const [mine] = await db.insert(chatThreads).values({ userId: USER, title: "Mine" }).returning();
  const [theirs] = await db.insert(chatThreads).values({ userId: OTHER, title: "Theirs" }).returning();
  await db.insert(chatMessages).values([
    { threadId: mine.id, userId: USER, role: "user", content: "hello" },
    { threadId: theirs.id, userId: OTHER, role: "user", content: "secret" },
  ]);
  const own = await getChatThread(mine.id);
  check("my own thread loads with its messages", own?.thread.id === mine.id && own.messages.length === 1 && own.messages[0].content === "hello");
  const foreign = await getChatThread(theirs.id);
  check("someone else's thread reads as missing (null)", foreign === null);
  const missing = await getChatThread("00000000-0000-4000-8000-00000000abcd");
  check("a missing thread reads as null", missing === null);

  // ------------------------------------------------------------------ dashboard follow-ups
  console.log("\nreminders.generateDueFollowUps: existing reminders retitled in one UPDATE");
  const [c1, c2, c3] = await db
    .insert(contacts)
    .values([
      { userId: REM_USER, fullName: "Carla One", preferredName: "Carla", priorityLevel: 3 },
      { userId: REM_USER, fullName: "Dev Two", priorityLevel: 3 },
      { userId: REM_USER, fullName: "Hank Hand", preferredName: "Hank", priorityLevel: 3 },
    ])
    .returning();
  const [otherContact] = await db.insert(contacts).values({ userId: OTHER, fullName: "Not Yours", priorityLevel: 3 }).returning();
  // "Generate more" only picks people the user has met or talked with (`met-contact.ts`).
  await db.insert(interactions).values(
    [c1, c2, c3].map((c) => ({
      userId: REM_USER,
      contactId: c.id,
      interactionType: "meeting" as const,
      interactionDate: new Date(Date.now() - 200 * 86_400_000),
    }))
  );
  // `createdBy: "system"` — the rows this batched UPDATE is allowed to touch. It used to be
  // seeded `"user"`, which made this check assert the data loss `reminders.ts`'s guard
  // exists to prevent: a hand-written title rewritten and relabelled `system`. The batching
  // is what is under test here; who may be retitled is pinned below and in
  // `smoke-no-silent-data-loss.ts`.
  const [existingRem] = await db
    .insert(reminders)
    .values({ userId: REM_USER, contactId: c1.id, title: "old title", reminderType: "manual", createdBy: "system", status: "pending" })
    .returning();
  const [handWritten] = await db
    .insert(reminders)
    .values({
      userId: REM_USER,
      contactId: c3.id,
      title: "Send Hank the intro deck",
      reminderType: "manual",
      createdBy: "user",
      status: "pending",
    })
    .returning();
  const [foreignRem] = await db
    .insert(reminders)
    .values({ userId: OTHER, contactId: otherContact.id, title: "foreign", reminderType: "manual", createdBy: "user", status: "pending" })
    .returning();
  const before = Date.now();
  await generateDueFollowUps(REM_USER);
  const remRows = await db.query.reminders.findMany({ where: eq(reminders.userId, REM_USER), orderBy: [asc(reminders.createdAt)] });
  const retitled = remRows.find((r) => r.id === existingRem.id);
  check(
    "the existing reminder is updated in place",
    retitled?.title === "Follow up with Carla" &&
      retitled.reminderType === "generated" &&
      retitled.actionKind === "follow_up" &&
      retitled.createdBy === "system" &&
      (retitled.dueDate?.getTime() ?? 0) >= before - 1000,
    JSON.stringify(retitled)
  );
  check("no second reminder for that contact", remRows.filter((r) => r.contactId === c1.id).length === 1);
  check("the other contact gets a new one", remRows.some((r) => r.contactId === c2.id && r.title === "Follow up with Dev Two"));
  // The batched UPDATE sets title, due date, type, kind AND created_by on every row it
  // touches, so a user-authored row swept into it loses the evidence it was ever written by
  // a person. Skipped, not rewritten — and skipped without the loop then inserting a second
  // reminder for the same contact behind it.
  const handAfter = remRows.find((r) => r.id === handWritten.id);
  check(
    "a hand-written reminder is left exactly as the person wrote it",
    handAfter?.title === "Send Hank the intro deck" &&
      handAfter.createdBy === "user" &&
      handAfter.reminderType === "manual" &&
      handAfter.dueDate === null,
    JSON.stringify(handAfter)
  );
  check(
    "and skipping it does not leave a duplicate behind",
    remRows.filter((r) => r.contactId === c3.id).length === 1
  );
  const foreignAfter = await db.query.reminders.findFirst({ where: eq(reminders.id, foreignRem.id) });
  check("another account's reminder is untouched", foreignAfter?.title === "foreign" && foreignAfter.reminderType === "manual");

  // ------------------------------------------------------------------ outreach suggestions
  console.log("\nrefreshOutreachSuggestions: reads together, delete + insert atomically");
  const longAgo = new Date(Date.now() - 90 * 86_400_000);
  const [dormant] = await db
    .insert(contacts)
    .values({ userId: REM_USER, fullName: "Dora Dormant", priorityLevel: 3, lastInteractionAt: longAgo })
    .returning();
  await db.insert(interactions).values({
    userId: REM_USER,
    contactId: dormant.id,
    interactionType: "meeting",
    interactionDate: new Date(Date.now() - 200 * 86_400_000),
  });
  await db.insert(aiSuggestions).values([
    { userId: REM_USER, suggestionType: "dormant_high_value", title: "stale", status: "pending" },
    { userId: REM_USER, suggestionType: "job_posting_signal", title: "job signal", status: "pending" },
  ]);
  await refreshOutreachSuggestions(REM_USER);
  await refreshOutreachSuggestions(REM_USER);
  const sugg = await db.query.aiSuggestions.findMany({ where: eq(aiSuggestions.userId, REM_USER) });
  check("the stale auto suggestion was cleared", !sugg.some((s) => s.title === "stale"));
  check("a job signal is never cleared", sugg.some((s) => s.title === "job signal"));
  const dormantRows = sugg.filter(
    (s) => s.suggestionType === "dormant_high_value" && (s.relatedContactIds ?? []).includes(dormant.id)
  );
  check("the dormant contact has exactly one fresh suggestion after two refreshes", dormantRows.length === 1, JSON.stringify(sugg));

  await cleanup();
  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall batched-write checks passed");
});

