"use server";

import { and, desc, eq, inArray, lte, sql, type SQL } from "drizzle-orm";
import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { parseInput } from "@/lib/action";
import { getDb, runAtomicWrite, type AtomicStatement } from "@/db";
import {
  interactions,
  outreachCampaigns,
  outreachMessages,
  outreachProspects,
  userSettings,
  type AudienceFilters,
  type OutreachSequenceStep,
} from "@/db/schema";
import { logInteractionForUser } from "@/lib/contact-writes";
import { resolveOrCreateContact } from "@/lib/contact-resolve";
import { listActiveGoalTexts } from "@/actions/goals";
import {
  companyMatchesOrganizations,
  enrichPerson,
  parseAudienceToFilters,
  userHasApolloKey,
} from "@/lib/apollo";
import { requireUserId } from "@/lib/auth";
import { requireOutreachUser } from "@/lib/plan-guards";
import {
  isDeliveredMessage,
  computeCampaignMetrics,
  computeChannelBreakdown,
  computeStepBreakdown,
} from "@/lib/outreach-metrics";
import { campaignMetricAggregates, metricsFromAggregates } from "@/lib/outreach-metrics-sql";
import {
  generateOutreachDraft,
  generateOutreachDraftsBatch,
} from "@/lib/outreach-drafts";
import {
  ALREADY_SENT_MESSAGE,
  assessOutreachQuality,
  DEMO_PROSPECT_SEND_MESSAGE,
  isDemoProspect,
  prospectSearchStatus,
} from "@/lib/outreach-quality";
import { sendOutreachMessage, get5HourSendQuota, type OutreachSendProvider, type OutreachThread } from "@/lib/outreach-send";
import { interpolateMailMerge, outreachInteractionExternalId } from "@/lib/outreach-types";
import { searchPeopleWithBrightData, getEffectiveBrightDataConfig, type PeopleSearchCriteria, type BrightDataCandidate } from "@/lib/brightdata";
import { getOutreachFlowSuggestions } from "@/lib/outreach-suggestions";
import { runCampaignDeepSearch } from "@/lib/campaign-deep-search";
import { generateLinkedInBrowserUsePrompt, type LinkedInBrowserTarget } from "@/lib/browser-use";
import { gmailProvider } from "@/lib/email/providers/gmail";
import { outlookProvider } from "@/lib/email/providers/outlook";
import { loadWritingInstructions } from "@/lib/writing-instructions-store";
import { calculateProspectEffectiveness } from "@/lib/outreach-scoring";
import {
  generateIntroRequestDraft,
  discoverPeopleAdvanced,
  type IntroDraftParams,
  type DiscoveryOptions,
} from "@/lib/discovery";
import { findWarmPaths } from "@/lib/warm-paths-server";
import { normalizeCompanyKey } from "@/lib/company-name";
import type { WarmPath } from "@/lib/warm-paths";
import {
  BULK_SEND_LIMIT,
  OUTREACH_CHANNELS,
  type NormalizedProspect,
  type OutreachChannel,
  type OutreachMessageOutcome,
  type OutreachMessageStatus,
  type OutreachSearchSource,
  type SequenceStep,
} from "@/lib/outreach-types";
import { asActionResult, classifyAiError, friendlyError, UserFacingError } from "@/lib/errors";
import { logMessageOutcomeForUser, updateOutreachDraftForUser } from "@/lib/outreach-writes";
import { TOAST_COPY } from "@/lib/toast-copy";
import { actionFailure, currentUserId } from "@/lib/action-failure";
import { GoneError, firstFault, markDatabaseOutage, reportAndContinue, reportError, reportUnlessQuiet, theirRefusal } from "@/lib/report-error";
import { deferEditLearning, deferStyleProfileBuild } from "@/lib/style-profile-defer";
import { recordDraftEdit } from "@/lib/draft-edits";
import {
  CAMPAIGN_TEXT_MAX,
  MAX_SEQUENCE_STEPS,
  addCandidatesInputSchema,
  backgroundSearchOptionsSchema,
  bulkSendInputSchema,
  campaignMessagesInputSchema,
  campaignProspectsInputSchema,
  createCampaignInputSchema,
  generateDraftsInputSchema,
  logOutcomeInputSchema,
  mailMergeInputSchema,
  markMessageInputSchema,
  peopleSearchCriteriaSchema,
  prospectRefInputSchema,
  prospectSelectionInputSchema,
  regenerateDraftInputSchema,
  updateCampaignInputSchema,
  updateMessageInputSchema,
} from "@/lib/outreach-action-input";

/** A malformed argument: the generic message, before anything runs (`@/lib/action`). */
function refuse(error: string): never {
  throw new UserFacingError(error);
}

/** Due follow-ups one call drafts, and how long it keeps starting new ones. */
const DUE_FOLLOWUPS_PER_CALL = 15;
const DUE_FOLLOWUPS_BUDGET_MS = 40_000;

async function requireCampaign(userId: string, campaignId: string) {
  const db = await getDb();
  const campaign = await db.query.outreachCampaigns.findFirst({
    where: and(
      eq(outreachCampaigns.id, campaignId),
      eq(outreachCampaigns.userId, userId)
    ),
  });
  if (!campaign) throw new GoneError("Campaign not found");
  return campaign;
}

function enrichmentSummary(enrichment: unknown): string | null {
  if (!enrichment || typeof enrichment !== "object") return null;
  const record = enrichment as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of [
    "headline",
    "summary",
    "bio",
    "seniority",
    "departments",
    "keywords",
    "newsContext",
    "recentNews",
    "signals",
    "matchReason",
  ]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      parts.push(`${key}: ${value.trim()}`);
    } else if (Array.isArray(value) && value.length) {
      parts.push(`${key}: ${value.slice(0, 5).join(", ")}`);
    }
  }
  return parts.length ? parts.join("; ").slice(0, 800) : null;
}

/**
 * One interaction's contribution to a prior-notes string: the summary, else the raw notes.
 *
 * Cut to 500 characters in SQL because the joined string is cut to 500 afterwards, so no
 * part can contribute more than that — and `raw_notes` on an imported email can be many KB.
 * `left()` counts code points and `.slice()` UTF-16 units; a 500-code-point prefix is at
 * least 500 units long, so the final `.slice(0, 500)` is unchanged. `nullif(…, '')` is the
 * `||` fallback: an empty summary falls through to the raw notes, as it did in JavaScript.
 */
const priorNoteSql = sql<string | null>`left(coalesce(nullif(${interactions.aiSummary}, ''), ${interactions.rawNotes}), 500)`;

function joinPriorNotes(notes: (string | null)[]) {
  return notes.filter(Boolean).join(" | ").slice(0, 500);
}

async function priorNotesForContact(userId: string, contactId: string | null) {
  if (!contactId) return null;
  const db = await getDb();
  const rows = await db
    .select({ note: priorNoteSql })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), eq(interactions.contactId, contactId)))
    .orderBy(desc(interactions.interactionDate))
    .limit(3);
  if (!rows.length) return null;
  return joinPriorNotes(rows.map((row) => row.note));
}

/**
 * Batched form of `priorNotesForContact` for draft generation over a whole prospect
 * list — one `interactions` query instead of one per prospect. Returns a map whose
 * values match `priorNotesForContact`'s per-contact string shape exactly (a contact
 * with no interaction rows simply has no entry, so callers fall back with `?? null`).
 *
 * The three newest per contact are chosen in SQL (`row_number()` over each contact, newest
 * first — the order the single-contact read uses), so only those rows, and only the one
 * column the string is built from, come back. It used to read every interaction of every
 * prospect's contact, whole rows, and keep three each in JavaScript. Scoped to the caller's
 * account like the single-contact read.
 */
async function priorNotesForContacts(userId: string, contactIds: string[]) {
  const byContact = new Map<string, string>();
  if (!contactIds.length) return byContact;
  const db = await getDb();
  const ranked = db
    .select({
      contactId: interactions.contactId,
      note: priorNoteSql.as("note"),
      rn: sql<number>`row_number() over (
        partition by ${interactions.contactId}
        order by ${interactions.interactionDate} desc
      )`.as("rn"),
    })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), inArray(interactions.contactId, contactIds)))
    .as("ranked");
  const rows = await db
    .select({ contactId: ranked.contactId, note: ranked.note })
    .from(ranked)
    .where(sql`${ranked.rn} <= 3`)
    .orderBy(ranked.contactId, ranked.rn);
  const grouped = new Map<string, (string | null)[]>();
  for (const row of rows) {
    const list = grouped.get(row.contactId) ?? [];
    list.push(row.note);
    grouped.set(row.contactId, list);
  }
  for (const [contactId, notes] of grouped) {
    byContact.set(contactId, joinPriorNotes(notes));
  }
  return byContact;
}

/**
 * Every campaign row, with its metrics counted in SQL (`campaignMetricAggregates`) — one row
 * a campaign. The list only ever used the prospect/message tree it used to load to count it:
 * the card shows `metrics.prospectCount` for the prospects it used to `.length`.
 */
export async function listCampaigns() {
  const userId = await requireUserId();
  const db = await getDb();
  const rows = await db
    .select({
      campaign: outreachCampaigns,
      counts: campaignMetricAggregates(new Date()),
    })
    .from(outreachCampaigns)
    .leftJoin(outreachProspects, eq(outreachProspects.campaignId, outreachCampaigns.id))
    .leftJoin(outreachMessages, eq(outreachMessages.prospectId, outreachProspects.id))
    .where(eq(outreachCampaigns.userId, userId))
    .groupBy(outreachCampaigns.id)
    .orderBy(desc(outreachCampaigns.updatedAt), desc(outreachCampaigns.id));

  return rows.map(({ campaign, counts }) => ({
    ...campaign,
    metrics: metricsFromAggregates(counts),
  }));
}

export async function getCampaign(campaignId: string) {
  const userId = await requireUserId();
  const db = await getDb();
  const campaign = await db.query.outreachCampaigns.findFirst({
    where: and(
      eq(outreachCampaigns.id, campaignId),
      eq(outreachCampaigns.userId, userId)
    ),
    with: {
      prospects: {
        orderBy: [desc(outreachProspects.createdAt)],
        with: {
          messages: {
            orderBy: [desc(outreachMessages.updatedAt)],
          },
        },
      },
    },
  });
  if (!campaign) throw new GoneError("Campaign not found");

  // Load warm paths for all organizations in this campaign
  const orgKeys = [
    ...new Set(
      campaign.prospects
        .map((p) => (p.company ? normalizeCompanyKey(p.company) : null))
        .filter((k): k is string => Boolean(k))
    ),
  ];
  const warmPathsMap = await findWarmPaths(userId, orgKeys);
  const warmPathsRecord: Record<string, WarmPath[]> = {};
  for (const [key, paths] of warmPathsMap.entries()) {
    warmPathsRecord[key] = paths;
  }

  // Load user's schools for alumni matching signal
  const userSettingsRow = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { schools: true },
  });
  const userSchools: string[] = (userSettingsRow?.schools || []).filter(Boolean);

  // Ensure each prospect has calculated effectiveness score
  const targetFilters = (campaign.audienceFilters || {});
  const enrichedProspects = campaign.prospects.map((p) => {
    const enrichment = (p.enrichment || {});
    const orgKey = p.company ? normalizeCompanyKey(p.company) : "";
    const paths = orgKey ? warmPathsRecord[orgKey] || [] : [];
    const hasWarmPath = paths.length > 0;

    const prospectAlma = (enrichment.almaMater as string) || "";
    const prospectEdu = (enrichment.education as string) || "";
    const matchedSchool = userSchools.find(
      (s) =>
        s &&
        (prospectAlma.toLowerCase().includes(s.toLowerCase()) ||
          prospectEdu.toLowerCase().includes(s.toLowerCase()))
    );

    let score = enrichment.effectivenessScore as number | undefined;
    let tier = enrichment.priorityTier as "high" | "strong" | "standard" | undefined;
    let reasons = enrichment.scoreReasons as string[] | undefined;

    if (score === undefined || !tier) {
      const breakdown = calculateProspectEffectiveness({
        title: p.title,
        company: p.company,
        email: p.email,
        linkedinUrl: p.linkedinUrl,
        hasWarmPath,
        warmPathCount: paths.length,
        newsContext: (enrichment.newsContext as string) || (enrichment.recentNews as string) || null,
        signals: (enrichment.signals as string[]) || [],
        targetTitles: targetFilters.titles,
        targetCompanies: targetFilters.organizationNames,
      });
      score = breakdown.score;
      tier = breakdown.tier;
      reasons = breakdown.reasons;
    }

    return {
      ...p,
      enrichment: {
        ...enrichment,
        effectivenessScore: score,
        priorityTier: tier,
        scoreReasons: reasons,
        isAlumniMatch: Boolean(matchedSchool),
        matchedSchool: matchedSchool || null,
      },
    };
  });

  const metrics = computeCampaignMetrics(enrichedProspects);
  return {
    ...campaign,
    userSchools,
    prospects: enrichedProspects,
    warmPaths: warmPathsRecord,
    metrics,
    channelBreakdown: computeChannelBreakdown(enrichedProspects),
    stepBreakdown: computeStepBreakdown(enrichedProspects),
  };
}

export async function getOutreachPerformanceSummary() {
  const userId = await requireUserId();
  const db = await getDb();

  // One row of counts a campaign, aggregated in SQL — it used to load every prospect and
  // message of every campaign to count them here. Same order as the outreach list.
  const campaigns = await db
    .select({
      id: outreachCampaigns.id,
      name: outreachCampaigns.name,
      status: outreachCampaigns.status,
      defaultChannel: outreachCampaigns.defaultChannel,
      counts: campaignMetricAggregates(new Date()),
    })
    .from(outreachCampaigns)
    .leftJoin(outreachProspects, eq(outreachProspects.campaignId, outreachCampaigns.id))
    .leftJoin(outreachMessages, eq(outreachMessages.prospectId, outreachProspects.id))
    .where(eq(outreachCampaigns.userId, userId))
    .groupBy(outreachCampaigns.id)
    .orderBy(desc(outreachCampaigns.updatedAt), desc(outreachCampaigns.id));

  const withMetrics = campaigns.map(({ counts, ...campaign }) => ({
    ...campaign,
    metrics: metricsFromAggregates(counts),
  }));

  const ranked = [...withMetrics]
    .filter((c) => c.metrics.sentCount > 0)
    .sort((a, b) => {
      const aRate = a.metrics.successfulReplyRate ?? -1;
      const bRate = b.metrics.successfulReplyRate ?? -1;
      if (bRate !== aRate) return bRate - aRate;
      return b.metrics.positiveReplyCount - a.metrics.positiveReplyCount;
    })
    .slice(0, 5)
    .map((c) => ({
      id: c.id,
      name: c.name,
      metrics: c.metrics,
      defaultChannel: c.defaultChannel,
      status: c.status,
    }));

  const totals = withMetrics.reduce(
    (acc, c) => {
      acc.sent += c.metrics.sentCount;
      acc.bounced += c.metrics.bouncedCount;
      acc.positive += c.metrics.positiveReplyCount;
      acc.replies += c.metrics.replyCount;
      return acc;
    },
    { sent: 0, bounced: 0, positive: 0, replies: 0 }
  );
  const eligible = Math.max(0, totals.sent - totals.bounced);

  return {
    topCampaigns: ranked,
    accountMetrics: {
      sentCount: totals.sent,
      replyCount: totals.replies,
      positiveReplyCount: totals.positive,
      successfulReplyRate: eligible > 0 ? totals.positive / eligible : null,
      campaignCount: campaigns.length,
    },
  };
}

export async function createCampaign(rawInput: {
  name: string;
  audienceQuery: string;
  audienceFilters?: AudienceFilters;
  replyCta?: string | null;
  sequenceSteps?: SequenceStep[];
}) {
  const parsed = parseInput(createCampaignInputSchema, rawInput, "outreach.createCampaign");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  const db = await getDb();

  const filters =
    input.audienceFilters ??
    (input.audienceQuery.trim()
      ? await parseAudienceToFilters(userId, input.audienceQuery)
      : {});

  const [campaign] = await db
    .insert(outreachCampaigns)
    .values({
      userId,
      name: input.name.trim() || "Untitled campaign",
      audienceQuery: input.audienceQuery.trim(),
      audienceFilters: filters,
      replyCta: input.replyCta ?? null,
      sequenceSteps: (input.sequenceSteps ?? []) as OutreachSequenceStep[],
      status: "draft",
    })
    .returning();

  revalidatePath("/outreach");
  return campaign;
}

function campaignText(value: unknown, nullable: boolean): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null && nullable) return null;
  if (typeof value !== "string") throw new UserFacingError("That change didn’t save — reload the page and try again");
  return value.slice(0, CAMPAIGN_TEXT_MAX);
}

function pickCampaignFields(input: Record<string, unknown>) {
  const fields: {
    name?: string;
    audienceQuery?: string;
    messageIntent?: string | null;
    replyCta?: string | null;
    tone?: string;
    defaultChannel?: OutreachChannel;
    status?: string;
  } = {};
  const name = campaignText(input.name, false);
  if (name !== undefined) fields.name = name ?? "";
  const audienceQuery = campaignText(input.audienceQuery, false);
  if (audienceQuery !== undefined) fields.audienceQuery = audienceQuery ?? "";
  const messageIntent = campaignText(input.messageIntent, true);
  if (messageIntent !== undefined) fields.messageIntent = messageIntent;
  const replyCta = campaignText(input.replyCta, true);
  if (replyCta !== undefined) fields.replyCta = replyCta;
  const tone = campaignText(input.tone, false);
  if (tone !== undefined) fields.tone = (tone ?? "").slice(0, 64);
  const status = campaignText(input.status, false);
  if (status !== undefined) fields.status = (status ?? "").slice(0, 32);
  if (input.defaultChannel !== undefined) {
    if (!OUTREACH_CHANNELS.includes(input.defaultChannel as OutreachChannel)) {
      throw new UserFacingError("That change didn’t save — reload the page and try again");
    }
    fields.defaultChannel = input.defaultChannel as OutreachChannel;
  }
  return fields;
}

export async function updateCampaign(
  campaignId: string,
  rawInput: {
    name?: string;
    audienceQuery?: string;
    audienceFilters?: AudienceFilters;
    messageIntent?: string | null;
    replyCta?: string | null;
    tone?: string;
    defaultChannel?: OutreachChannel;
    status?: string;
    sequenceSteps?: SequenceStep[];
    reparseAudience?: boolean;
  }
) {
  const parsed = parseInput(updateCampaignInputSchema, rawInput, "outreach.updateCampaign");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, campaignId);
  const db = await getDb();

  const { reparseAudience, sequenceSteps, audienceFilters } = input;
  // Allowlisted, never spread: every export here is a public POST endpoint, and spreading
  // the argument into `.set()` let a caller write any real column — `userId` included,
  // which moved a campaign and its drafts into another account.
  const fields = pickCampaignFields(input);
  const patch: Record<string, unknown> = {
    ...fields,
    updatedAt: new Date(),
  };

  if (sequenceSteps !== undefined) {
    if (!Array.isArray(sequenceSteps) || sequenceSteps.length > MAX_SEQUENCE_STEPS) {
      throw new UserFacingError(`A sequence can have at most ${MAX_SEQUENCE_STEPS} steps`);
    }
    patch.sequenceSteps = sequenceSteps;
  }

  if (audienceFilters !== undefined) {
    patch.audienceFilters = audienceFilters;
  } else if (fields.audienceQuery !== undefined && reparseAudience !== false) {
    patch.audienceFilters = fields.audienceQuery.trim()
      ? await parseAudienceToFilters(userId, fields.audienceQuery)
      : {};
  }

  const [updated] = await db
    .update(outreachCampaigns)
    .set(patch)
    .where(and(eq(outreachCampaigns.id, campaignId), eq(outreachCampaigns.userId, userId)))
    .returning();

  revalidatePath("/outreach");
  revalidatePath(`/outreach/${campaignId}`);
  return updated;
}

/** Returned as data so the hosted-Apollo daily cap copy survives the action boundary. */
export async function searchProspects(campaignId: string, page = 1) {
  return asActionResult(() => searchProspectsCore(campaignId, page));
}

async function searchProspectsCore(campaignId: string, _page = 1) {
  const userId = await requireOutreachUser();
  const campaign = await requireCampaign(userId, campaignId);
  const db = await getDb();

  const filters = (campaign.audienceFilters ?? {});
  const targetCompany = filters.organizationNames?.[0] || undefined;
  const targetTitles = filters.titles?.length ? filters.titles : undefined;

  // Primary campaign discovery powered by BrightData Web Scraper
  const bdResult = await searchPeopleWithBrightData(userId, {
    titles: targetTitles,
    company: targetCompany,
    locations: filters.locations,
    industries: filters.industries,
    skills: filters.keywords ? [filters.keywords] : undefined,
    query: campaign.audienceQuery || undefined,
    limit: 8,
  });

  const isDemo = !bdResult.isLive || bdResult.candidates.some((c) => c.source === "preview_simulation");
  const source: OutreachSearchSource = isDemo ? "demo" : "brightdata";
  const total = bdResult.candidates.length;

  // Nobody found: say why and leave the campaign as it was. The search no longer invents
  // people to fill an empty result, so there is nothing to store.
  if (total === 0) {
    return {
      imported: 0,
      matched: 0,
      mismatched: 0,
      total: 0,
      source,
      message: bdResult.message ?? "No matching people found.",
      ref: bdResult.ref,
    };
  }

  const prospects: NormalizedProspect[] = bdResult.candidates.map((c) => {
    // Only an address a provider returned; never one guessed from the name and company.
    const email = isDemo ? null : (((c as { email?: string }).email) ?? null);

    return {
      // Stable across searches (c.id embeds a timestamp) so the re-run upsert matches.
      externalId: `bd-${crypto
        .createHash("sha256")
        .update(`${c.linkedinUrl || ""}|${c.fullName}|${c.company}`.toLowerCase())
        .digest("hex")
        .slice(0, 24)}`,
      fullName: c.fullName,
      title: c.title,
      company: c.company,
      email,
      phone: null,
      linkedinUrl: c.linkedinUrl,
      location: c.location,
      enrichment: {
        avatarUrl: c.avatarUrl,
        headline: c.summary,
        summary: c.summary,
        matchReason: c.matchReason,
        recentNews: c.recentNews,
        newsContext: c.recentNews || null,
        signals: c.signals || [],
        education: c.education || null,
        almaMater: c.almaMater || null,
        source: c.source,
        demo: isDemo,
      },
    };
  });

  let matched = 0;
  let mismatched = 0;

  // One multi-row upsert instead of one per prospect (each is its own HTTPS round trip on
  // neon-http). Keyed by `externalId` because Postgres refuses an ON CONFLICT statement
  // that touches the same conflict row twice; the last occurrence wins, which is what the
  // old insert-then-update sequence left behind. The first occurrence keeps its slot, so
  // a new row gets the `created_at` rank it would have had.
  const rowsByExternalId = new Map<
    string,
    { slot: number; values: Omit<typeof outreachProspects.$inferInsert, "createdAt"> }
  >();

  prospects.forEach((prospect, index) => {
    const matchesOrg = companyMatchesOrganizations(
      prospect.company,
      filters.organizationNames
    );
    const isDemo = source === "demo" || Boolean(prospect.enrichment?.demo);
    const status = prospectSearchStatus({ matchesOrg, isDemo });
    if (matchesOrg) matched += 1;
    else mismatched += 1;

    const effectiveness = calculateProspectEffectiveness({
      title: prospect.title,
      company: prospect.company,
      email: prospect.email,
      linkedinUrl: prospect.linkedinUrl,
      newsContext: (prospect.enrichment?.newsContext as string) || (prospect.enrichment?.recentNews as string) || null,
      signals: (prospect.enrichment?.signals as string[]) || [],
      targetTitles: filters.titles,
      targetCompanies: filters.organizationNames,
    });

    const slot = rowsByExternalId.get(prospect.externalId)?.slot ?? index;
    rowsByExternalId.set(prospect.externalId, {
      slot,
      values: {
        campaignId,
        externalId: prospect.externalId,
        fullName: prospect.fullName,
        title: prospect.title,
        company: prospect.company,
        email: prospect.email,
        phone: prospect.phone,
        linkedinUrl: prospect.linkedinUrl,
        location: prospect.location,
        enrichment: {
          ...prospect.enrichment,
          demo: isDemo,
          companyMismatch: !matchesOrg,
          effectivenessScore: effectiveness.score,
          priorityTier: effectiveness.tier,
          scoreReasons: effectiveness.reasons,
        },
        status,
      },
    });
  });

  if (rowsByExternalId.size) {
    await db
      .insert(outreachProspects)
      .values(
        [...rowsByExternalId.values()].map(({ slot, values }) => ({
          ...values,
          // One statement means one `now()` for every row, where the per-row inserts each
          // got their own and the campaign page's `created_at desc` order followed the
          // search order. A microsecond per slot keeps that order deterministic.
          createdAt: sql`now() + ${slot}::integer * interval '1 microsecond'`,
        }))
      )
      .onConflictDoUpdate({
        target: [outreachProspects.campaignId, outreachProspects.externalId],
        set: {
          fullName: sql`excluded.full_name`,
          title: sql`excluded.title`,
          company: sql`excluded.company`,
          email: sql`excluded.email`,
          phone: sql`excluded.phone`,
          linkedinUrl: sql`excluded.linkedin_url`,
          location: sql`excluded.location`,
          enrichment: sql`excluded.enrichment`,
          status: sql`excluded.status`,
          updatedAt: new Date(),
        },
      });
  }

  await db
    .update(outreachCampaigns)
    .set({
      status: "active",
      lastSearchSource: source,
      updatedAt: new Date(),
    })
    .where(eq(outreachCampaigns.id, campaignId));

  revalidatePath(`/outreach/${campaignId}`);
  return {
    imported: prospects.length,
    matched,
    mismatched,
    total,
    source,
    message: null as string | null,
  };
}

/** Counts a key the user saved in Settings, not only the deployment's own. */
export async function getOutreachBrightDataStatus() {
  const userId = await requireOutreachUser();
  const config = await getEffectiveBrightDataConfig(userId);
  return {
    isConfigured: config.isConfigured,
    zone: config.zone,
  };
}

export async function getOutreachApolloStatus() {
  const userId = await requireUserId();
  return { hasApollo: await userHasApolloKey(userId) };
}

export async function updateProspectSelection(rawInput: {
  campaignId: string;
  prospectIds: string[];
  status: "selected" | "excluded" | "suggested";
}) {
  const parsed = parseInput(prospectSelectionInputSchema, rawInput, "outreach.updateProspectSelection");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, input.campaignId);
  const db = await getDb();

  await db
    .update(outreachProspects)
    .set({ status: input.status, updatedAt: new Date() })
    .where(
      and(
        eq(outreachProspects.campaignId, input.campaignId),
        inArray(outreachProspects.id, input.prospectIds)
      )
    );

  revalidatePath(`/outreach/${input.campaignId}`);
  return { ok: true };
}

async function upsertMessageForProspect(
  prospectId: string,
  channel: OutreachChannel,
  draft: { subject: string | null; body: string },
  options?: {
    stepIndex?: number;
    parentMessageId?: string | null;
    scheduledFor?: Date | null;
    status?: OutreachMessageStatus;
  }
) {
  const db = await getDb();
  const stepIndex = options?.stepIndex ?? 0;

  const existing = await db.query.outreachMessages.findFirst({
    where: and(
      eq(outreachMessages.prospectId, prospectId),
      eq(outreachMessages.channel, channel),
      eq(outreachMessages.stepIndex, stepIndex)
    ),
  });

  if (existing) {
    const [updated] = await db
      .update(outreachMessages)
      .set({
        subject: draft.subject,
        body: draft.body,
        aiBody: draft.body,
        status: options?.status ?? "generated",
        parentMessageId: options?.parentMessageId ?? existing.parentMessageId,
        scheduledFor: options?.scheduledFor ?? existing.scheduledFor,
        updatedAt: new Date(),
      })
      .where(eq(outreachMessages.id, existing.id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(outreachMessages)
    .values({
      prospectId,
      channel,
      subject: draft.subject,
      body: draft.body,
      aiBody: draft.body,
      status: options?.status ?? "generated",
      stepIndex,
      parentMessageId: options?.parentMessageId ?? null,
      scheduledFor: options?.scheduledFor ?? null,
    })
    .returning();
  return created;
}

/**
 * Set-based `upsertMessageForProspect` for the first step of many prospects at once, with
 * its default options: one read of the existing step-0 messages, then the inserts and the
 * updates together in one `runAtomicWrite` (a single request on neon-http) instead of a
 * find plus a write per prospect. There is no unique index on (prospect, channel, step),
 * so like `findFirst` it updates the first row it finds per prospect. Returns the count.
 */
async function upsertFirstStepMessages(
  items: Array<{ prospectId: string; draft: { subject: string | null; body: string } }>,
  channel: OutreachChannel
) {
  if (!items.length) return 0;
  const db = await getDb();

  const existingRows = await db
    .select({ id: outreachMessages.id, prospectId: outreachMessages.prospectId })
    .from(outreachMessages)
    .where(
      and(
        inArray(
          outreachMessages.prospectId,
          items.map((item) => item.prospectId)
        ),
        eq(outreachMessages.channel, channel),
        eq(outreachMessages.stepIndex, 0)
      )
    );
  const existingByProspect = new Map<string, string>();
  for (const row of existingRows) {
    if (!existingByProspect.has(row.prospectId)) {
      existingByProspect.set(row.prospectId, row.id);
    }
  }

  const updates: SQL[] = [];
  const inserts: Array<typeof outreachMessages.$inferInsert> = [];
  for (const { prospectId, draft } of items) {
    const existingId = existingByProspect.get(prospectId);
    if (existingId) {
      updates.push(
        sql`(${existingId}::uuid, ${draft.subject}::text, ${draft.body}::text)`
      );
    } else {
      inserts.push({
        prospectId,
        channel,
        subject: draft.subject,
        body: draft.body,
        aiBody: draft.body,
        status: "generated",
        stepIndex: 0,
        parentMessageId: null,
        scheduledFor: null,
      });
    }
  }

  const updatedAt = new Date();
  await runAtomicWrite(db, (tx) => {
    const statements: AtomicStatement[] = [];
    if (inserts.length) {
      statements.push(tx.insert(outreachMessages).values(inserts));
    }
    if (updates.length) {
      // parent_message_id and scheduled_for are left alone: the per-row form kept the
      // existing values when no options were passed.
      statements.push(
        tx.execute(sql`
          UPDATE outreach_messages AS m
             SET subject = v.subject,
                 body = v.body,
                 ai_body = v.body,
                 status = 'generated',
                 updated_at = ${updatedAt}
            FROM (VALUES ${sql.join(updates, sql`, `)}) AS v(id, subject, body)
           WHERE m.id = v.id
        `)
      );
    }
    return statements;
  });

  return items.length;
}

function isLowSignalProspect(
  prospect: {
    title: string | null;
    company: string | null;
    email: string | null;
    phone: string | null;
    linkedinUrl: string | null;
  },
  channel: OutreachChannel
) {
  const hasIdentity = Boolean(prospect.title?.trim() || prospect.company?.trim());
  if (!hasIdentity) return true;
  if (channel === "email") return !prospect.email;
  if (channel === "sms") return !prospect.phone;
  return !prospect.linkedinUrl;
}

export async function generateOutreachDrafts(rawInput: {
  campaignId: string;
  prospectIds?: string[];
  channel?: OutreachChannel;
  templateSeed?: string;
  excludeLowSignal?: boolean;
}) {
  const parsed = parseInput(generateDraftsInputSchema, rawInput, "outreach.generateOutreachDrafts");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  const campaign = await requireCampaign(userId, input.campaignId);
  const db = await getDb();
  const goals = await listActiveGoalTexts();
  const writingInstructions = await loadWritingInstructions(userId);
  // Learn how they write from their sent mail, once, after the draft is on its way.
  deferStyleProfileBuild(userId);

  const channel = (input.channel ||
    campaign.defaultChannel ||
    "email") as OutreachChannel;

  const prospects = await db.query.outreachProspects.findMany({
    where: and(
      eq(outreachProspects.campaignId, input.campaignId),
      input.prospectIds?.length
        ? inArray(outreachProspects.id, input.prospectIds)
        : eq(outreachProspects.status, "selected")
    ),
  });

  let targetProspects = prospects.length
    ? prospects
    : await db.query.outreachProspects.findMany({
        where: and(
          eq(outreachProspects.campaignId, input.campaignId),
          inArray(outreachProspects.status, ["selected", "suggested"])
        ),
      });

  if (input.excludeLowSignal !== false) {
    const strong = targetProspects.filter(
      (p) => !isLowSignalProspect(p, channel)
    );
    if (strong.length) targetProspects = strong;
  }

  if (!targetProspects.length) {
    throw new Error("No prospects selected for draft generation.");
  }

  const priorNotesByContact = await priorNotesForContacts(
    userId,
    targetProspects
      .map((p) => p.contactId)
      .filter((id): id is string => Boolean(id))
  );

  const draftInputs = await Promise.all(
    targetProspects.map(async (prospect, index) => ({
      channel,
      tone: campaign.tone || "professional",
      messageIntent:
        campaign.messageIntent || campaign.audienceQuery || "Introduce myself",
      audienceQuery: campaign.audienceQuery,
      replyCta: campaign.replyCta,
      userGoals: goals,
      prospect: {
        fullName: prospect.fullName,
        title: prospect.title,
        company: prospect.company,
        location: prospect.location,
        enrichmentSummary: enrichmentSummary(prospect.enrichment),
        priorNotes: prospect.contactId
          ? (priorNotesByContact.get(prospect.contactId) ?? null)
          : null,
      },
      templateSeed: input.templateSeed,
      variationHint: `Variant ${index + 1} of ${targetProspects.length}`,
      writingInstructions,
    }))
  );

  const drafts = await generateOutreachDraftsBatch(userId, draftInputs);

  // A prospect whose draft failed is simply not drafted; the rest still are.
  const generated = await upsertFirstStepMessages(
    targetProspects.flatMap((prospect, i) => {
      const draft = drafts[i];
      return draft ? [{ prospectId: prospect.id, draft }] : [];
    }),
    channel
  );

  await db
    .update(outreachCampaigns)
    .set({ defaultChannel: channel, updatedAt: new Date() })
    .where(eq(outreachCampaigns.id, input.campaignId));

  revalidatePath(`/outreach/${input.campaignId}`);
  return { generated };
}

export async function regenerateOutreachDraft(rawInput: {
  campaignId: string;
  prospectId: string;
  channel?: OutreachChannel;
  stepIndex?: number;
}) {
  const parsed = parseInput(regenerateDraftInputSchema, rawInput, "outreach.regenerateOutreachDraft");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  const campaign = await requireCampaign(userId, input.campaignId);
  const db = await getDb();
  const goals = await listActiveGoalTexts();
  const writingInstructions = await loadWritingInstructions(userId);

  const prospect = await db.query.outreachProspects.findFirst({
    where: and(
      eq(outreachProspects.id, input.prospectId),
      eq(outreachProspects.campaignId, input.campaignId)
    ),
    with: {
      messages: {
        orderBy: [desc(outreachMessages.stepIndex)],
      },
    },
  });
  if (!prospect) throw new Error("Prospect not found");

  const channel = (input.channel ||
    campaign.defaultChannel ||
    "email") as OutreachChannel;
  const stepIndex = input.stepIndex ?? 0;
  const previous = prospect.messages.find(
    (m) => (m.stepIndex ?? 0) === stepIndex - 1
  );

  const draft = await generateOutreachDraft(userId, {
    channel,
    tone: campaign.tone || "professional",
    messageIntent:
      campaign.messageIntent || campaign.audienceQuery || "Introduce myself",
    audienceQuery: campaign.audienceQuery,
    replyCta: campaign.replyCta,
    userGoals: goals,
    prospect: {
      fullName: prospect.fullName,
      title: prospect.title,
      company: prospect.company,
      location: prospect.location,
      enrichmentSummary: enrichmentSummary(prospect.enrichment),
      priorNotes: await priorNotesForContact(userId, prospect.contactId),
    },
    stepIndex,
    lastStep: stepIndex > 0 && stepIndex >= ((campaign.sequenceSteps ?? []) as SequenceStep[]).length,
    previousBody: previous?.body,
    previousSubject: previous?.subject,
    writingInstructions,
  });

  const message = await upsertMessageForProspect(prospect.id, channel, draft, {
    stepIndex,
    parentMessageId: previous?.id ?? null,
  });
  revalidatePath(`/outreach/${input.campaignId}`);
  return message;
}

export async function updateOutreachMessage(rawInput: {
  messageId: string;
  subject?: string | null;
  body?: string;
}) {
  const parsed = parseInput(updateMessageInputSchema, rawInput, "outreach.updateOutreachMessage");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  const changed = await updateOutreachDraftForUser(userId, input);
  if (!changed) throw new Error("Message not found");
  revalidatePath(`/outreach/${changed.campaignId}`);
  return changed.after;
}

async function maybeLogOutreachInteraction(
  userId: string,
  prospect: {
    contactId: string | null;
    campaignId: string;
  },
  channel: OutreachChannel,
  body: string,
  action: string,
  externalId?: string
) {
  if (!prospect.contactId) return;

  await logInteractionForUser(userId, {
    externalId,
    contactId: prospect.contactId,
    interactionType: "outreach",
    source: `outreach:${channel}`,
    rawNotes: body,
    aiSummary: `Outreach ${action} via ${channel} (campaign ${prospect.campaignId})`,
  });
}

export async function markMessageAction(rawInput: {
  messageId: string;
  status: Extract<OutreachMessageStatus, "copied" | "opened">;
}) {
  // The status is written to the message as is: unchecked, a post could mark it "sent".
  const parsed = parseInput(markMessageInputSchema, rawInput, "outreach.markMessageAction");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  const db = await getDb();

  const message = await db.query.outreachMessages.findFirst({
    where: eq(outreachMessages.id, input.messageId),
    with: {
      prospect: {
        with: { campaign: true },
      },
    },
  });

  if (!message || message.prospect.campaign.userId !== userId) {
    throw new Error("Message not found");
  }

  // Copying or reopening a delivered message must not walk it back from "sent", or log its
  // interaction and schedule its follow-up a second time.
  if (isDeliveredMessage(message)) return null;

  const now = new Date();
  const [updated] = await db
    .update(outreachMessages)
    .set({
      status: input.status,
      lastActionAt: now,
      updatedAt: now,
      ...(input.status === "opened" && !message.sentAt ? { sentAt: now } : {}),
    })
    .where(eq(outreachMessages.id, input.messageId))
    .returning();

  if (input.status === "opened") {
    await db
      .update(outreachProspects)
      .set({ status: "contacted", updatedAt: now })
      .where(eq(outreachProspects.id, message.prospectId));

    await maybeLogOutreachInteraction(
      userId,
      {
        contactId: message.prospect.contactId,
        campaignId: message.prospect.campaignId,
      },
      message.channel as OutreachChannel,
      message.body,
      input.status
    );

    await scheduleNextFollowUpIfNeeded({
      campaignId: message.prospect.campaignId,
      prospectId: message.prospectId,
      parentMessage: updated,
    });
  }

  revalidatePath(`/outreach/${message.prospect.campaignId}`);
  revalidatePath("/outreach");
  return updated;
}

export async function logMessageOutcome(rawInput: {
  messageId: string;
  outcome: OutreachMessageOutcome;
  notes?: string | null;
}) {
  const parsed = parseInput(logOutcomeInputSchema, rawInput, "outreach.logMessageOutcome");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  // The writes — message, prospect, skipped follow-ups, the contact's interaction — are in
  // `logMessageOutcomeForUser`, shared with chat.
  const logged = await logMessageOutcomeForUser(userId, input);
  if (!logged) throw new Error("Message not found");
  if (logged.contactId) {
    revalidatePath(`/contacts/${logged.contactId}`);
    revalidatePath("/graph");
  }
  revalidatePath(`/outreach/${logged.campaignId}`);
  revalidatePath("/outreach");
  revalidatePath("/dashboard");
  return logged.message;
}

async function scheduleNextFollowUpIfNeeded(input: {
  campaignId: string;
  prospectId: string;
  parentMessage: {
    id: string;
    channel: string;
    stepIndex: number | null;
    sentAt: Date | null;
  };
}) {
  const db = await getDb();
  const campaign = await db.query.outreachCampaigns.findFirst({
    where: eq(outreachCampaigns.id, input.campaignId),
  });
  if (!campaign) return;

  const steps = (campaign.sequenceSteps ?? []) as SequenceStep[];
  if (!steps.length) return;

  const currentStep = input.parentMessage.stepIndex ?? 0;
  const nextStepIndex = currentStep + 1;
  const nextStep = steps[nextStepIndex - 1];
  if (!nextStep) return;

  const existing = await db.query.outreachMessages.findFirst({
    where: and(
      eq(outreachMessages.prospectId, input.prospectId),
      eq(outreachMessages.stepIndex, nextStepIndex)
    ),
  });
  if (existing) return;

  const base = input.parentMessage.sentAt
    ? new Date(input.parentMessage.sentAt)
    : new Date();
  const scheduledFor = new Date(base);
  scheduledFor.setDate(scheduledFor.getDate() + (nextStep.delayDays || 3));

  await db.insert(outreachMessages).values({
    prospectId: input.prospectId,
    channel: input.parentMessage.channel,
    subject: null,
    body: "",
    status: "scheduled",
    stepIndex: nextStepIndex,
    parentMessageId: input.parentMessage.id,
    scheduledFor,
  });
}

export async function generateDueFollowUps(campaignId: string) {
  const userId = await requireOutreachUser();
  const campaign = await requireCampaign(userId, campaignId);
  const db = await getDb();
  const goals = await listActiveGoalTexts();
  const writingInstructions = await loadWritingInstructions(userId);
  const now = new Date();

  const campaignProspectIds = await db.query.outreachProspects.findMany({
    where: eq(outreachProspects.campaignId, campaignId),
    columns: { id: true },
  });

  const due = campaignProspectIds.length
    ? await db.query.outreachMessages.findMany({
        where: and(
          eq(outreachMessages.status, "scheduled"),
          lte(outreachMessages.scheduledFor, now),
          inArray(
            outreachMessages.prospectId,
            campaignProspectIds.map((p) => p.id)
          )
        ),
        with: {
          prospect: true,
        },
      })
    : [];

  // Kept as a defensive no-op check, cheap insurance against the `with: { prospect }`
  // join ever returning a row outside the campaign-scoped prospect id set above.
  const dueForCampaign = due.filter((m) => m.prospect.campaignId === campaignId);
  let generated = 0;

  // Everything the loop below reads, read once up front instead of per due message. The
  // loop only writes status/subject/body — never `outcome` or interactions — so the one
  // thing it can change is a parent's body; `parentBodies` is kept current so a step whose
  // parent was generated earlier in this same pass still sees that new body.
  const dueProspectIds = [...new Set(dueForCampaign.map((m) => m.prospectId))];
  const parentIds = [
    ...new Set(
      dueForCampaign
        .map((m) => m.parentMessageId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const [repliedRows, parentRows, priorNotesByContact] = await Promise.all([
    dueProspectIds.length
      ? db
          .selectDistinct({ prospectId: outreachMessages.prospectId })
          .from(outreachMessages)
          .where(
            and(
              inArray(outreachMessages.prospectId, dueProspectIds),
              sql`${outreachMessages.outcome} is not null`
            )
          )
      : [],
    parentIds.length
      ? db
          .select({ id: outreachMessages.id, body: outreachMessages.body, subject: outreachMessages.subject })
          .from(outreachMessages)
          .where(inArray(outreachMessages.id, parentIds))
      : [],
    priorNotesForContacts(userId, [
      ...new Set(
        dueForCampaign
          .map((m) => m.prospect.contactId)
          .filter((id): id is string => Boolean(id))
      ),
    ]),
  ]);
  const repliedProspects = new Set(repliedRows.map((row) => row.prospectId));
  const parentBodies = new Map(parentRows.map((row) => [row.id, row.body]));
  const parentSubjects = new Map(parentRows.map((row) => [row.id, row.subject]));

  const skippedIds: string[] = [];
  const toGenerate: typeof dueForCampaign = [];
  for (const message of dueForCampaign) {
    if (
      message.prospect.status === "interested" ||
      message.prospect.status === "not_interested" ||
      message.prospect.status === "replied" ||
      repliedProspects.has(message.prospectId)
    ) {
      skippedIds.push(message.id);
    } else {
      toGenerate.push(message);
    }
  }

  // Decided entirely from the reads above, so one statement before the model calls
  // rather than one per skipped message inside the loop.
  if (skippedIds.length) {
    await db
      .update(outreachMessages)
      .set({ status: "skipped", updatedAt: now })
      .where(inArray(outreachMessages.id, skippedIds));
  }

  // Bounded: this runs inside one server action, each draft up to a model deadline long. What
  // is not reached stays due and is picked up by the next call.
  const startedAt = Date.now();
  const failures: unknown[] = [];
  for (const message of toGenerate.slice(0, DUE_FOLLOWUPS_PER_CALL)) {
    if (Date.now() - startedAt > DUE_FOLLOWUPS_BUDGET_MS) break;
    const steps = (campaign.sequenceSteps ?? []) as SequenceStep[];
    const step = steps[(message.stepIndex ?? 1) - 1];
    const channel = message.channel as OutreachChannel;

    let draft: Awaited<ReturnType<typeof generateOutreachDraft>>;
    try {
      draft = await generateOutreachDraft(userId, {
      channel,
      tone: campaign.tone || "professional",
      messageIntent:
        step?.intent ||
        campaign.messageIntent ||
        campaign.audienceQuery ||
        "Follow up",
      audienceQuery: campaign.audienceQuery,
      replyCta: campaign.replyCta,
      userGoals: goals,
      prospect: {
        fullName: message.prospect.fullName,
        title: message.prospect.title,
        company: message.prospect.company,
        location: message.prospect.location,
        enrichmentSummary: enrichmentSummary(message.prospect.enrichment),
        priorNotes: message.prospect.contactId
          ? (priorNotesByContact.get(message.prospect.contactId) ?? null)
          : null,
      },
      stepIndex: message.stepIndex ?? 1,
      lastStep: (message.stepIndex ?? 1) >= steps.length,
      previousBody: message.parentMessageId
        ? parentBodies.get(message.parentMessageId)
        : undefined,
      previousSubject: message.parentMessageId ? parentSubjects.get(message.parentMessageId) : undefined,
      writingInstructions,
      });
    } catch (err) {
      // A key-level failure repeats for every remaining message; stop, and say why if nothing
      // was drafted. Anything else costs this one message its draft this time.
      const kind = classifyAiError(err);
      if (kind === "auth" || kind === "quota" || kind === "rate_limit") {
        if (generated === 0) throw err;
        break;
      }
      failures.push(err);
      continue;
    }

    await db
      .update(outreachMessages)
      .set({
        subject: draft.subject,
        body: draft.body,
        aiBody: draft.body,
        status: "generated",
        updatedAt: now,
      })
      .where(eq(outreachMessages.id, message.id));
    if (parentBodies.has(message.id)) parentBodies.set(message.id, draft.body);
    if (parentSubjects.has(message.id)) parentSubjects.set(message.id, draft.subject);
    generated += 1;
  }

  const fault = firstFault(failures);
  if (fault) {
    reportError(fault, {
      where: "action.outreach.follow-ups",
      level: "warning",
      userId,
      extra: { campaignId, generated },
      // With some written, nobody read of a failure.
      words: generated ? undefined : "No follow-ups are due",
      seen: !generated || undefined,
    });
  }
  revalidatePath(`/outreach/${campaignId}`);
  return { generated };
}

/**
 * Returns the refusal as data: a thrown message is a digest in production, and "this is a
 * sample prospect" is exactly the sentence the person needs to read.
 */
export async function sendOutreachMessageAction(messageId: string) {
  return asActionResult(() => sendOutreachMessageNow(messageId), "outreach.send", await currentUserId());
}

/**
 * The earlier step a follow-up replies to, when it went out as an email (`OutreachThread`).
 * A row with neither id was sent through Resend, or before Orbit kept ids: its delivery id is
 * tried as a Resend id, and a miss only costs the threading.
 */
async function threadOf(parentMessageId: string | null): Promise<OutreachThread | null> {
  if (!parentMessageId) return null;
  const db = await getDb();
  const parent = await db.query.outreachMessages.findFirst({
    where: eq(outreachMessages.id, parentMessageId),
    columns: { channel: true, status: true, deliveryId: true, rfcMessageId: true, providerThreadId: true },
  });
  if (!parent || parent.channel !== "email" || parent.status !== "sent") return null;
  const known = Boolean(parent.rfcMessageId || parent.providerThreadId);
  return { rfcMessageId: parent.rfcMessageId, threadId: parent.providerThreadId, resendId: known ? null : parent.deliveryId };
}

/**
 * A sent campaign message whose text was edited from what Orbit drafted: kept to learn the edits
 * made again and again (`@/lib/draft-edits`). Never throws; the send already happened.
 */
async function recordOutreachEdit(userId: string, aiBody: string | null, body: string, channel: OutreachChannel) {
  if (!aiBody) return;
  try {
    const kind = channel === "email" ? "email" : channel === "linkedin" ? "linkedin" : "other";
    if (await recordDraftEdit(userId, { surface: "outreach", kind, aiText: aiBody, finalText: body })) deferEditLearning(userId);
  } catch {
    // Learning is a bonus; a failed record costs nothing the person can see.
  }
}

/** The send itself. Throws; `bulkSendOutreach` catches per message. */
async function sendOutreachMessageNow(messageId: string) {
  const userId = await requireOutreachUser();
  const db = await getDb();

  const message = await db.query.outreachMessages.findFirst({
    where: eq(outreachMessages.id, messageId),
    with: {
      prospect: {
        with: { campaign: true },
      },
    },
  });

  if (!message || message.prospect.campaign.userId !== userId) {
    throw new GoneError("Message not found");
  }

  // Before anything else, and outside the try below: a refusal is not a failed send, so
  // the draft must not be marked "failed".
  if (isDemoProspect(message.prospect)) {
    throw new UserFacingError(DEMO_PROSPECT_SEND_MESSAGE);
  }

  // A delivered message is never sent twice. The bulk bar and a stale tab can both still
  // point at one. Outside the try below: a refusal is not a failed send.
  // ponytail: check-then-send, so two concurrent sends can still both pass; a conditional
  // UPDATE claiming the row only while it is undelivered is the upgrade.
  if (isDeliveredMessage(message)) {
    throw new UserFacingError(ALREADY_SENT_MESSAGE);
  }

  const quality = assessOutreachQuality([
    {
      messageId: message.id,
      prospectId: message.prospectId,
      prospectName: message.prospect.fullName,
      channel: message.channel as OutreachChannel,
      subject: message.subject,
      body: message.body,
      isDemo: false,
    },
  ]);
  if (quality.blocking.length) {
    // Deliberate wording, so `friendlyError` lets it through where it is caught on the
    // server — the per-message loop in `bulkSendOutreach`.
    throw new UserFacingError(quality.blocking[0].message);
  }

  const channel = message.channel as OutreachChannel;
  const now = new Date();

  try {
    const result = await sendOutreachMessage({
      userId,
      channel,
      toEmail: message.prospect.email,
      toPhone: message.prospect.phone,
      subject: message.subject,
      body: message.body,
      inThread: await threadOf(message.parentMessageId),
    });

    const [updated] = await db
      .update(outreachMessages)
      .set({
        status: "sent",
        sentAt: now,
        lastActionAt: now,
        deliveryId: result.deliveryId,
        rfcMessageId: result.rfcMessageId ?? null,
        providerThreadId: result.threadId ?? null,
        errorMessage: null,
        updatedAt: now,
      })
      .where(eq(outreachMessages.id, messageId))
      .returning();
    await recordOutreachEdit(userId, message.aiBody, message.body, channel);

    await db
      .update(outreachProspects)
      .set({ status: "contacted", updatedAt: now })
      .where(eq(outreachProspects.id, message.prospectId));

    await maybeLogOutreachInteraction(
      userId,
      {
        contactId: message.prospect.contactId,
        campaignId: message.prospect.campaignId,
      },
      channel,
      message.body,
      "sent",
      outreachInteractionExternalId(message.id)
    );

    await scheduleNextFollowUpIfNeeded({
      campaignId: message.prospect.campaignId,
      prospectId: message.prospectId,
      parentMessage: updated,
    });

    revalidatePath(`/outreach/${message.prospect.campaignId}`);
    revalidatePath("/outreach");
    return updated;
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Send failed";
    await db
      .update(outreachMessages)
      .set({
        status: "failed",
        errorMessage,
        lastActionAt: now,
        updatedAt: now,
      })
      .where(eq(outreachMessages.id, messageId));
    throw err;
  }
}

/**
 * The requested messages that belong to this campaign — and so, because the campaign was
 * already checked against the caller, to this user. An id from anywhere else is dropped
 * silently rather than refused, so the answer cannot confirm that a guessed id exists.
 */
async function campaignMessages(campaignId: string, messageIds: string[]) {
  if (messageIds.length === 0) return [];
  const db = await getDb();
  return db.query.outreachMessages.findMany({
    where: and(
      inArray(outreachMessages.id, messageIds),
      inArray(
        outreachMessages.prospectId,
        db
          .select({ id: outreachProspects.id })
          .from(outreachProspects)
          .where(eq(outreachProspects.campaignId, campaignId))
      )
    ),
    with: { prospect: true },
  });
}

export async function previewBulkSendQuality(rawInput: {
  campaignId: string;
  messageIds: string[];
}) {
  const parsed = parseInput(campaignMessagesInputSchema, rawInput, "outreach.previewBulkSendQuality");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, input.campaignId);

  const messages = await campaignMessages(input.campaignId, input.messageIds);

  return assessOutreachQuality(
    messages.map((m) => ({
      messageId: m.id,
      prospectId: m.prospectId,
      prospectName: m.prospect.fullName,
      channel: m.channel as OutreachChannel,
      subject: m.subject,
      body: m.body,
      isDemo: isDemoProspect(m.prospect),
    }))
  );
}

/** What one message of a bulk send says of its failure. The report is `bulkSendFailure`'s. */
const sendFailureWords = (err: unknown) => friendlyError(markDatabaseOutage(err), TOAST_COPY.sendFailed);

/**
 * The code of what stopped a bulk send, or null when only refusals of Orbit's own did. One for all
 * of its messages: what stops one stops the next, and an error's row keeps only the newest codes.
 * A fault goes first: a number that replied STOP has a code too, and only one of them is reported.
 */
async function bulkSendFailure(failures: unknown[], where: string, campaignId: string): Promise<string | null> {
  const fault = firstFault(failures.filter((err) => !theirRefusal(err, sendFailureWords(err))));
  for (const err of fault ? [fault] : failures) {
    const { ref } = await actionFailure(err, TOAST_COPY.sendFailed, where, { campaignId, failed: failures.length });
    if (ref) return ref;
  }
  return null;
}

export async function bulkSendOutreach(rawInput: {
  campaignId: string;
  messageIds: string[];
  ignoreWarnings?: boolean;
}) {
  const parsed = parseInput(bulkSendInputSchema, rawInput, "outreach.bulkSendOutreach");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, input.campaignId);

  const quality = await previewBulkSendQuality({
    campaignId: input.campaignId,
    messageIds: input.messageIds,
  });
  // Both outcomes come back as data. They used to be thrown, and a thrown message is a
  // digest in production — so the client's `startsWith("Quality warnings:")` check could
  // never match there, and a blocked send never said why. The dialog pre-checks quality
  // through `previewBulkSendQuality`, so these are the safety net for drafts that
  // changed in between; a safety net that says nothing is not one.
  if (quality.blocking.length) {
    const more =
      quality.blocking.length > 1 ? ` (and ${quality.blocking.length - 1} more)` : "";
    return {
      status: "blocked" as const,
      reason: `Can’t send yet — ${quality.blocking[0].message}${more}`,
    };
  }
  if (!input.ignoreWarnings && quality.warnings.length) {
    return {
      status: "needs_confirmation" as const,
      warning: quality.warnings[0].message,
    };
  }

  // Same scope as the preview above: only this campaign's messages are ever sent from here.
  const inCampaign = new Set(
    (await campaignMessages(input.campaignId, input.messageIds))
      .filter((m) => !isDeliveredMessage(m))
      .map((m) => m.id)
  );
  const ids = input.messageIds.filter((id) => inCampaign.has(id)).slice(0, BULK_SEND_LIMIT);
  const results: Array<{ messageId: string; ok: boolean; error?: string }> = [];
  const failures: unknown[] = [];

  for (const messageId of ids) {
    try {
      await sendOutreachMessageNow(messageId);
      results.push({ messageId, ok: true });
    } catch (err) {
      failures.push(err);
      results.push({ messageId, ok: false, error: sendFailureWords(err) });
    }
  }

  revalidatePath(`/outreach/${input.campaignId}`);
  revalidatePath("/outreach");
  return {
    status: "sent" as const,
    sent: results.filter((r) => r.ok).length,
    failed: failures.length,
    ref: await bulkSendFailure(failures, "outreach.bulk-send", input.campaignId),
    results,
    quality,
  };
}

export async function saveProspectAsContact(rawInput: {
  campaignId: string;
  prospectId: string;
}) {
  const parsed = parseInput(prospectRefInputSchema, rawInput, "outreach.saveProspectAsContact");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, input.campaignId);
  const db = await getDb();

  const prospect = await db.query.outreachProspects.findFirst({
    where: and(
      eq(outreachProspects.id, input.prospectId),
      eq(outreachProspects.campaignId, input.campaignId)
    ),
  });
  if (!prospect) throw new Error("Prospect not found");
  if (prospect.contactId) return { contactId: prospect.contactId, created: false };

  // A sample's email, phone and profile URL were made up: never copy them into the network.
  const demo = isDemoProspect(prospect);
  let email = demo ? null : prospect.email;
  let phone = demo ? null : prospect.phone;

  if (!demo && (!email || !phone)) {
    const enriched = await enrichPerson(userId, prospect.externalId, {
      email: prospect.email ?? undefined,
      linkedinUrl: prospect.linkedinUrl ?? undefined,
      fullName: prospect.fullName,
    });
    if (enriched) {
      email = email || enriched.email;
      phone = phone || enriched.phone;
    }
  }

  // The lib resolver, not the `createContact` action: actions no longer take write options
  // from their caller (audit H-01), and this server-side path legitimately skips the
  // per-write revalidation because it revalidates the campaign itself below.
  const { contactId } = await resolveOrCreateContact(
    userId,
    {
      fullName: prospect.fullName,
      title: prospect.title ?? undefined,
      company: prospect.company ?? undefined,
      location: prospect.location ?? undefined,
      email: email ?? undefined,
      phone: phone ?? undefined,
      linkedinUrl: demo ? undefined : (prospect.linkedinUrl ?? undefined),
      source: "outreach",
      notes: `Added from outreach campaign ${input.campaignId}`,
    },
    { skipRevalidate: true }
  );
  const contact = { id: contactId };

  await db
    .update(outreachProspects)
    .set({
      contactId: contact.id,
      email: email ?? prospect.email,
      phone: phone ?? prospect.phone,
      updatedAt: new Date(),
    })
    .where(eq(outreachProspects.id, prospect.id));

  revalidatePath(`/outreach/${input.campaignId}`);
  revalidatePath("/contacts");
  return { contactId: contact.id, created: true };
}

export async function enrichProspect(rawInput: {
  campaignId: string;
  prospectId: string;
}) {
  const parsed = parseInput(prospectRefInputSchema, rawInput, "outreach.enrichProspect");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, input.campaignId);
  const db = await getDb();

  const prospect = await db.query.outreachProspects.findFirst({
    where: and(
      eq(outreachProspects.id, input.prospectId),
      eq(outreachProspects.campaignId, input.campaignId)
    ),
  });
  if (!prospect) throw new Error("Prospect not found");

  const enriched = await enrichPerson(userId, prospect.externalId, {
    email: prospect.email ?? undefined,
    linkedinUrl: prospect.linkedinUrl ?? undefined,
    fullName: prospect.fullName,
  });

  if (!enriched) return prospect;

  const [updated] = await db
    .update(outreachProspects)
    .set({
      email: enriched.email ?? prospect.email,
      phone: enriched.phone ?? prospect.phone,
      linkedinUrl: enriched.linkedinUrl ?? prospect.linkedinUrl,
      title: enriched.title ?? prospect.title,
      company: enriched.company ?? prospect.company,
      location: enriched.location ?? prospect.location,
      enrichment: enriched.enrichment,
      updatedAt: new Date(),
    })
    .where(eq(outreachProspects.id, prospect.id))
    .returning();

  revalidatePath(`/outreach/${input.campaignId}`);
  return updated;
}

/**
 * Executes a semantic search for people via BrightData with criteria or freeform query
 */
export async function searchPeopleWithBrightDataAction(criteria: PeopleSearchCriteria) {
  const parsed = parseInput(peopleSearchCriteriaSchema, criteria, "outreach.searchPeopleWithBrightDataAction");
  if (!parsed.ok) refuse(parsed.error);
  const userId = await requireOutreachUser();
  return searchPeopleWithBrightData(userId, parsed.value);
}

/**
 * Runs the advanced multi-factor people discovery engine
 */
const discoveryOptionsSchema = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  filterProjectId: z.string().max(100).optional(),
  requireMutual: z.boolean().optional(),
  onlyEvents: z.boolean().optional(),
  fresh: z.boolean().optional(),
  includeExternal: z.boolean().optional(),
}) satisfies z.ZodType<DiscoveryOptions>;

export async function discoverPeopleAdvancedAction(options: DiscoveryOptions = {}) {
  const userId = await requireOutreachUser();
  const parsed = parseInput(discoveryOptionsSchema, options, "outreach.discover-people-advanced");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  return discoverPeopleAdvanced(userId, parsed.value);
}

const introDraftSchema = z.object({
  introducerFirstName: z.string().max(200),
  candidateFullName: z.string().max(200),
  candidateTitle: z.string().max(300).nullish(),
  candidateCompany: z.string().max(300).nullish(),
  relationshipContext: z.string().max(2000),
  projectTitle: z.string().max(300).nullish(),
  sharedTopic: z.string().max(300).nullish(),
}) satisfies z.ZodType<IntroDraftParams>;

/**
 * Generates an introduction request draft to a mutual 1st-degree contact
 */
export async function generateIntroDraftAction(params: IntroDraftParams) {
  await requireOutreachUser();
  const parsed = parseInput(introDraftSchema, params, "outreach.generate-intro-draft");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  return generateIntroRequestDraft(parsed.value);
}

/**
 * Returns dynamic, context-aware suggestions based on the user's flow and network
 */
export async function getOutreachFlowSuggestionsAction() {
  const userId = await requireOutreachUser();
  return getOutreachFlowSuggestions(userId);
}

/**
 * Triggers in-depth background campaign search across web news and catalytic signals
 */
export async function runCampaignDeepSearchAction(campaignId: string) {
  const userId = await requireOutreachUser();
  await requireCampaign(userId, campaignId);
  const result = await runCampaignDeepSearch(userId, campaignId);
  revalidatePath(`/outreach/${campaignId}`);
  revalidatePath("/outreach");
  return result;
}

/**
 * Initiates an asynchronous background deep search so the user doesn't wait on a blocking page
 */
export async function triggerCampaignBackgroundSearchAction(
  campaignId: string,
  rawOptions?: { maxProspects?: number }
) {
  // Only `maxProspects`, bounded: the options used to reach `runCampaignDeepSearch` whole.
  const parsed = parseInput(backgroundSearchOptionsSchema, rawOptions, "outreach.triggerCampaignBackgroundSearchAction");
  if (!parsed.ok) refuse(parsed.error);
  const options = parsed.value ? { maxProspects: parsed.value.maxProspects } : undefined;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, campaignId);
  const db = await getDb();

  // Mark job as running immediately in DB
  await db
    .update(outreachCampaigns)
    .set({
      backgroundJob: {
        status: "running",
        phase: "news_scan",
        startedAt: new Date().toISOString(),
        message: "Reading the campaign…",
      },
      updatedAt: new Date(),
    })
    .where(and(eq(outreachCampaigns.id, campaignId), eq(outreachCampaigns.userId, userId)));

  // Defer execution to background after response
  const runTask = async () => {
    try {
      await runCampaignDeepSearch(userId, campaignId, options);
    } catch (err) {
      // The campaign says it didn't finish (`backgroundJob`), and not why.
      reportUnlessQuiet(err, { where: "job.outreach.deep-search", userId, extra: { campaignId } });
    }
  };

  try {
    after(runTask);
  } catch {
    // Outside request context (e.g. CLI or test)
    void runTask();
  }

  revalidatePath(`/outreach/${campaignId}`);
  revalidatePath("/outreach");

  return {
    ok: true,
    started: true,
    message: "Searching in the background. You can keep working.",
  };
}

/**
 * Checks the current background job status for a campaign
 */
export async function getCampaignBackgroundStatusAction(campaignId: string) {
  const userId = await requireOutreachUser();
  const db = await getDb();

  const campaign = await db.query.outreachCampaigns.findFirst({
    where: and(
      eq(outreachCampaigns.id, campaignId),
      eq(outreachCampaigns.userId, userId)
    ),
    columns: {
      id: true,
      backgroundJob: true,
      updatedAt: true,
    },
  });

  if (!campaign) {
    return { status: "idle" as const };
  }

  return (
    campaign.backgroundJob || {
      status: "idle" as const,
    }
  );
}

/**
 * Clears or cancels a background job state
 */
export async function clearCampaignBackgroundJobAction(campaignId: string) {
  const userId = await requireOutreachUser();
  const db = await getDb();

  await db
    .update(outreachCampaigns)
    .set({
      backgroundJob: {
        status: "idle",
        completedAt: new Date().toISOString(),
      },
      updatedAt: new Date(),
    })
    .where(and(eq(outreachCampaigns.id, campaignId), eq(outreachCampaigns.userId, userId)));

  revalidatePath(`/outreach/${campaignId}`);
  revalidatePath("/outreach");

  return { ok: true };
}

/**
 * Returns current 5-hour rolling send quota and status of connected email accounts
 */
export async function getOutreachSendQuotaAction() {
  const userId = await requireOutreachUser();
  const [quota, gmailIdent, outlookIdent] = await Promise.all([
    get5HourSendQuota(userId),
    gmailProvider.identity(userId).catch(reportAndContinue({ where: "action.outreach.gmail-identity", userId }, null)),
    outlookProvider.identity(userId).catch(reportAndContinue({ where: "action.outreach.outlook-identity", userId }, null)),
  ]);

  return {
    quota,
    providers: {
      gmail: {
        connected: Boolean(gmailIdent),
        email: gmailIdent?.email || null,
      },
      outlook: {
        connected: Boolean(outlookIdent),
        email: outlookIdent?.email || null,
      },
    },
  };
}

/**
 * Adds candidates discovered via BrightData search to a campaign
 */
export async function addBrightDataCandidatesToCampaignAction(rawInput: {
  campaignId: string;
  candidates: BrightDataCandidate[];
}) {
  const parsed = parseInput(addCandidatesInputSchema, rawInput, "outreach.addBrightDataCandidatesToCampaignAction");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, input.campaignId);
  const db = await getDb();

  const prospectIds: string[] = [];

  for (let idx = 0; idx < input.candidates.length; idx++) {
    const candidate = input.candidates[idx];
    const externalId = `brightdata-${candidate.id}-${idx}`;

    const [inserted] = await db
      .insert(outreachProspects)
      .values({
        campaignId: input.campaignId,
        externalId,
        fullName: candidate.fullName,
        title: candidate.title,
        company: candidate.company,
        email: `${candidate.fullName.toLowerCase().replace(/[^a-z]/g, "")}@${candidate.company.toLowerCase().replace(/[^a-z]/g, "")}.com`,
        linkedinUrl: candidate.linkedinUrl,
        location: candidate.location,
        status: "selected",
        enrichment: {
          avatarUrl: candidate.avatarUrl,
          headline: candidate.summary,
          summary: candidate.summary,
          matchReason: candidate.matchReason,
          recentNews: candidate.recentNews || null,
          signals: candidate.signals || [],
          source: candidate.source,
        },
      })
      .onConflictDoNothing()
      .returning();

    if (inserted?.id) {
      prospectIds.push(inserted.id);
    }
  }

  // Pre-generate drafts for the newly added prospects
  if (prospectIds.length > 0) {
    try {
      await generateOutreachDrafts({
        campaignId: input.campaignId,
        prospectIds,
      });
    } catch (err) {
      // The people are added either way, and each draft can be written by hand.
      reportUnlessQuiet(err, { where: "action.outreach.add-candidates-drafts", userId });
    }
  }

  revalidatePath(`/outreach/${input.campaignId}`);
  revalidatePath("/outreach");
  return { added: prospectIds.length, prospectIds };
}

/**
 * Sends a mass mail merge to selected prospects using Gmail, Outlook, or Resend,
 * respecting the 5-hour rolling send quota according to the user's plan.
 */
export async function bulkSendMailMergeAction(rawInput: {
  campaignId: string;
  messageIds: string[];
  provider?: OutreachSendProvider;
  templateSubject?: string;
  templateBody?: string;
}) {
  const parsed = parseInput(mailMergeInputSchema, rawInput, "outreach.bulkSendMailMergeAction");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  await requireCampaign(userId, input.campaignId);

  // 1. Check 5-hour quota
  const quota = await get5HourSendQuota(userId);
  if (!quota.canSend) {
    throw new UserFacingError(
      `5-hour send quota of ${quota.limit} emails reached on ${quota.plan} plan — resets at ${quota.resetsAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    );
  }

  const allowableSends = Math.min(input.messageIds.length, quota.remaining, BULK_SEND_LIMIT);
  const messageIdsToSend = input.messageIds.slice(0, allowableSends);

  const messages = await campaignMessages(input.campaignId, messageIdsToSend);
  const results: Array<{ messageId: string; ok: boolean; error?: string }> = [];
  const failures: unknown[] = [];

  for (const message of messages) {
    try {
      let finalSubject = message.subject;
      let finalBody = message.body;

      // Apply mail merge template interpolation if template provided
      if (input.templateSubject || input.templateBody) {
        const prospect = message.prospect;
        const enrichment = (prospect.enrichment ?? {});
        const recentSignal =
          (typeof enrichment.newsContext === "string" ? enrichment.newsContext : null) ||
          (typeof enrichment.recentNews === "string" ? enrichment.recentNews : null) ||
          "";
        const variables = {
          first_name: prospect.fullName.split(" ")[0] || prospect.fullName,
          full_name: prospect.fullName,
          company: prospect.company || "your team",
          title: prospect.title || "your role",
          recent_signal: recentSignal,
        };

        if (input.templateSubject) {
          finalSubject = interpolateMailMerge(input.templateSubject, variables);
        }
        if (input.templateBody) {
          finalBody = interpolateMailMerge(input.templateBody, variables);
        }
      }

      const res = await sendOutreachMessage({
        userId,
        channel: message.channel as OutreachChannel,
        toEmail: message.prospect.email,
        toPhone: message.prospect.phone,
        subject: finalSubject,
        body: finalBody,
        provider: input.provider,
        inThread: await threadOf(message.parentMessageId),
      });

      const now = new Date();
      const db = await getDb();
      await db
        .update(outreachMessages)
        .set({
          status: "sent",
          sentAt: now,
          lastActionAt: now,
          deliveryId: res.deliveryId,
          rfcMessageId: res.rfcMessageId ?? null,
          providerThreadId: res.threadId ?? null,
          errorMessage: null,
          updatedAt: now,
        })
        .where(eq(outreachMessages.id, message.id));
      // The stored body, not the mail-merged one: a template fill is not the user's edit.
      if (!input.templateBody) await recordOutreachEdit(userId, message.aiBody, message.body, message.channel as OutreachChannel);

      await db
        .update(outreachProspects)
        .set({ status: "contacted", updatedAt: now })
        .where(eq(outreachProspects.id, message.prospectId));

      results.push({ messageId: message.id, ok: true });
    } catch (err) {
      failures.push(err);
      results.push({ messageId: message.id, ok: false, error: sendFailureWords(err) });
    }
  }

  const updatedQuota = await get5HourSendQuota(userId);

  revalidatePath(`/outreach/${input.campaignId}`);
  revalidatePath("/outreach");

  return {
    sent: results.filter((r) => r.ok).length,
    failed: failures.length,
    ref: await bulkSendFailure(failures, "outreach.mail-merge", input.campaignId),
    results,
    quota: updatedQuota,
  };
}

/**
 * Generates an OpenAI Browser Use prompt for connecting on LinkedIn with personalized notes
 */
export async function generateLinkedInBrowserUsePromptAction(rawInput: {
  campaignId: string;
  prospectIds: string[];
}) {
  const parsed = parseInput(campaignProspectsInputSchema, rawInput, "outreach.generateLinkedInBrowserUsePromptAction");
  if (!parsed.ok) refuse(parsed.error);
  const input = parsed.value;
  const userId = await requireOutreachUser();
  const campaign = await requireCampaign(userId, input.campaignId);
  const db = await getDb();

  const prospects = await db.query.outreachProspects.findMany({
    where: and(
      eq(outreachProspects.campaignId, input.campaignId),
      inArray(outreachProspects.id, input.prospectIds)
    ),
    with: {
      messages: {
        where: eq(outreachMessages.channel, "linkedin"),
      },
    },
  });

  const targets: LinkedInBrowserTarget[] = prospects
    .filter((p) => Boolean(p.linkedinUrl))
    .map((p) => {
      const customMessage = p.messages?.[0]?.body;
      const firstName = p.fullName.split(" ")[0];
      const defaultNote = `Hi ${firstName}, came across your work${p.company ? ` at ${p.company}` : ""} and would love to connect!`;

      return {
        prospectId: p.id,
        fullName: p.fullName,
        title: p.title,
        company: p.company,
        linkedinUrl: p.linkedinUrl!,
        personalizedNote: customMessage || defaultNote,
      };
    });

  return generateLinkedInBrowserUsePrompt(targets, {
    campaignName: campaign.name,
  });
}

export async function getOutreachQuota() {
  const userId = await requireUserId();
  return get5HourSendQuota(userId);
}
