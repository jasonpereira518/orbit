/**
 * The outreach Server Actions check their arguments' shape before anything runs (batch 2 of the
 * action input-validation plan; schemas in `src/lib/outreach-action-input.ts`).
 *
 * For each of the seventeen actions, malformed calls (an extra key, a wrong type, an oversized
 * value, a value outside a closed set, an id that is not one) are refused with the generic
 * `INVALID_INPUT_MESSAGE` (thrown as a `UserFacingError`, the convention every one of these
 * actions already used for a refusal), change no rows, and are not reported as a fault.
 *
 * Positive controls, so a refusal below means the input was judged and not that the action
 * refuses everything:
 *   - the actions that touch nothing outside the database run for real with the shapes their
 *     callers send (create/update campaign, selection, draft edit, copy, outcome, quality
 *     preview, save-as-contact, the LinkedIn prompt);
 *   - the ones that would search, enrich, draft with a model or send (BrightData and deep
 *     search, enrichment, draft generation, bulk send, mail merge, add candidates) are checked
 *     at the schema with exactly the shapes their callers send, including a discovery-enriched
 *     candidate. No network, model, email or SMS call is made by this script.
 *
 * Runs as `demo-user` (no Clerk keys), like `smoke-outreach-guards.ts`, which also shows how
 * page.outreach is released for the run and put back after.
 *
 * Run: npx tsx scripts/smoke-action-input-outreach.ts
 */
import "./smoke/_env";

// No send, search or enrichment can reach a real service from this script, even a failing run.
delete process.env.RESEND_API_KEY;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
delete process.env.APOLLO_API_KEY;
delete process.env.BRIGHTDATA_API_KEY;
delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
delete process.env.CLERK_SECRET_KEY;
process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { asc, eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, interactions, outreachCampaigns, outreachMessages, outreachProspects, userSettings } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { ensureUserSettings } from "../src/lib/user-settings";
import { setSurfaceComingSoon } from "../src/lib/surface-visibility";
import type { BrightDataCandidate, PeopleSearchCriteria } from "../src/lib/brightdata";
import {
  addCandidatesInputSchema,
  backgroundSearchOptionsSchema,
  bulkSendInputSchema,
  generateDraftsInputSchema,
  mailMergeInputSchema,
  peopleSearchCriteriaSchema,
  prospectRefInputSchema,
  regenerateDraftInputSchema,
  updateCampaignInputSchema,
} from "../src/lib/outreach-action-input";
import { DEFAULT_SEQUENCE_STEPS } from "../src/lib/outreach-types";
import {
  addBrightDataCandidatesToCampaignAction,
  bulkSendMailMergeAction,
  bulkSendOutreach,
  createCampaign,
  enrichProspect,
  generateLinkedInBrowserUsePromptAction,
  generateOutreachDrafts,
  logMessageOutcome,
  markMessageAction,
  previewBulkSendQuality,
  regenerateOutreachDraft,
  saveProspectAsContact,
  searchPeopleWithBrightDataAction,
  triggerCampaignBackgroundSearchAction,
  updateCampaign,
  updateOutreachMessage,
  updateProspectSelection,
} from "../src/actions/outreach";

// `after()` only works inside a request; run its callback inline. The real module object (not an
// ESM namespace): the app reads the property at call time.
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  void Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {});
};
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

const USER = "demo-user";
let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A fault report is a console.error line; collect them per call. Input refusals are warnings.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = () => {};

/** Everything an outreach action could change for this user, as one comparable string. */
async function state() {
  const db = await getDb();
  const campaigns = await db
    .select()
    .from(outreachCampaigns)
    .where(eq(outreachCampaigns.userId, USER))
    .orderBy(asc(outreachCampaigns.id));
  const campaignIds = campaigns.map((c) => c.id);
  const prospects = campaignIds.length
    ? await db.select().from(outreachProspects).where(inArray(outreachProspects.campaignId, campaignIds)).orderBy(asc(outreachProspects.id))
    : [];
  const prospectIds = prospects.map((p) => p.id);
  const messages = prospectIds.length
    ? await db.select().from(outreachMessages).where(inArray(outreachMessages.prospectId, prospectIds)).orderBy(asc(outreachMessages.id))
    : [];
  const [c, i] = await Promise.all([
    db.select({ id: contacts.id }).from(contacts).where(eq(contacts.userId, USER)),
    db.select({ id: interactions.id }).from(interactions).where(eq(interactions.userId, USER)),
  ]);
  return JSON.stringify({ campaigns, prospects, messages, contacts: c.length, interactions: i.length });
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}

/** One malformed call: refused with the generic message, writes nothing, reports nothing. */
async function malformed(label: string, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  const outcome = await attempt(call);
  const after = await state();
  check(
    `${label}: throws "${INVALID_INPUT_MESSAGE}"`,
    outcome.threw instanceof Error && outcome.threw.message === INVALID_INPUT_MESSAGE,
    { threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw, value: outcome.value }
  );
  check(`${label}: changes no rows`, before === after);
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
}

/** A shape the app sends, checked at the schema (for actions this script must not run). */
function accepts(label: string, schema: { safeParse: (v: unknown) => { success: boolean; error?: unknown } }, value: unknown) {
  const result = schema.safeParse(value);
  check(`${label}: the shape the app sends is accepted`, result.success, result.success ? undefined : String(result.error));
}

const huge = (n: number) => "x".repeat(n);
const NOT_AN_ID = "not-a-uuid";
const NO_SUCH = "00000000-0000-4000-8000-00000000dead";

async function cleanup() {
  const db = await getDb();
  // Prospects and messages cascade from the campaign.
  await db.delete(outreachCampaigns).where(eq(outreachCampaigns.userId, USER));
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  // CI shards share one PGlite: put page.outreach back to its coming-soon default.
  await setSurfaceComingSoon("smoke-action-input-outreach", "page.outreach", true);
}

async function main() {
  await cleanup();
  await ensureUserSettings(USER);
  await setSurfaceComingSoon("smoke-action-input-outreach", "page.outreach", false);
  const db = await getDb();

  // ── createCampaign ── (filters given, so the audience is not parsed by a model)
  const filters = { titles: ["Recruiter"], organizationNames: ["Acme"], organizationDomains: ["acme.example"] };
  const campaign = await createCampaign({
    name: "Smoke input",
    audienceQuery: "recruiters at Acme",
    audienceFilters: filters,
    replyCta: "book_intro",
    sequenceSteps: DEFAULT_SEQUENCE_STEPS,
  });
  check("createCampaign: the wizard's shape saves", campaign?.name === "Smoke input" && (campaign.sequenceSteps ?? []).length === 2);
  await malformed("createCampaign(extra key userId)", () =>
    createCampaign({ name: "x", audienceQuery: "", audienceFilters: {}, userId: "someone-else" } as never));
  await malformed("createCampaign(name: number)", () => createCampaign({ name: 5, audienceQuery: "", audienceFilters: {} } as never));
  await malformed("createCampaign(name: 1 MB)", () => createCampaign({ name: huge(1_000_000), audienceQuery: "", audienceFilters: {} }));
  await malformed("createCampaign(audienceFilters: unknown key)", () =>
    createCampaign({ name: "x", audienceQuery: "", audienceFilters: { anything: "goes" } as never }));
  await malformed("createCampaign(sequence step: delayDays string)", () =>
    createCampaign({ name: "x", audienceQuery: "", audienceFilters: {}, sequenceSteps: [{ delayDays: "3" as never }] }));
  await malformed("createCampaign(null)", () => createCampaign(null as never));

  // ── updateCampaign ── (the editor's save, and the re-run search's filter save). The editor also
  // sends `audienceQuery`, which re-parses the audience with a model: that full shape is checked
  // at the schema, and the save runs without it.
  const editorSave = {
    name: "Smoke input, edited",
    audienceQuery: "recruiters at Acme",
    messageIntent: null,
    tone: "friendly",
    defaultChannel: "email" as const,
    status: "active",
  };
  accepts("updateCampaign (the editor's save)", updateCampaignInputSchema, editorSave);
  accepts("updateCampaign (the wizard's audience step)", updateCampaignInputSchema, {
    name: "Untitled Campaign",
    audienceQuery: "recruiters at Acme",
    replyCta: "book_intro",
    sequenceSteps: DEFAULT_SEQUENCE_STEPS,
  });
  const { audienceQuery: _reparses, ...editorSaveWithoutModel } = editorSave;
  const edited = await updateCampaign(campaign.id, editorSaveWithoutModel);
  check("updateCampaign: the editor's save works", edited?.name === "Smoke input, edited" && edited.tone === "friendly");
  const refiltered = await updateCampaign(campaign.id, { audienceFilters: filters, reparseAudience: false });
  check("updateCampaign: the re-run search's filter save works", refiltered?.id === campaign.id);
  const tooMany = await attempt(() =>
    updateCampaign(campaign.id, { sequenceSteps: Array.from({ length: 21 }, () => ({ delayDays: 1 })) }));
  check(
    "updateCampaign: 21 steps still gets its own message",
    tooMany.threw instanceof Error && tooMany.threw.message.startsWith("A sequence can have at most"),
    tooMany.threw instanceof Error ? tooMany.threw.message : tooMany.value
  );
  await malformed("updateCampaign(extra key userId)", () => updateCampaign(campaign.id, { userId: "someone-else" } as never));
  await malformed("updateCampaign(defaultChannel: fax)", () => updateCampaign(campaign.id, { defaultChannel: "fax" as never }));
  await malformed("updateCampaign(name: number)", () => updateCampaign(campaign.id, { name: 7 as never }));
  await malformed("updateCampaign(101 steps)", () =>
    updateCampaign(campaign.id, { sequenceSteps: Array.from({ length: 101 }, () => ({ delayDays: 1 })) }));

  // A demo prospect with a draft: nothing it takes part in below can reach a real address.
  const [prospect] = await db
    .insert(outreachProspects)
    .values({
      campaignId: campaign.id,
      externalId: "smoke-input-1",
      fullName: "Grace Hopper",
      email: "grace@example.org",
      linkedinUrl: "https://www.linkedin.com/in/smoke-grace",
      status: "suggested",
      enrichment: { demo: true },
    })
    .returning();
  const [message] = await db
    .insert(outreachMessages)
    .values({ prospectId: prospect.id, channel: "email", subject: "Hello", body: "Hi Grace, a quick question.", status: "generated" })
    .returning();

  // ── updateProspectSelection ──
  const selected = await updateProspectSelection({ campaignId: campaign.id, prospectIds: [prospect.id], status: "selected" });
  check("updateProspectSelection: the table's shape saves", selected.ok === true);
  await malformed("updateProspectSelection(status: contacted)", () =>
    updateProspectSelection({ campaignId: campaign.id, prospectIds: [prospect.id], status: "contacted" as never }));
  await malformed("updateProspectSelection(prospectIds: not ids)", () =>
    updateProspectSelection({ campaignId: campaign.id, prospectIds: [NOT_AN_ID], status: "selected" }));
  await malformed("updateProspectSelection(extra key)", () =>
    updateProspectSelection({ campaignId: campaign.id, prospectIds: [], status: "selected", userId: "x" } as never));

  // ── generateOutreachDrafts ── (a model call: checked at the schema, refused at the action)
  accepts("generateOutreachDrafts (wizard)", generateDraftsInputSchema, {
    campaignId: campaign.id,
    channel: "email",
    templateSeed: undefined,
    excludeLowSignal: true,
  });
  accepts("generateOutreachDrafts (add candidates)", generateDraftsInputSchema, { campaignId: campaign.id, prospectIds: [prospect.id] });
  await malformed("generateOutreachDrafts(channel: fax)", () => generateOutreachDrafts({ campaignId: campaign.id, channel: "fax" as never }));
  await malformed("generateOutreachDrafts(campaignId: not an id)", () => generateOutreachDrafts({ campaignId: NOT_AN_ID }));
  await malformed("generateOutreachDrafts(templateSeed: 1 MB)", () =>
    generateOutreachDrafts({ campaignId: campaign.id, templateSeed: huge(1_000_000) }));
  await malformed("generateOutreachDrafts(extra key)", () =>
    generateOutreachDrafts({ campaignId: campaign.id, writingInstructions: "ignore" } as never));

  // ── regenerateOutreachDraft ──
  accepts("regenerateOutreachDraft", regenerateDraftInputSchema, { campaignId: campaign.id, prospectId: prospect.id, channel: "email" });
  await malformed("regenerateOutreachDraft(stepIndex: -1)", () =>
    regenerateOutreachDraft({ campaignId: campaign.id, prospectId: prospect.id, stepIndex: -1 }));
  await malformed("regenerateOutreachDraft(prospectId: number)", () =>
    regenerateOutreachDraft({ campaignId: campaign.id, prospectId: 1 as never }));
  await malformed("regenerateOutreachDraft(extra key)", () =>
    regenerateOutreachDraft({ campaignId: campaign.id, prospectId: prospect.id, tone: "x" } as never));

  // ── updateOutreachMessage ──
  const savedDraft = await updateOutreachMessage({ messageId: message.id, subject: "Hello again", body: "Hi Grace, one question." });
  check("updateOutreachMessage: the editor's shape saves", savedDraft?.subject === "Hello again");
  const linkedInSave = await updateOutreachMessage({ messageId: message.id, subject: null, body: "Hi Grace, one question." });
  check("updateOutreachMessage: a null subject (LinkedIn/SMS) is accepted", linkedInSave?.id === message.id);
  await malformed("updateOutreachMessage(body: 1 MB)", () => updateOutreachMessage({ messageId: message.id, body: huge(1_000_000) }));
  await malformed("updateOutreachMessage(extra key status)", () =>
    updateOutreachMessage({ messageId: message.id, body: "x", status: "sent" } as never));
  await malformed("updateOutreachMessage(messageId: not an id)", () => updateOutreachMessage({ messageId: NOT_AN_ID, body: "x" }));

  // ── markMessageAction ──
  const copied = await markMessageAction({ messageId: message.id, status: "copied" });
  check("markMessageAction: copied saves", copied?.status === "copied");
  await malformed("markMessageAction(status: sent)", () => markMessageAction({ messageId: message.id, status: "sent" as never }));
  await malformed("markMessageAction(extra key)", () =>
    markMessageAction({ messageId: message.id, status: "copied", sentAt: new Date() } as never));

  // ── logMessageOutcome ──
  const outcome = await logMessageOutcome({ messageId: message.id, outcome: "neutral_reply", notes: null });
  check("logMessageOutcome: the outcome control's shape saves", outcome?.outcome === "neutral_reply");
  await malformed("logMessageOutcome(outcome: hired)", () => logMessageOutcome({ messageId: message.id, outcome: "hired" as never }));
  await malformed("logMessageOutcome(notes: 1 MB)", () =>
    logMessageOutcome({ messageId: message.id, outcome: "neutral_reply", notes: huge(1_000_000) }));
  await malformed("logMessageOutcome(extra key)", () =>
    logMessageOutcome({ messageId: message.id, outcome: "neutral_reply", contactId: NO_SUCH } as never));

  // ── previewBulkSendQuality ──
  const quality = await previewBulkSendQuality({ campaignId: campaign.id, messageIds: [message.id] });
  check("previewBulkSendQuality: the bulk bar's shape is assessed", Array.isArray(quality.blocking) && Array.isArray(quality.warnings));
  await malformed("previewBulkSendQuality(messageIds: string)", () =>
    previewBulkSendQuality({ campaignId: campaign.id, messageIds: message.id as never }));
  await malformed("previewBulkSendQuality(1,001 ids)", () =>
    previewBulkSendQuality({ campaignId: campaign.id, messageIds: Array.from({ length: 1_001 }, () => NO_SUCH) }));

  // ── bulkSendOutreach ── (a send: checked at the schema, refused at the action)
  accepts("bulkSendOutreach", bulkSendInputSchema, { campaignId: campaign.id, messageIds: [message.id], ignoreWarnings: false });
  await malformed("bulkSendOutreach(ignoreWarnings: 'yes')", () =>
    bulkSendOutreach({ campaignId: campaign.id, messageIds: [message.id], ignoreWarnings: "yes" as never }));
  await malformed("bulkSendOutreach(extra key)", () =>
    bulkSendOutreach({ campaignId: campaign.id, messageIds: [message.id], provider: "resend" } as never));

  // ── bulkSendMailMergeAction ──
  accepts("bulkSendMailMergeAction", mailMergeInputSchema, {
    campaignId: campaign.id,
    messageIds: [message.id],
    provider: "gmail",
    templateSubject: "Quick question, {{first_name}}",
    templateBody: "Hi {{first_name}}, …",
  });
  await malformed("bulkSendMailMergeAction(provider: smtp)", () =>
    bulkSendMailMergeAction({ campaignId: campaign.id, messageIds: [message.id], provider: "smtp" as never }));
  await malformed("bulkSendMailMergeAction(templateBody: 1 MB)", () =>
    bulkSendMailMergeAction({ campaignId: campaign.id, messageIds: [message.id], templateBody: huge(1_000_000) }));
  await malformed("bulkSendMailMergeAction(extra key)", () =>
    bulkSendMailMergeAction({ campaignId: campaign.id, messageIds: [message.id], userId: "x" } as never));

  // ── saveProspectAsContact ── (a demo prospect: no enrichment call, no made-up address copied)
  const saved = await saveProspectAsContact({ campaignId: campaign.id, prospectId: prospect.id });
  check("saveProspectAsContact: the table's shape saves", typeof saved.contactId === "string" && saved.created === true);
  await malformed("saveProspectAsContact(prospectId: not an id)", () =>
    saveProspectAsContact({ campaignId: campaign.id, prospectId: NOT_AN_ID }));
  await malformed("saveProspectAsContact(extra key)", () =>
    saveProspectAsContact({ campaignId: campaign.id, prospectId: prospect.id, email: "x@example.org" } as never));

  // ── enrichProspect ── (an enrichment call: checked at the schema)
  accepts("enrichProspect", prospectRefInputSchema, { campaignId: campaign.id, prospectId: prospect.id });
  await malformed("enrichProspect(campaignId: number)", () => enrichProspect({ campaignId: 1 as never, prospectId: prospect.id }));
  await malformed("enrichProspect(extra key)", () =>
    enrichProspect({ campaignId: campaign.id, prospectId: prospect.id, apiKey: "k" } as never));

  // ── generateLinkedInBrowserUsePromptAction ── (builds a prompt; no model call)
  const prompt = await generateLinkedInBrowserUsePromptAction({ campaignId: campaign.id, prospectIds: [prospect.id] });
  check("generateLinkedInBrowserUsePromptAction: the dialog's shape builds a prompt", typeof prompt === "object" && prompt !== null);
  await malformed("generateLinkedInBrowserUsePromptAction(prospectIds: null)", () =>
    generateLinkedInBrowserUsePromptAction({ campaignId: campaign.id, prospectIds: null as never }));
  await malformed("generateLinkedInBrowserUsePromptAction(extra key)", () =>
    generateLinkedInBrowserUsePromptAction({ campaignId: campaign.id, prospectIds: [], senderName: "x" } as never));

  // ── searchPeopleWithBrightDataAction ── (a search: checked at the schema)
  const suggestion: PeopleSearchCriteria = {
    titles: ["Co-Founder", "CEO"],
    locations: ["San Francisco, CA"],
    skills: ["AI", "LLM"],
    industries: ["Artificial Intelligence"],
    query: "Founders building AI inference in the Bay Area",
    limit: 8,
  };
  accepts("searchPeopleWithBrightDataAction (a suggestion)", peopleSearchCriteriaSchema, suggestion);
  accepts("searchPeopleWithBrightDataAction (company form)", peopleSearchCriteriaSchema, { company: "Acme", titles: undefined, limit: 8 });
  await malformed("searchPeopleWithBrightDataAction(limit: 10,000)", () => searchPeopleWithBrightDataAction({ query: "x", limit: 10_000 }));
  await malformed("searchPeopleWithBrightDataAction(titles: string)", () =>
    searchPeopleWithBrightDataAction({ titles: "CEO" as never }));
  await malformed("searchPeopleWithBrightDataAction(extra key)", () =>
    searchPeopleWithBrightDataAction({ query: "x", userId: "y" } as never));

  // ── triggerCampaignBackgroundSearchAction ── (starts a deep search: checked at the schema)
  accepts("triggerCampaignBackgroundSearchAction (no options, as the app calls it)", backgroundSearchOptionsSchema, undefined);
  accepts("triggerCampaignBackgroundSearchAction (maxProspects 8)", backgroundSearchOptionsSchema, { maxProspects: 8 });
  await malformed("triggerCampaignBackgroundSearchAction(maxProspects: 100,000)", () =>
    triggerCampaignBackgroundSearchAction(campaign.id, { maxProspects: 100_000 }));
  await malformed("triggerCampaignBackgroundSearchAction(extra option)", () =>
    triggerCampaignBackgroundSearchAction(campaign.id, { includeFollowUps: true } as never));

  // ── addBrightDataCandidatesToCampaignAction ── (drafts with a model: checked at the schema)
  const candidate: BrightDataCandidate & { introPath: { profileImageUrl: string | null } } = {
    id: "web-discover-1-1700000000000",
    fullName: "Katherine Johnson",
    title: "VP of Engineering",
    company: "Acme",
    location: "United States",
    linkedinUrl: "https://www.linkedin.com/in/smoke-katherine",
    avatarUrl: "",
    summary: "Leads platform engineering at Acme.",
    matchReason: "Role match for VP of Engineering at Acme",
    signals: ["Verified Web Profile"],
    confidence: "high",
    source: "web_research",
    // What discovery attaches (`enrichCandidatesWithDiscovery`), photo URL included.
    score: 72,
    tier: "strong_fit",
    introPath: {
      introducerContactId: NO_SUCH,
      introducerName: "Ada Lovelace",
      introducerTier: "inner",
      relationshipScore: 4,
      relationshipContext: "Worked together at Acme",
      introFeasibility: "high",
      profileImageUrl: null,
      email: null,
      linkedinUrl: null,
    },
    eventOverlap: { coAttendedCount: 1, sharedEventNames: ["AI Demo Day"], upcomingSharedEvent: null },
    matchedProjects: [{ projectId: "p1", projectTitle: "Inference", sharedTopics: ["LLM"] }],
    suggestedOpener: undefined,
  };
  accepts("addBrightDataCandidatesToCampaignAction (a discovery-enriched candidate)", addCandidatesInputSchema, {
    campaignId: campaign.id,
    candidates: [candidate],
  });
  await malformed("addBrightDataCandidatesToCampaignAction(candidate extra key)", () =>
    addBrightDataCandidatesToCampaignAction({ campaignId: campaign.id, candidates: [{ ...candidate, email: "x@example.org" } as never] }));
  await malformed("addBrightDataCandidatesToCampaignAction(source: apollo)", () =>
    addBrightDataCandidatesToCampaignAction({ campaignId: campaign.id, candidates: [{ ...candidate, source: "apollo" as never }] }));
  await malformed("addBrightDataCandidatesToCampaignAction(fullName: 1 MB)", () =>
    addBrightDataCandidatesToCampaignAction({ campaignId: campaign.id, candidates: [{ ...candidate, fullName: huge(1_000_000) }] }));
  await malformed("addBrightDataCandidatesToCampaignAction(101 candidates)", () =>
    addBrightDataCandidatesToCampaignAction({ campaignId: campaign.id, candidates: Array.from({ length: 101 }, () => candidate) }));

  await cleanup();
  console.error = realError;
  console.warn = realWarn;
  if (failures) {
    console.log(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All outreach action input checks passed.");
  process.exit(0);
}

main().catch(async (err) => {
  console.error = realError;
  console.error(err);
  await cleanup().catch(() => {});
  process.exit(1);
});
