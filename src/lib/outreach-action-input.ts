/**
 * The input boundary of the outreach Server Actions (`src/actions/outreach.ts`).
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate that `parseInput(schema, …)` runs before an action does anything:
 * the right keys (`strictObject`, so a key the app never sends is refused rather than carried
 * along, the audit H-01 lesson), the right types, bounded strings and lists, ids that are
 * uuids, and the closed sets (channels, send providers, outcomes, the statuses a person may
 * set) taken from their own constants.
 *
 * Value-level rules stay where they were and still run after this: campaign text is truncated
 * by `pickCampaignFields`, a sequence longer than `MAX_SEQUENCE_STEPS` gets its own message, a
 * bulk send is cut to `BULK_SEND_LIMIT` and to the 5-hour quota, a campaign, prospect or
 * message must be the caller's. This gate only turns a malformed request into the generic
 * message, before any write, search, enrichment or send.
 *
 * Pure (zod, constants and types only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import type { BrightDataCandidate, PeopleSearchCriteria } from "@/lib/brightdata";
import type { EventOverlapDetails, IntroPath, MatchedProject, SurfacedTier } from "@/lib/discovery/types";
import { isUuid } from "@/lib/input/ids";
import { TEXT_LIMITS } from "@/lib/input/text";
import {
  OUTCOME_LABELS,
  OUTREACH_CHANNELS,
  OUTREACH_SEND_PROVIDERS,
  type AudienceFilters,
  type OutreachChannel,
  type OutreachMessageOutcome,
  type OutreachMessageStatus,
  type SequenceStep,
} from "@/lib/outreach-types";

/** Campaign text (name, audience, intent, call to action) is truncated to this when saved. */
export const CAMPAIGN_TEXT_MAX = 4_000;
/** Follow-up steps a campaign may have; `updateCampaign` says so in its own words. */
export const MAX_SEQUENCE_STEPS = 20;
/** Most prospects one deep search or BrightData search may ask for (the UI asks for 8). */
export const MAX_SEARCH_PROSPECTS = 25;

/** Twice the stored cap: past the writer's truncation, so only absurd payloads are refused. */
const ceiling = (cap: number) => cap * 2;

/** A campaign, prospect or message id: always a uuid (a malformed one used to reach Postgres). */
const rowId = z.string().refine(isUuid, { message: "Not an id" });
/** A selection of rows: the whole of a campaign's table at most, with room to spare. */
const rowIds = z.array(rowId).max(1_000);

const campaignText = z.string().max(ceiling(CAMPAIGN_TEXT_MAX));
/** One entry of an audience or search list (a title, a location, a domain). */
const listEntry = z.string().max(2_000);
const list = z.array(listEntry).max(200);
/** Message text: a long email thread pasted into a draft still fits. */
const messageBody = z.string().max(TEXT_LIMITS.rawNotes);
const messageSubject = z.string().max(TEXT_LIMITS.shortParagraph);

const channel = z.enum(OUTREACH_CHANNELS as [OutreachChannel, ...OutreachChannel[]]);
const sendProvider = z.enum(OUTREACH_SEND_PROVIDERS);
const outcome = z.enum(Object.keys(OUTCOME_LABELS) as [OutreachMessageOutcome, ...OutreachMessageOutcome[]]);

/** The statuses `markMessageAction` sets: copying a draft, or opening it in the mail app. */
export const MARKABLE_MESSAGE_STATUSES = ["copied", "opened"] as const satisfies readonly OutreachMessageStatus[];
/** The statuses a person sets on a prospect from the table or the bulk bar. */
export const PROSPECT_SELECTION_STATUSES = ["selected", "excluded", "suggested"] as const;

const audienceFiltersShape = {
  titles: list.optional(),
  locations: list.optional(),
  industries: list.optional(),
  // Defaults to the audience query itself (`parseAudienceToFilters`), so it is as long as that.
  keywords: z.string().max(TEXT_LIMITS.rawNotes).optional(),
  seniorities: list.optional(),
  organizationNames: list.optional(),
  organizationDomains: list.optional(),
} satisfies Record<keyof AudienceFilters, z.ZodType>;
export const audienceFiltersSchema = z.strictObject(audienceFiltersShape);

const sequenceStepShape = {
  delayDays: z.number().int().min(0).max(365),
  intent: z.string().max(TEXT_LIMITS.shortParagraph).optional(),
} satisfies Record<keyof SequenceStep, z.ZodType>;
/** Past the step cap, so 21–100 steps still get `updateCampaign`'s own message. */
const sequenceSteps = z.array(z.strictObject(sequenceStepShape)).max(MAX_SEQUENCE_STEPS * 5);

export const createCampaignInputSchema = z.strictObject({
  name: campaignText,
  audienceQuery: campaignText,
  audienceFilters: audienceFiltersSchema.optional(),
  replyCta: campaignText.nullish(),
  sequenceSteps: sequenceSteps.optional(),
});

export const updateCampaignInputSchema = z.strictObject({
  name: campaignText.optional(),
  audienceQuery: campaignText.optional(),
  audienceFilters: audienceFiltersSchema.optional(),
  messageIntent: campaignText.nullish(),
  replyCta: campaignText.nullish(),
  // Truncated to 64 and 32 by `pickCampaignFields`; refused only well past that.
  tone: z.string().max(128).optional(),
  status: z.string().max(64).optional(),
  defaultChannel: channel.optional(),
  sequenceSteps: sequenceSteps.optional(),
  reparseAudience: z.boolean().optional(),
});

export const prospectSelectionInputSchema = z.strictObject({
  campaignId: rowId,
  prospectIds: rowIds,
  status: z.enum(PROSPECT_SELECTION_STATUSES),
});

export const generateDraftsInputSchema = z.strictObject({
  campaignId: rowId,
  prospectIds: rowIds.optional(),
  channel: channel.optional(),
  templateSeed: z.string().max(TEXT_LIMITS.description).optional(),
  excludeLowSignal: z.boolean().optional(),
});

export const regenerateDraftInputSchema = z.strictObject({
  campaignId: rowId,
  prospectId: rowId,
  channel: channel.optional(),
  stepIndex: z.number().int().min(0).max(MAX_SEQUENCE_STEPS * 5).optional(),
});

export const updateMessageInputSchema = z.strictObject({
  messageId: rowId,
  subject: messageSubject.nullish(),
  body: messageBody.optional(),
});

export const markMessageInputSchema = z.strictObject({
  messageId: rowId,
  status: z.enum(MARKABLE_MESSAGE_STATUSES),
});

export const logOutcomeInputSchema = z.strictObject({
  messageId: rowId,
  outcome,
  notes: z.string().max(TEXT_LIMITS.description).nullish(),
});

/** `previewBulkSendQuality` and `generateLinkedInBrowserUsePromptAction`. */
export const campaignMessagesInputSchema = z.strictObject({
  campaignId: rowId,
  messageIds: rowIds,
});

export const campaignProspectsInputSchema = z.strictObject({
  campaignId: rowId,
  prospectIds: rowIds,
});

export const bulkSendInputSchema = z.strictObject({
  campaignId: rowId,
  messageIds: rowIds,
  ignoreWarnings: z.boolean().optional(),
});

export const mailMergeInputSchema = z.strictObject({
  campaignId: rowId,
  messageIds: rowIds,
  provider: sendProvider.optional(),
  templateSubject: messageSubject.optional(),
  templateBody: messageBody.optional(),
});

/** `saveProspectAsContact` and `enrichProspect`. */
export const prospectRefInputSchema = z.strictObject({
  campaignId: rowId,
  prospectId: rowId,
});

const peopleSearchShape = {
  titles: list.optional(),
  seniorities: list.optional(),
  industries: list.optional(),
  locations: list.optional(),
  skills: list.optional(),
  company: listEntry.optional(),
  query: z.string().max(TEXT_LIMITS.shortParagraph * 5).optional(),
  // Unbounded, this asked the scraper and the discovery pass for as many people as posted.
  limit: z.number().int().min(1).max(MAX_SEARCH_PROSPECTS).optional(),
} satisfies Record<keyof PeopleSearchCriteria, z.ZodType>;
export const peopleSearchCriteriaSchema = z.strictObject(peopleSearchShape);

/**
 * `triggerCampaignBackgroundSearchAction`'s options. The app sends none; posted, they used to
 * reach `runCampaignDeepSearch` whole, so `maxProspects` was however many people a caller asked for.
 */
export const backgroundSearchOptionsSchema = z
  .strictObject({ maxProspects: z.number().int().min(1).max(MAX_SEARCH_PROSPECTS).optional() })
  .optional();

/**
 * A candidate exactly as `searchPeopleWithBrightDataAction` returned it, posted back by "Add to
 * campaign". The nested blobs are what discovery attached (`IntroPath` carries a photo URL the
 * candidate type leaves out), each keyed to its own type so a new field is a compile error here
 * rather than a refused round trip.
 */
const shortText = z.string().max(TEXT_LIMITS.shortParagraph);
const introPathShape = {
  introducerContactId: z.string().max(100),
  introducerName: shortText,
  introducerTier: z.enum(["inner", "mid", "outer"]) satisfies z.ZodType<IntroPath["introducerTier"]>,
  relationshipScore: z.number(),
  relationshipContext: shortText,
  introFeasibility: z.enum(["high", "medium"]) satisfies z.ZodType<IntroPath["introFeasibility"]>,
  profileImageUrl: listEntry.nullish(),
  linkedinUrl: listEntry.nullish(),
  email: z.string().max(320).nullish(),
} satisfies Record<keyof IntroPath, z.ZodType>;
const eventOverlapShape = {
  coAttendedCount: z.number().int().min(0),
  sharedEventNames: list,
  upcomingSharedEvent: shortText.nullish(),
} satisfies Record<keyof EventOverlapDetails, z.ZodType>;
const matchedProjectShape = {
  projectId: z.string().max(100),
  projectTitle: shortText,
  sharedTopics: list,
} satisfies Record<keyof MatchedProject, z.ZodType>;

const candidateShape = {
  id: z.string().min(1).max(200),
  fullName: shortText,
  title: shortText,
  company: shortText,
  location: shortText,
  linkedinUrl: listEntry,
  avatarUrl: listEntry,
  summary: z.string().max(TEXT_LIMITS.description),
  matchReason: z.string().max(TEXT_LIMITS.description),
  recentNews: z.string().max(TEXT_LIMITS.description).nullish(),
  signals: list.nullish(),
  education: shortText.nullish(),
  almaMater: shortText.nullish(),
  confidence: z.enum(["high", "medium"]) satisfies z.ZodType<BrightDataCandidate["confidence"]>,
  source: z.enum(["brightdata", "web_research", "preview_simulation"]) satisfies z.ZodType<BrightDataCandidate["source"]>,
  introPath: z.strictObject(introPathShape).nullish(),
  eventOverlap: z.strictObject(eventOverlapShape).nullish(),
  matchedProjects: z.array(z.strictObject(matchedProjectShape)).max(200).nullish(),
  score: z.number().nullish(),
  tier: z.enum(["must_meet", "strong_fit", "worth_exploring"]).nullish() satisfies z.ZodType<SurfacedTier | null | undefined>,
  suggestedOpener: z.string().max(TEXT_LIMITS.description).nullish(),
} satisfies Record<keyof BrightDataCandidate, z.ZodType>;

export const addCandidatesInputSchema = z.strictObject({
  campaignId: rowId,
  candidates: z.array(z.strictObject(candidateShape)).max(100),
});
