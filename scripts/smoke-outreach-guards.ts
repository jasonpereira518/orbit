/**
 * Pins the guards that stop Orbit emailing people who do not exist (audit A7).
 *
 * Without an Apollo key, `searchPeople` invents sample prospects. They used to get the
 * model-guessed REAL company domain (alex.chen@capitalone.com), were stored pre-selected,
 * and nothing on the send paths looked at `enrichment.demo`. Runs the real server actions
 * as demo mode's `demo-user`, like smoke-follow-up-actions.
 *
 * The Bright Data search that replaced it had the same habits: with no provider it invented a
 * "Lead VP Candidate", and the campaign deep search guessed `first.last@company.com`, marked
 * the row selected, and fed an invented company headline into the drafts. Both now store only
 * what a provider returned (Bright Data is stubbed here with `smoke/http-mock`).
 *
 * Run: npx tsx scripts/smoke-outreach-guards.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { aiResultCache, outreachCampaigns, outreachMessages, outreachProspects, userSettings } from "../src/db/schema";
import { mockFetch, route, status } from "./smoke/http-mock";
import { runCampaignDeepSearch } from "../src/lib/campaign-deep-search";
import { ensureUserSettings } from "../src/lib/user-settings";
import { isSurfaceHiddenError, setSurfaceComingSoon } from "../src/lib/surface-visibility";
import {
  DEMO_PROSPECT_SEND_MESSAGE,
  PLACEHOLDER_ADDRESS_SEND_MESSAGE,
  isPlaceholderAddress,
  prospectSearchStatus,
} from "../src/lib/outreach-quality";
import { sendOutreachMessage, getOutreachSendConfig } from "../src/lib/outreach-send";
import { bulkSendOutreach, markMessageAction, previewBulkSendQuality, searchProspects, sendOutreachMessageAction } from "../src/actions/outreach";
import { ALREADY_SENT_MESSAGE } from "../src/lib/outreach-quality";
import { isDeliveredMessage } from "../src/lib/outreach-metrics";
import type { AudienceFilters } from "../src/db/schema";

// FIRST, so no run of this script — including the failing one — can reach a real inbox:
// with no key anywhere, a send that slips past a guard fails on "not configured".
delete process.env.RESEND_API_KEY;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.APOLLO_API_KEY; // forces the demo prospect search
delete process.env.BRIGHTDATA_API_KEY; // no provider: a search must store nobody
delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

const USER = "demo-user";
const OTHER = "smoke-outreach-other-tenant";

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

async function cleanup() {
  const db = await getDb();
  // Prospects and messages cascade from the campaign.
  await db.delete(outreachCampaigns).where(inArray(outreachCampaigns.userId, [USER, OTHER]));
  await db.delete(userSettings).where(inArray(userSettings.userId, [USER, OTHER]));
  // Bright Data results are cached by search, so a stub's answer from an earlier run would make
  // the no-provider search below find people.
  await db
    .delete(aiResultCache)
    .where(and(eq(aiResultCache.userId, USER), eq(aiResultCache.operation, "brightdata.lookup")));
  // The suite shares one PGlite across smokes: put page.outreach back to its coming-soon
  // default so a later script (smoke-surface-visibility) does not inherit the release below.
  await setSurfaceComingSoon("smoke-outreach-admin", "page.outreach", true);
}

/** A DuckDuckGo results page, as Bright Data's unlocker returns it, listing LinkedIn profiles. */
function serpHtml(people: Array<{ slug: string; snippet: string }>) {
  const blocks = people.map(
    (p) =>
      `<div class="result results_links results_links_deep web-result "><div class="links_main result__body">` +
      `<h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(
        `https://www.linkedin.com/in/${p.slug}`
      )}&amp;rut=smoke">LinkedIn profile</a></h2><a class="result__snippet" href="#">${p.snippet}</a></div></div>`
  );
  return `<html><head><title>results</title></head><body>${blocks.join("")}</body></html>`;
}

async function seedCampaign(userId: string, name: string, filters: AudienceFilters) {
  const db = await getDb();
  const [campaign] = await db
    .insert(outreachCampaigns)
    .values({ userId, name, audienceQuery: "recruiters at Capital One", audienceFilters: filters, status: "active" })
    .returning();
  return campaign;
}

async function seedProspectWithMessage(
  campaignId: string,
  p: { externalId: string; fullName: string; email: string; status: string; enrichment: Record<string, unknown>; subject?: string; body?: string }
) {
  const db = await getDb();
  const first = p.fullName.split(" ")[0];
  const [prospect] = await db
    .insert(outreachProspects)
    .values({ campaignId, externalId: p.externalId, fullName: p.fullName, email: p.email, status: p.status, enrichment: p.enrichment })
    .returning();
  const [message] = await db
    .insert(outreachMessages)
    .values({
      prospectId: prospect.id,
      channel: "email",
      subject: p.subject ?? `Quick question, ${first}`,
      body: p.body ?? `Hi ${first}, I saw your work on the platform team and wanted to ask how you hire for it.`,
      status: "generated",
    })
    .returning();
  return { prospect, message };
}

run(async () => {
  await cleanup();
  await ensureUserSettings(USER);
  console.log("A coming-soon Outreach refuses its actions, even for an admin without the preview cookie");
  const closed = await sendOutreachMessageAction("00000000-0000-0000-0000-000000000000").then(
    () => null, (err: unknown) => err);
  check("send refuses while page.outreach is coming soon", isSurfaceHiddenError(closed), String(closed));
  // page.outreach ships coming soon and its actions now refuse; this PGlite is throwaway (smoke/_env).
  await setSurfaceComingSoon("smoke-outreach-admin", "page.outreach", false);
  const db = await getDb();

  console.log("With no search provider, a search stores nobody (it used to invent a sample)");
  const campaign = await seedCampaign(USER, "Smoke guards", {
    organizationNames: ["Capital One"],
    organizationDomains: ["capitalone.com"],
  });
  const empty = await outsideRequest(searchProspects(campaign.id));
  const none = await db.query.outreachProspects.findMany({ where: eq(outreachProspects.campaignId, campaign.id) });
  check("no prospect is stored", none.length === 0, none.map((p) => p.fullName).join(","));
  check(
    "the empty result says why",
    Boolean(empty?.ok && empty.value.total === 0 && empty.value.message),
    JSON.stringify(empty)
  );

  console.log("\nReal results keep only what the provider returned");
  process.env.BRIGHTDATA_API_KEY = "smoke-brightdata-key";
  const people = [
    { slug: "dana-reyes", snippet: "Director of Talent at Capital One · Location: McLean, Virginia" },
    { slug: "sam-okafor-1a2b3c4d", snippet: "Head of Recruiting at Capital One · Location: Richmond, Virginia" },
  ];
  const http = mockFetch([
    route("POST", "https://api.brightdata.com/request", (call) => {
      const target = (JSON.parse(call.body ?? "{}") as { url?: string }).url ?? "";
      // The company-news lookup fails, so nothing may stand in for a headline.
      if (decodeURIComponent(target).includes("hiring news")) return status(503);
      return new Response(serpHtml(people), { status: 200, headers: { "content-type": "text/html" } });
    }),
  ]);
  try {
    await outsideRequest(searchProspects(campaign.id));
    const found = await db.query.outreachProspects.findMany({ where: eq(outreachProspects.campaignId, campaign.id) });
    check("the search stored the two people the page listed", found.length === 2, found.map((p) => p.fullName).join(","));
    check("no address was guessed", found.every((p) => p.email === null), found.map((p) => p.email).join(","));
    check("none is marked demo", found.every((p) => (p.enrichment as { demo?: unknown } | null)?.demo === false));
    check(
      "a company match is selected",
      found.every((p) => p.status === "selected"),
      found.map((p) => p.status).join(",")
    );

    const deep = await runCampaignDeepSearch(USER, campaign.id);
    const after = await db.query.outreachProspects.findMany({ where: eq(outreachProspects.campaignId, campaign.id) });
    const deepRows = after.filter((p) => p.externalId?.startsWith("deep-search-"));
    check("deep search stored the same two people", deep.prospectsAdded === 2 && deepRows.length === 2, JSON.stringify(deep));
    check("deep search guessed no address", deepRows.every((p) => p.email === null), deepRows.map((p) => p.email).join(","));
    check(
      "a failed news lookup leaves no headline and no signals",
      deepRows.every((p) => {
        const e = p.enrichment as { newsContext?: unknown; signals?: unknown[] } | null;
        return !e?.newsContext && !(e?.signals ?? []).some((s) => /growth|expansion|momentum|initiative/i.test(String(s)));
      }),
      JSON.stringify(deepRows.map((p) => p.enrichment))
    );
    const deepMessages = deepRows.length
      ? await db.query.outreachMessages.findMany({ where: inArray(outreachMessages.prospectId, deepRows.map((p) => p.id)) })
      : [];
    check(
      "no draft names a different prospect",
      deepMessages.every((m) => {
        const own = deepRows.find((p) => p.id === m.prospectId)!;
        return deepRows.every((p) => p.id === own.id || !m.body.includes(p.fullName.split(" ")[0]));
      }),
      deepMessages.map((m) => m.body.slice(0, 60)).join(" | ")
    );
  } finally {
    http.restore();
    delete process.env.BRIGHTDATA_API_KEY;
  }

  check("prospectSearchStatus: a matching sample is suggested", prospectSearchStatus({ matchesOrg: true, isDemo: true }) === "suggested");
  check("prospectSearchStatus: a matching real prospect is selected", prospectSearchStatus({ matchesOrg: true, isDemo: false }) === "selected");
  check("prospectSearchStatus: a company mismatch is excluded", prospectSearchStatus({ matchesOrg: false, isDemo: false }) === "excluded");
  check("isPlaceholderAddress: a real domain is not a placeholder", !isPlaceholderAddress("jordan@capitalone.com"));
  check("isPlaceholderAddress: .test and example.org are", isPlaceholderAddress("a@b.test") && isPlaceholderAddress("a@example.org"));

  console.log("\nA sample prospect cannot be emailed, one at a time or in bulk");
  // The exact shape already in production: demo, selected, at a real company domain.
  const legacy = await seedProspectWithMessage(campaign.id, {
    externalId: "demo-legacy-1",
    fullName: "Alex Chen",
    email: "alex.chen@capitalone.com",
    status: "selected",
    enrichment: { demo: true },
  });
  const single = await sendOutreachMessageAction(legacy.message.id).catch((err: unknown) => ({
    ok: false as const,
    error: `threw: ${String(err)}`,
  }));
  check(
    "the single send refuses with the sample-prospect copy",
    single.ok === false && single.error === DEMO_PROSPECT_SEND_MESSAGE,
    JSON.stringify(single)
  );
  const afterSingle = await db.query.outreachMessages.findFirst({ where: eq(outreachMessages.id, legacy.message.id) });
  check("…and leaves the draft untouched (not sent, not failed)", afterSingle?.status === "generated", String(afterSingle?.status));
  const bulk = await outsideRequest(
    bulkSendOutreach({ campaignId: campaign.id, messageIds: [legacy.message.id], ignoreWarnings: true })
  );
  check(
    "the bulk send is blocked with the same reason",
    bulk?.status === "blocked" && bulk.reason.includes(DEMO_PROSPECT_SEND_MESSAGE),
    JSON.stringify(bulk)
  );

  console.log("\nA placeholder address is refused below the actions too");
  const direct = await sendOutreachMessage({
    userId: USER,
    channel: "email",
    toEmail: "someone@acme.example.com",
    subject: "Hi",
    body: "Hello",
  }).then(
    () => "sent",
    (err: unknown) => (err instanceof Error ? err.message : String(err))
  );
  check("sendOutreachMessage refuses an example.com address", direct === PLACEHOLDER_ADDRESS_SEND_MESSAGE, direct);

  console.log("\nThe bulk-send preview only reads this campaign's messages");
  await ensureUserSettings(OTHER);
  const victimCampaign = await seedCampaign(OTHER, "Someone else's campaign", {});
  // Empty subject and body: had the preview read this row, it would come back blocking.
  const victim = await seedProspectWithMessage(victimCampaign.id, {
    externalId: "victim-1",
    fullName: "Victoria Private",
    email: "victoria@private.example.com",
    status: "selected",
    enrichment: {},
    subject: "",
    body: "",
  });
  const leaked = await previewBulkSendQuality({ campaignId: campaign.id, messageIds: [victim.message.id] });
  check("another tenant's message id yields nothing", leaked.issues.length === 0, JSON.stringify(leaked));
  check("…and never names their prospect", !JSON.stringify(leaked).includes("Victoria"));

  const sibling = await seedCampaign(USER, "Sibling campaign", {});
  const siblingMsg = await seedProspectWithMessage(sibling.id, {
    externalId: "sibling-1",
    fullName: "Sam Sibling",
    email: "sam@sibling.example.com",
    status: "selected",
    enrichment: {},
    subject: "",
    body: "",
  });
  const scoped = await previewBulkSendQuality({ campaignId: campaign.id, messageIds: [siblingMsg.message.id] });
  check("a message from another of your own campaigns is out of scope too", scoped.issues.length === 0, JSON.stringify(scoped));
  // A sendable draft (passes quality) in the sibling campaign: if the bulk loop reached it,
  // its send would be refused (placeholder address) and mark it "failed".
  const sendable = await seedProspectWithMessage(sibling.id, {
    externalId: "sibling-2",
    fullName: "Sasha Sibling",
    email: "sasha@sibling.example.org",
    status: "selected",
    enrichment: {},
  });
  await outsideRequest(
    bulkSendOutreach({ campaignId: campaign.id, messageIds: [sendable.message.id], ignoreWarnings: true })
  );
  const sendableAfter = await db.query.outreachMessages.findFirst({ where: eq(outreachMessages.id, sendable.message.id) });
  check("…and bulk send under this campaign never touches it", sendableAfter?.status === "generated", String(sendableAfter?.status));

  console.log("\nA delivered message is never sent twice");
  check("a copied row with a sentAt counts as delivered",
    isDeliveredMessage({ id: "x", status: "copied", outcome: null, sentAt: new Date() }));
  const delivered = await seedProspectWithMessage(campaign.id, {
    externalId: "delivered-1",
    fullName: "Dana Delivered",
    email: "dana@delivered.example.org",
    status: "contacted",
    enrichment: {},
  });
  const sentAt = new Date("2026-01-01T00:00:00Z");
  await db.update(outreachMessages).set({ status: "sent", sentAt }).where(eq(outreachMessages.id, delivered.message.id));
  const resend = await sendOutreachMessageAction(delivered.message.id).catch((err: unknown) => ({
    ok: false as const, error: `threw: ${String(err)}`,
  }));
  check("the single send refuses an already-sent message",
    resend.ok === false && resend.error === ALREADY_SENT_MESSAGE, JSON.stringify(resend));
  await outsideRequest(
    bulkSendOutreach({ campaignId: campaign.id, messageIds: [delivered.message.id], ignoreWarnings: true }));
  // The action ends in revalidatePath, which throws outside a request, so its return value
  // is unreadable here; the row itself shows neither a resend nor a "failed" mark.
  const afterBulk = await db.query.outreachMessages.findFirst({ where: eq(outreachMessages.id, delivered.message.id) });
  check("bulk send skips it: neither sent nor failed",
    afterBulk?.status === "sent" && afterBulk.sentAt?.getTime() === sentAt.getTime(),
    `${afterBulk?.status} ${afterBulk?.sentAt?.toISOString()}`);
  await outsideRequest(markMessageAction({ messageId: delivered.message.id, status: "copied" }));
  const afterResend = await db.query.outreachMessages.findFirst({ where: eq(outreachMessages.id, delivered.message.id) });
  check("…and copy never walks it back from sent",
    afterResend?.status === "sent" && afterResend.sentAt?.getTime() === sentAt.getTime(),
    `${afterResend?.status} ${afterResend?.sentAt?.toISOString()}`);

  console.log("\nTwo sends of one message: only one claims it");
  const racy = await seedProspectWithMessage(campaign.id, {
    externalId: "race-1",
    fullName: "Rae Racer",
    email: "rae@racer.example.org",
    status: "selected",
    enrichment: {},
  });
  // No Resend key in this script, so whoever claims fails at the provider step and the row is
  // marked failed. Of two simultaneous callers exactly one may get that far; the other must be
  // refused as "already sent" by the claim.
  const results = await Promise.all([
    sendOutreachMessageAction(racy.message.id).catch((err: unknown) => ({ ok: false as const, error: `threw: ${String(err)}` })),
    sendOutreachMessageAction(racy.message.id).catch((err: unknown) => ({ ok: false as const, error: `threw: ${String(err)}` })),
  ]);
  const refused = results.filter((r) => r.ok === false && r.error === ALREADY_SENT_MESSAGE).length;
  check("one of two concurrent sends is refused by the claim", refused === 1, JSON.stringify(results));

  const inflight = await seedProspectWithMessage(campaign.id, {
    externalId: "inflight-1",
    fullName: "Ivy Inflight",
    email: "ivy@inflight.example.org",
    status: "selected",
    enrichment: {},
  });
  await db.update(outreachMessages).set({ status: "sending", lastActionAt: new Date() }).where(eq(outreachMessages.id, inflight.message.id));
  const blocked = await sendOutreachMessageAction(inflight.message.id).catch((err: unknown) => ({ ok: false as const, error: `threw: ${String(err)}` }));
  check("a message that is mid-send is refused", blocked.ok === false && blocked.error === ALREADY_SENT_MESSAGE, JSON.stringify(blocked));
  await db.update(outreachMessages).set({ lastActionAt: new Date(Date.now() - 11 * 60 * 1000) }).where(eq(outreachMessages.id, inflight.message.id));
  const reclaimed = await sendOutreachMessageAction(inflight.message.id).catch((err: unknown) => ({ ok: false as const, error: `threw: ${String(err)}` }));
  check("...but one stuck in 'sending' for over ten minutes can be claimed again",
    !(reclaimed.ok === false && reclaimed.error === ALREADY_SENT_MESSAGE), JSON.stringify(reclaimed));

  console.log("\nReplies go to the sender");
  await db.update(userSettings).set({ email: "demo.sender@orbit.example.com" }).where(eq(userSettings.userId, USER));
  const config = await getOutreachSendConfig(USER);
  check("the send config carries the sender's email as replyTo", config.replyTo === "demo.sender@orbit.example.com", String(config.replyTo));

  await cleanup();
  if (failures > 0) throw new Error(`${failures} check(s) failed`);
  console.log("\nAll outreach guard checks passed.");
});
