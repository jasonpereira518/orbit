import { cancelBatchJobsFor } from "@/lib/ai-batch";
import { contactCountChanged } from "@/lib/contact-count-memo";
import { forgetDuplicateCount } from "@/lib/duplicate-count-memo";
import { reportError } from "@/lib/report-error";
import { retireStripeCustomer } from "@/lib/stripe-customer-retire";
import { del } from "@/lib/blob-lazy";
import { revokeGoogleGrant } from "@/lib/oauth-revoke";
import { OUTLOOK_SCAN_IMPORT_TYPE } from "@/lib/outlook-scan-type";
import { deleteAvatarBlobs } from "@/lib/avatar-blob";
import { hasBlobStorage } from "@/lib/contact-avatar";
import { purgeEmailAttachmentsForUser } from "@/lib/email/attachments";
import { deleteElevenDictionary } from "@/lib/voice/pronunciation";
import { and, asc, eq, getTableName, inArray, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { INBOX_IGNORED_CONTEXT } from "@/lib/email-intel/types";
import { getDb, rowsOf } from "@/db";
import {
  draftEdits,
  draftFingerprints,
  actionItems,
  aiSuggestions,
  apiIdempotencyKeys,
  agentSendRequests,
  apiKeys,
  appleConnections,
  billingEvents,
  creditAccounts,
  creditGrants,
  creditHolds,
  planMeterUsage,
  calendarEvents,
  calendarSources,
  calendarSubscriptions,
  captureHandoffs,
  captureJobs,
  capturePhotos,
  cloudNoteFiles,
  cloudNoteSources,
  aiBatchJobs,
  aiResultCache,
  chatMessages,
  chatMemories,
  chatThreads,
  orbitVoiceSessions,
  closenessCohorts,
  constellationVersions,
  companies,
  connectorConnections,
  connectorOutbox,
  contactBriefs,
  contactOpportunities,
  emailSends,
  contactEmbeddings,
  memoryChunks,
  contactExperiences,
  contactCareerMoves,
  contactChanges,
  contactIdentities,
  contactMerges,
  contactProfiles,
  contacts,
  contactTags,
  dataPurgeRuns,
  duplicateSuggestions,
  embeddingFailures,
  errorEvents,
  eventAliases,
  eventAttendees,
  eventCompanies,
  eventProviderConnections,
  events,
  extensionUsage,
  externalLinks,
  feedback,
  feedbackMessages,
  feedbackScreenshots,
  gateEvents,
  productEvents,
  siteInvites,
  interestListSignups,
  gmailConnections,
  ignoredPeople,
  importFiles,
  importJobRows,
  imports,
  interactionMentions,
  interactions,
  meetingSessions,
  meetingTranscriptSegments,
  noteBatches,
  relationshipDigests,
  relationshipRuns,
  outboundWebhookDeliveries,
  outlookConnections,
  outreachCampaigns,
  pageViews,
  planUpgradeEvents,
  radarRuns,
  pushSubscriptions,
  radarOpportunities,
  userProjects,
  contactSignals,
  emailEvents,
  emailThreads,
  recruitingOverrides,
  recommendationFeedback,
  recommendations,
  recruiterContactUnlocks,
  recruiterMessages,
  recruiters,
  recruiterScanState,
  reminderLists,
  reminders,
  speechUsage,
  suggestedReminders,
  tags,
  targetCompanies,
  type DataPurgeRunRow,
  usageEvents,
  userGoals,
  userRecruiterLinks,
  userSettings,
  webhookEndpoints,
  contactTouchCounts,
  jobPostingMatches,
} from "@/db/schema";
import { purgeCapturePhotosForUser } from "@/lib/capture-photos";
import { recomputeRecruiterRating,
  RECRUITER_DELETED_CREATOR,
  rederiveSharedRecruiterPii,
} from "@/lib/recruiters";
import {
  DATA_CATEGORY_IDS,
  DATA_CATEGORY_META,
  expandCategories,
  type DataCategory,
  PURGE_MAX_ATTEMPTS,
  planPurgeSteps,
  type PurgeStepKey,
  isDataCategory,
} from "@/lib/data-categories";

export {
  DATA_CATEGORY_IDS,
  DATA_CATEGORY_META,
  expandCategories,
  type DataCategory,
};

type Db = Awaited<ReturnType<typeof getDb>>;

/**
 * The delete statements themselves, keyed by category id.
 *
 * There is exactly one list of deletes in Orbit and it is the one below: `purgeUserData`
 * with no `only` runs every step, in the order `DATA_CATEGORY_META` gives, and the settings
 * dialog runs a subset of the same steps. A selective delete that had its own statements
 * would drift from the full purge within a release, and the drift would be silent — which is
 * the same bug class `scripts/smoke-purge.ts` exists to catch.
 *
 * Every table carrying a `user_id` must be handled by some step here, either by an explicit
 * delete or by a cascade from one. The ten covered by cascade, so deliberately absent:
 *   - `chat_messages`        -> cascades from `chat_threads`
 *   - `import_job_rows`      -> cascades from `imports`
 *   - `action_items`         -> cascades from `contacts` and `interactions`
 *   - `contact_briefs`       -> cascades from `contacts`
 *   - `interaction_mentions` -> cascades from `contacts` and `interactions`
 *   - `contact_profiles`     -> cascades from `contacts` (verified by `scripts/smoke-purge.ts`,
 *                               not assumed — see that script's header)
 *   - `contact_experiences`  -> cascades from `contacts` (same)
 *   - `contact_career_moves`  -> cascades from `contacts` (same)
 *   - `contact_opportunities`-> cascades from `contacts`. Its `source_interaction_id` is
 *                               `on delete set null`, so the interaction FK is NOT what
 *                               covers it — the contact one is.
 *   - `job_posting_matches`  -> cascades from `contacts` (and from `job_postings`, which is
 *                               global and never deleted with an account). The match is the
 *                               only per-user row in the job-feed trio; the feed itself and
 *                               its postings are global and carry no `user_id`.
 *   - `relationship_digests` -> cascades from `contacts`
 * `recommendations`, `recommendation_feedback` and `contact_signals` also cascade from
 * `contacts`, but are deleted explicitly by `insights`, which can run without deleting
 * contacts. `radar_runs` has no parent and is always deleted explicitly.
 * Nothing else may be omitted. A `user_id` column is not on its own evidence of a cascade:
 * `note_batches` and `extension_usage` both have one and neither has a foreign key to
 * anything, so both are deleted explicitly. `suggested_reminders` looks like it would cascade
 * but does not: both of its foreign keys are `on delete set null`, so its rows outlive the
 * reminders and contacts they point at. `outlook_connections` has no parent at all.
 *
 * Deliberate exceptions — three audit ledgers are NOT deleted, and all use a column
 * named something other than `user_id` to keep them out of the user-scoped sweep:
 *   - `account_audit_log.subject_user_id`: the account's own security events (keys, exports,
 *     connections, plan changes), ending with the deletion itself (audit L-23). Ids and
 *     labels only.
 *   - `admin_audit_log.target_user_id`: the operator's own record of privileged actions he
 *     took, chiefly comping a plan — which outranks every real billing signal and has no
 *     other trace. Purging it would mean deleting an account erases the evidence.
 *   - `webhook_deliveries.target_user_id`: the record of what Clerk actually sent,
 *     including the `user.deleted` event driving this very call. Deleting it would erase
 *     the evidence of the deletion itself.
 * A Clerk id is inert once the account is gone. `error_events`, by contrast, is data about
 * the user rather than about the operator, so it IS purged (by `activity`).
 */
/** One dataset of a category's export: a page of this user's rows, snake_case keys. */
export type ExportSource = {
  name: string;
  page: (userId: string, limit: number, offset: number) => SQL;
  /**
   * Single-table sources only: `page` with `columns` in place of `*`. The export uses it to
   * name exactly the columns that survive redaction (in table order), so vectors and raw
   * bytes it would drop anyway are never read or shipped. Same rows, same order.
   */
  pageColumns?: (columns: SQL, userId: string, limit: number, offset: number) => SQL;
  /**
   * Column -> the expression selected in its place under the same name, for a column the
   * `transform` only inspects. Must be provably output-identical after `transform`.
   */
  columnExpressions?: Record<string, SQL>;
  transform?: (row: Record<string, unknown>) => Record<string, unknown>;
};

/** Every row of `table` whose `user_id` is this user, in a stable order. */
export function ownRowsSource(table: PgTable, orderBy = "id"): ExportSource {
  const name = getTableName(table);
  const pageColumns: NonNullable<ExportSource["pageColumns"]> = (columns, userId, limit, offset) =>
    sql`SELECT ${columns} FROM ${sql.identifier(name)} WHERE user_id = ${userId} ORDER BY ${sql.identifier(orderBy)} LIMIT ${limit} OFFSET ${offset}`;
  return {
    name,
    page: (userId, limit, offset) => pageColumns(sql`*`, userId, limit, offset),
    pageColumns,
  };
}

const own = ownRowsSource;
const joined = (name: string, page: ExportSource["page"]): ExportSource => ({ name, page });
const withUrl = (source: ExportSource, prefix: string): ExportSource => ({
  ...source,
  transform: (row) => ({ ...row, url: `${prefix}${String(row.id)}` }),
});
// Exports the contact's OWN photo reference only: a shared LinkedIn photo is pooled across
// accounts, not this user's data, so it is deliberately left out.
const contactsSource: ExportSource = {
  ...own(contacts),
  // An inline avatar is replaced below whatever its bytes are, so only its `data:` prefix is
  // read. `LIKE 'data:%'` is exactly `startsWith("data:")` (case-sensitive, no wildcards in
  // the prefix); every other value, null included, passes through untouched.
  columnExpressions: {
    profile_image_url: sql`CASE WHEN profile_image_url LIKE 'data:%' THEN 'data:' ELSE profile_image_url END`,
  },
  // Inline bytes and public Blob URLs become the owner-only avatar route.
  transform: (row) => {
    const url = typeof row.profile_image_url === "string" ? row.profile_image_url : null;
    const proxied = url && (url.startsWith("data:") || url.includes(".public.blob.vercel-storage.com"));
    return { ...row, profile_image_url: proxied ? `/api/avatars/${String(row.id)}` : url };
  },
};

type CategoryStep = {
  /** What this category exports — one dataset per table, same boundary as the delete. */
  exports: ExportSource[];
  /**
   * User-scoped tables whose rows are counted for the figure beside the checkbox. Join
   * tables with no `user_id` of their own (`contact_tags`) are deleted by the step but
   * cannot be counted here, and are left out rather than approximated.
   */
  counts: PgTable[];
  /** `contactsToo`: this purge deletes the contacts as well, so tidying them first is wasted work. */
  run: (db: Db, userId: string, contactsToo: boolean) => Promise<void>;
};

const STEPS: Record<DataCategory, CategoryStep> = {
  insights: {
    exports: [own(aiSuggestions), own(recommendations), own(recommendationFeedback), own(radarRuns), own(radarOpportunities), own(userProjects), own(contactSignals), own(contactEmbeddings), own(memoryChunks), own(closenessCohorts, "user_id"), own(aiResultCache), own(aiBatchJobs), own(relationshipRuns), own(emailThreads), own(emailEvents), own(recruitingOverrides, "company_key"), own(embeddingFailures)],
    counts: [aiSuggestions, recommendations, radarOpportunities, userProjects, contactEmbeddings, memoryChunks, closenessCohorts, emailThreads, emailEvents, recruitingOverrides],
    run: async (db, userId) => {
      // Background AI still in flight at a provider. Cancelled there first — the provider is
      // holding this person's prompts, and deleting our row would only lose the handle to
      // them. Best effort: the rows go either way.
      await cancelBatchJobsFor(userId).catch(() => 0);
      await db.delete(aiBatchJobs).where(eq(aiBatchJobs.userId, userId));
      // Remembered AI answers (recruiter verdicts, profile reads, drafts): derived from this
      // person's mail and contacts, and rebuilt on the next ask.
      await db.delete(aiResultCache).where(eq(aiResultCache.userId, userId));
      await db.delete(embeddingFailures).where(eq(embeddingFailures.userId, userId));
      await db.delete(closenessCohorts).where(eq(closenessCohorts.userId, userId));
      // Email insights: derived from the person's mail. Events cascade from threads, but an
      // insights-only delete says so explicitly.
      await db.delete(emailEvents).where(eq(emailEvents.userId, userId));
      await db.delete(emailThreads).where(eq(emailThreads.userId, userId));
      // The Recruiting board's corrections are about those events — a company named in mail.
      await db.delete(recruitingOverrides).where(eq(recruitingOverrides.userId, userId));
      // The names dismissed from Radar's "From your inbox" strip came from that mail too.
      await db
        .delete(ignoredPeople)
        .where(and(eq(ignoredPeople.userId, userId), eq(ignoredPeople.context, INBOX_IGNORED_CONTEXT)));
      await db.delete(contactEmbeddings).where(eq(contactEmbeddings.userId, userId));
      // Passages of the person's own notes. Derived, but derived from the most personal text
      // in the product — leaving these behind after a deletion would leave the notes behind.
      await db.delete(memoryChunks).where(eq(memoryChunks.userId, userId));
      await db.delete(aiSuggestions).where(eq(aiSuggestions.userId, userId));
      // Radar's list, what the person did with it, and its run history. The first two also
      // cascade from contacts, but an insights-only delete keeps the contacts. `radar_runs`
      // has no parent at all. The schedule columns are cleared so the next visit rebuilds
      // from scratch; the pause flag is a preference and survives (see below).
      await db.delete(recommendations).where(eq(recommendations.userId, userId));
      await db.delete(recommendationFeedback).where(eq(recommendationFeedback.userId, userId));
      await db.delete(radarRuns).where(eq(radarRuns.userId, userId));
      // Projects Radar inferred from the person's mail, calendar and notes: derived, so insights.
      await db.delete(userProjects).where(eq(userProjects.userId, userId));
      // Radar's Opportunities lane: events, people and openings found for this person.
      await db.delete(radarOpportunities).where(eq(radarOpportunities.userId, userId));
      // Relationship engine output: run history is deleted; per-contact digests have their
      // derived text cleared (the memory_chunks precedent) but the rows stay. A digest row
      // is also the read watermark: deleting it would make every conversation pending again
      // and the engine would re-read (and re-bill) the whole history on its next pass.
      // Digests cascade from contacts, so a contacts delete still removes them outright.
      await db.delete(relationshipRuns).where(eq(relationshipRuns.userId, userId));
      await db
        .update(relationshipDigests)
        .set({ summary: null, whatTheyDo: null, workingOn: null, topics: [], openThreads: [] })
        .where(eq(relationshipDigests.userId, userId));
      // What Radar learned from the outside world about these contacts (headlines, posts).
      // Also cascades from contacts; deleted here for the same reason.
      await db.delete(contactSignals).where(eq(contactSignals.userId, userId));
      // Orbit's guesses at how Cosmo says names (the contacts' and the user's own): the name
      // sweep guesses again from the names that remain.
      await db.update(contacts).set({ namePronunciation: null }).where(eq(contacts.userId, userId));
      // And the ElevenLabs dictionary built from them (it holds contacts' names). Best effort.
      await deleteElevenDictionary(userId);
      await db.execute(sql`
        UPDATE user_settings SET career_profile = NULLIF(career_profile - 'namePronunciation', '{}'::jsonb)
         WHERE user_id = ${userId} AND career_profile ? 'namePronunciation'`);
      // The learned model is derived from the data just deleted.
      await db
        .update(userSettings)
        .set({
          radarLastRunAt: null,
          radarNextAt: null,
          radarLeaseUntil: null,
          radarModel: null,
          radarWebNextAt: null,
          radarMomentLastDay: null,
          // A later re-enable backfills from scratch. The switch itself is not reset here:
          // turning the feature off is `deleteEmailIntelData`'s job, and a full purge already
          // re-inserts settings at the default of 0.
          emailIntelCursorAt: null,
          emailIntelNextAt: null,
        })
        .where(eq(userSettings.userId, userId));
    },
  },
  notes: {
    exports: [own(interactions), own(noteBatches), own(interactionMentions), own(actionItems), own(meetingSessions), own(meetingTranscriptSegments), own(captureJobs), own(captureHandoffs), own(ignoredPeople), own(cloudNoteFiles), own(cloudNoteSources, "provider"), withUrl(own(capturePhotos), "/api/capture/photos/")],
    counts: [
      interactions,
      noteBatches,
      meetingSessions,
      captureJobs,
      ignoredPeople,
      cloudNoteFiles,
    ],
    run: async (db, userId, contactsToo) => {
      // Capture photos before the batches they belong to. The rows WOULD cascade from
      // `note_batches`, but an unattached photo (a capture that was never saved) has no
      // batch to cascade from, and the Blob objects behind all of them have no foreign key
      // at all — the same reason feedback screenshots are removed by hand in `feedback`.
      await purgeCapturePhotosForUser(userId);
      // `note_batches` holds the raw pasted note text and has no cascading FK to `contacts`
      // or `interactions` — `seed_contact_id`, `reminders.note_batch_id` and
      // `interactions.note_batch_id` are all plain columns with no foreign key, so it
      // survives every other delete here unless removed explicitly. `source_text` is the
      // user's own prose about named people, which makes it the most sensitive row in the
      // file.
      await db.delete(noteBatches).where(eq(noteBatches.userId, userId));
      // The relationship engine's run ledger (counters and flags per run). It keys on the user,
      // not a contact, so no contact delete reaches it.
      await db.delete(relationshipRuns).where(eq(relationshipRuns.userId, userId));
      // Meeting transcripts: the words of everyone on a call, verbatim. Segments first and
      // explicitly, though they cascade from the session — they carry their own `user_id`,
      // and a transcript that outlived its account would be the worst leak this function
      // could have.
      await db
        .delete(meetingTranscriptSegments)
        .where(eq(meetingTranscriptSegments.userId, userId));
      await db.delete(meetingSessions).where(eq(meetingSessions.userId, userId));
      await db.delete(interactions).where(eq(interactions.userId, userId));
      if (!contactsToo) {
        // What those left on each person, which nothing cascades to: the summary, brief and
        // digest written from them, the day you last spoke, and the passages and embeddings
        // that quote them. Search is rebuilt from what remains.
        await db
          .update(contacts)
          .set({ aiSummary: null, lastInteractionAt: null, embeddingStaleAt: new Date() })
          .where(eq(contacts.userId, userId));
        await db.delete(contactBriefs).where(eq(contactBriefs.userId, userId));
        await db.delete(relationshipDigests).where(eq(relationshipDigests.userId, userId));
        await db.delete(memoryChunks).where(and(eq(memoryChunks.userId, userId), ne(memoryChunks.sourceKind, "email_event")));
        await db.delete(contactEmbeddings).where(eq(contactEmbeddings.userId, userId));
      }
      // Opportunities and reminders are kept, but not the sentence of the note they came from.
      await db.update(contactOpportunities).set({ sourceExcerpt: null }).where(eq(contactOpportunities.userId, userId));
      await db.update(reminders).set({ sourceExcerpt: null }).where(and(eq(reminders.userId, userId), isNotNull(reminders.sourceExcerpt)));
      await db.update(suggestedReminders).set({ sourceExcerpt: "" }).where(eq(suggestedReminders.userId, userId));
      // Short-lived by construction — claimed on pickup, swept on expiry — but a scan
      // started minutes before the account was deleted would otherwise leave a live grant
      // and a transcript of the user's notes behind it.
      await db.delete(captureHandoffs).where(eq(captureHandoffs.userId, userId));
      // A capture mid-review holds the user's own notes in `source_text` and every
      // extracted profile in `result`; the ignored list holds names from those notes.
      await db.delete(captureJobs).where(eq(captureJobs.userId, userId));
      await db.delete(ignoredPeople).where(eq(ignoredPeople.userId, userId));
      // Cloud notes: the names and links of docs in the user's Drive/OneDrive, and the cursor
      // that says how far the scan has read.
      await db.delete(cloudNoteFiles).where(eq(cloudNoteFiles.userId, userId));
      await db.delete(cloudNoteSources).where(eq(cloudNoteSources.userId, userId));
    },
  },
  reminders: {
    exports: [own(reminders), own(reminderLists), own(suggestedReminders)],
    counts: [reminders, reminderLists, suggestedReminders],
    run: async (db, userId, contactsToo) => {
      // Before `reminders` (and before `contacts`, further down): its FKs are `set null`,
      // so deleting those first would rewrite these rows on the way to deleting them anyway.
      await db.delete(suggestedReminders).where(eq(suggestedReminders.userId, userId));
      await db.delete(reminders).where(eq(reminders.userId, userId));
      await db.delete(reminderLists).where(eq(reminderLists.userId, userId));
      // The follow-up date lives on the contact as well, and it alone keeps them due.
      if (!contactsToo) {
        await db.update(contacts).set({ nextFollowUpAt: null, followUpStatus: "none" }).where(eq(contacts.userId, userId));
      }
    },
  },
  imports: {
    exports: [own(imports), own(importJobRows), own(importFiles)],
    counts: [imports],
    run: async (db, userId) => {
      // `import_files` cascades from `imports`; deleted first anyway so a row whose import was
      // already gone (it can't be, but the FK is the only thing saying so) still goes.
      await db.delete(importFiles).where(eq(importFiles.userId, userId));
      await db.delete(imports).where(eq(imports.userId, userId));
    },
  },
  connections: {
    exports: [
      own(gmailConnections),
      own(outlookConnections),
      own(appleConnections),
      own(calendarEvents),
      own(calendarSources),
      own(calendarSubscriptions),
      own(eventProviderConnections),
      own(connectorConnections),
      own(externalLinks),
      own(connectorOutbox),
    ],
    counts: [
      gmailConnections,
      outlookConnections,
      appleConnections,
      calendarEvents,
      calendarSources,
      calendarSubscriptions,
      eventProviderConnections,
      connectorConnections,
      externalLinks,
      connectorOutbox,
    ],
    run: async (db, userId) => {
      // Read before the delete: once the row is gone there is nothing to revoke with.
      const googleGrants = await db
        .select({
          refreshTokenEncrypted: gmailConnections.refreshTokenEncrypted,
          accessTokenEncrypted: gmailConnections.accessTokenEncrypted,
        })
        .from(gmailConnections)
        .where(eq(gmailConnections.userId, userId));
      // Before the connection tables: `calendar_sources` has no FK (the three connection
      // tables are separate by design — see provider-connections.ts), so nothing cascades it.
      // calendar_events cascades from calendar_sources; deleted first anyway so a row whose
      // source is somehow gone does not outlive the account.
      await db.delete(calendarEvents).where(eq(calendarEvents.userId, userId));
      await db.delete(calendarSources).where(eq(calendarSources.userId, userId));
      await db.delete(calendarSubscriptions).where(eq(calendarSubscriptions.userId, userId));
      await db.delete(gmailConnections).where(eq(gmailConnections.userId, userId));
      // Best-effort and time-boxed (see oauth-revoke.ts): a Google outage must never
      // block an erasure. Outlook has no per-app revoke endpoint; Luma keys and Eventbrite
      // tokens have none Orbit can call. Apple's app-specific password is revocable only by
      // the user, at appleid.apple.com — there is nothing here to call either.
      for (const grant of googleGrants) await revokeGoogleGrant(grant);
      await db.delete(outlookConnections).where(eq(outlookConnections.userId, userId));
      await db.delete(appleConnections).where(eq(appleConnections.userId, userId));
      // Holds an encrypted Luma API key or Eventbrite access token. Same class of secret as
      // the Gmail/Outlook rows above, and it must not outlive the account.
      await db
        .delete(eventProviderConnections)
        .where(eq(eventProviderConnections.userId, userId));
      // Holds encrypted OAuth tokens, API keys and iCloud app passwords for every connector
      // that is not Gmail or Outlook. Same class of secret as the rows above, and it must
      // not outlive the account.
      await db.delete(connectorConnections).where(eq(connectorConnections.userId, userId));
      // The outbox may hold an unsent payload and external_links maps this user's rows into
      // other systems. Both go with the connection that produced them.
      await db.delete(connectorOutbox).where(eq(connectorOutbox.userId, userId));
      await db.delete(externalLinks).where(eq(externalLinks.userId, userId));
    },
  },
  events: {
    exports: [own(events), own(eventAttendees), own(eventCompanies), own(eventAliases)],
    counts: [events, eventAttendees],
    run: async (db, userId) => {
      // Before `contacts`: `event_attendees.contact_id` is `on delete set null`, so deleting
      // contacts first would rewrite every one of these rows on the way to deleting them.
      // Attendees are deleted explicitly rather than left to the cascade from `events` —
      // they carry their own `user_id` (which is why `smoke-purge` finds them), and a roster
      // holds names, emails and employers of people the user met.
      await db.delete(eventAttendees).where(eq(eventAttendees.userId, userId));
      // Cascades from `events`, and deleted explicitly for the same reason `eventAttendees`
      // is: it carries its own `user_id`, so `smoke-purge` requires it, and leaving it to a
      // cascade means a change to the FK silently strips it from account deletion.
      await db.delete(eventCompanies).where(eq(eventCompanies.userId, userId));
      // Before `events`, and explicitly: an alias row survives its event by design (`on
      // delete set null` is what makes a dismissal stick), so deleting events first would
      // leave a tombstone per event behind — a list of every Luma link and calendar UID the
      // user ever had, pointing at nothing, outliving the account.
      await db.delete(eventAliases).where(eq(eventAliases.userId, userId));
      // Covers sit at a public, guessable path (`event-covers/<eventId>`) with no foreign key:
      // read which are this user's before the rows go, delete them after (as with avatars).
      const coverRows = await db.execute(sql`
        SELECT cover_image_url AS url FROM events
         WHERE user_id = ${userId} AND cover_image_url LIKE '%.blob.vercel-storage.com/event-covers/%'
      `);
      const coverUrls = rowsOf<{ url: string }>(coverRows).map((r) => r.url);
      await db.delete(events).where(eq(events.userId, userId));
      if (coverUrls.length && hasBlobStorage()) await del(coverUrls).catch(() => {});
    },
  },
  goals: {
    exports: [own(userGoals)],
    counts: [userGoals],
    run: async (db, userId) => {
      await db.delete(userGoals).where(eq(userGoals.userId, userId));
    },
  },
  chat: {
    exports: [own(chatThreads), own(chatMessages), own(chatMemories), own(orbitVoiceSessions)],
    counts: [chatThreads],
    run: async (db, userId) => {
      await db.delete(orbitVoiceSessions).where(eq(orbitVoiceSessions.userId, userId));
      await db.delete(chatThreads).where(eq(chatThreads.userId, userId));
      await db.delete(chatMemories).where(eq(chatMemories.userId, userId));
    },
  },
  recruiters: {
    exports: [
      joined("user_recruiter_links", (userId, limit, offset) => sql`SELECT l.*, r.full_name AS recruiter_full_name, r.firm AS recruiter_firm FROM user_recruiter_links l JOIN recruiters r ON r.id = l.recruiter_id WHERE l.user_id = ${userId} ORDER BY l.id LIMIT ${limit} OFFSET ${offset}`),
      own(recruiterMessages),
      own(recruiterScanState),
      own(recruiterContactUnlocks),
      // Shared-directory rows this account created: who and which firm only. Contact details on
      // a shared row may have come from other users, which no column records, so they stay
      // out (this account's own copy of them is in `user_recruiter_links` above).
      joined("recruiters_created", (userId, limit, offset) => sql`SELECT id, full_name, firm, specialty, created_at FROM recruiters WHERE created_by_user_id = ${userId} ORDER BY id LIMIT ${limit} OFFSET ${offset}`),
    ],
    counts: [userRecruiterLinks, recruiterMessages, recruiterContactUnlocks],
    run: async (db, userId) => {
      // `recruiters.avg_rating` / `rating_count` / `log_count` are denormalized counters over
      // `user_recruiter_links`, and nothing recomputes them on delete. Without the recompute
      // below, every deletion permanently inflates those counters on each recruiter the user
      // had linked — the shared directory would drift further from the truth every time.
      const departingLinks = await db.query.userRecruiterLinks.findMany({
        where: eq(userRecruiterLinks.userId, userId),
        columns: { recruiterId: true, email: true, phone: true, linkedinUrl: true },
      });
      const linkedRecruiterIds = departingLinks.map((l) => l.recruiterId);

      // The drafts and sent messages themselves, which carry `subject` and `body` — the
      // user's own prose to a named third party — plus the Gmail message and thread ids that
      // locate them in a real mailbox. Deleted before the links so this cannot leave a
      // message pointing at a recruiter the user is no longer linked to.
      //
      // This was the THIRD table to reach production user-scoped and unpurged, after
      // `outlook_connections` and `suggested_reminders`. `scripts/smoke-purge.ts` derives its
      // list from `schema.ts` precisely so a new one fails the suite — it did, and the
      // failure was sitting red on main.
      await db.delete(recruiterContactUnlocks).where(eq(recruiterContactUnlocks.userId, userId));
      await db.delete(recruiterMessages).where(eq(recruiterMessages.userId, userId));
      await db.delete(userRecruiterLinks).where(eq(userRecruiterLinks.userId, userId));

      // Third-party PII nobody else holds: a canonical row whose only links were this user's.
      const ids = [...new Set(linkedRecruiterIds)];
      if (ids.length > 0) {
        await db.execute(sql`
          DELETE FROM recruiters r
           WHERE r.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
             AND NOT EXISTS (SELECT 1 FROM user_recruiter_links l WHERE l.recruiter_id = r.id)
        `);
      }
      await db
        .update(recruiters)
        .set({ createdByUserId: RECRUITER_DELETED_CREATOR })
        .where(eq(recruiters.createdByUserId, userId));
      // What this user contributed to rows others still use leaves with them.
      for (const link of departingLinks) {
        await rederiveSharedRecruiterPii(link.recruiterId, { withdrawn: link }).catch(() => {});
      }

      for (const recruiterId of new Set(linkedRecruiterIds)) {
        // Best-effort: a stale counter must not block deleting someone's data.
        await recomputeRecruiterRating(recruiterId).catch(() => {});
      }
      // The recruiter scan's watermark. Not derived from `gmail_connections`, so it
      // survives a disconnect/reconnect on purpose — but it must not survive the account.
      await db.delete(recruiterScanState).where(eq(recruiterScanState.userId, userId));
      // The Outlook scan's watermark is not a row of its own: it is the newest completed scan
      // job's frozen start time (`lastCompletedScanStart`). Left behind, "disconnect and delete
      // what was imported" would remove the recruiters but keep the record of having read the
      // mailbox, and the next Outlook scan would run incrementally — never re-reading the
      // history it just deleted. The rows cascade to `import_job_rows`.
      await db
        .delete(imports)
        .where(and(eq(imports.userId, userId), eq(imports.importType, OUTLOOK_SCAN_IMPORT_TYPE)));
    },
  },
  api: {
    exports: [
      own(apiKeys),
      own(webhookEndpoints),
      own(outboundWebhookDeliveries),
      own(apiIdempotencyKeys, "idempotency_key"),
      own(agentSendRequests),
      own(pushSubscriptions),
    ],
    counts: [
      apiKeys,
      webhookEndpoints,
      outboundWebhookDeliveries,
      apiIdempotencyKeys,
      agentSendRequests,
      pushSubscriptions,
    ],
    run: async (db, userId) => {
      // Web push subscriptions: the address of every browser this person allowed Radar to
      // reach. A subscription that outlives the data would still deliver to that device.
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
      // `api_keys` matters most: a key that outlives the data it reaches is a live credential
      // with nothing behind it. The deliveries go before the endpoints they reference,
      // because the FK cascades and the other order would rewrite rows on the way to
      // deleting them. `api_idempotency_keys` is a replay guard rather than content, but the
      // rule here admits no exceptions that are not written down — and this is the fifth
      // user-scoped table family caught by `scripts/smoke-purge.ts` rather than by review.
      await db.delete(apiKeys).where(eq(apiKeys.userId, userId));
      // Drafts an assistant wrote. They hold message bodies the user never sent, which is
      // exactly the kind of content a deletion is meant to take with it.
      await db.delete(agentSendRequests).where(eq(agentSendRequests.userId, userId));
      await db.delete(apiIdempotencyKeys).where(eq(apiIdempotencyKeys.userId, userId));
      await db
        .delete(outboundWebhookDeliveries)
        .where(eq(outboundWebhookDeliveries.userId, userId));
      await db.delete(webhookEndpoints).where(eq(webhookEndpoints.userId, userId));
    },
  },
  activity: {
    exports: [own(usageEvents), own(extensionUsage, "user_id"), own(errorEvents), own(gateEvents), own(planUpgradeEvents), own(pageViews), own(speechUsage), own(productEvents)],
    counts: [usageEvents, extensionUsage, errorEvents, gateEvents, planUpgradeEvents, speechUsage, productEvents],
    run: async (db, userId) => {
      await db.delete(usageEvents).where(eq(usageEvents.userId, userId));
      // Deepgram usage meter (v89) — same reasoning as `usage_events` above: it is a record
      // of what the account did, not a financial or operational record anyone else needs.
      await db.delete(speechUsage).where(eq(speechUsage.userId, userId));
      // The extension's per-user rate-limit window, keyed on `user_id` as the primary key
      // with no parent to cascade from. A counter, not prose — but it is keyed on the person,
      // and it was the FOURTH user-scoped table found unpurged. Caught the first time
      // `scripts/smoke-purge.ts` ran against a fresh database rather than one that happened
      // to carry a leftover row for its fixture user.
      await db.delete(extensionUsage).where(eq(extensionUsage.userId, userId));
      await db.delete(errorEvents).where(eq(errorEvents.userId, userId));
      await db.delete(gateEvents).where(eq(gateEvents.userId, userId));
      // Product telemetry (v181): ids, enums and counts keyed on the person — deleted outright.
      await db.delete(productEvents).where(eq(productEvents.userId, userId));
      // The account's own upgrade-celebration queue. Nothing outside this user reads it and
      // it carries no operational or financial value, so it is deleted outright rather than
      // anonymised the way `billing_events` is.
      await db.delete(planUpgradeEvents).where(eq(planUpgradeEvents.userId, userId));
      // ANONYMISED, NOT DELETED — same reasoning as `billing_events` below, with a sharper
      // point behind it. `page_views` is an aggregate traffic record: deleting a departing
      // account's rows would retroactively change how many people visited the site last
      // March, which is both wrong and the kind of wrong nobody would ever notice. Nulling
      // `user_id` keeps the count and removes the person — it also makes the privacy page
      // true rather than nearly true, since a view from a signed-in session is the one case
      // where `user_id` was ever set. Folded into `activity` (rather than gated on a full
      // purge like billing) because there is no live external state to protect here: unlike
      // a Stripe subscription, clearing "Usage and diagnostics" alone is a safe time to sever
      // this link too.
      await db.update(pageViews).set({ userId: null }).where(eq(pageViews.userId, userId));
    },
  },
  feedback: {
    exports: [own(feedback), withUrl(own(feedbackScreenshots), "/api/feedback/screenshots/"), own(feedbackMessages)],
    counts: [feedback, feedbackScreenshots, feedbackMessages],
    run: async (db, userId) => {
      // Both are personal — one is literally the user's own words — so erasure means
      // erasure, even though the churn reasons are exactly the feedback that leaves with the
      // account. That trade is the right way round; keeping them would mean a user who asked
      // to be deleted still has their opinion on file.
      //
      // Screenshots go first, and by hand rather than through the `on delete cascade`,
      // because the blob objects behind them have no foreign key and nothing else in Orbit
      // will ever come back for them. Best-effort on the blob side: a Blob outage must not be
      // able to block an erasure request, and the row going is the part that is the contract.
      const shots = await db
        .select({ blobUrl: feedbackScreenshots.blobUrl })
        .from(feedbackScreenshots)
        .where(eq(feedbackScreenshots.userId, userId));
      await db.delete(feedbackScreenshots).where(eq(feedbackScreenshots.userId, userId));
      for (const shot of shots) {
        if (!shot.blobUrl) continue;
        try {
          await del(shot.blobUrl);
        } catch {
          // See above. The row is gone either way; an orphaned object is a cost problem, not
          // a privacy one, and it is not worth failing a deletion request over.
        }
      }

      // The conversations too, operator replies included: every row carries the reporter's id.
      await db.delete(feedbackMessages).where(eq(feedbackMessages.userId, userId));
      await db.delete(feedback).where(eq(feedback.userId, userId));
    },
  },
  outreach: {
    exports: [
      own(outreachCampaigns),
      joined("outreach_prospects", (userId, limit, offset) => sql`SELECT p.* FROM outreach_prospects p JOIN outreach_campaigns c ON c.id = p.campaign_id WHERE c.user_id = ${userId} ORDER BY p.id LIMIT ${limit} OFFSET ${offset}`),
      joined("outreach_messages", (userId, limit, offset) => sql`SELECT m.* FROM outreach_messages m JOIN outreach_prospects p ON p.id = m.prospect_id JOIN outreach_campaigns c ON c.id = p.campaign_id WHERE c.user_id = ${userId} ORDER BY m.id LIMIT ${limit} OFFSET ${offset}`),
    ],
    counts: [outreachCampaigns],
    run: async (db, userId) => {
      await db.delete(outreachCampaigns).where(eq(outreachCampaigns.userId, userId));
    },
  },
  contacts: {
    exports: [
      contactsSource,
      own(companies),
      own(contactMerges),
      own(contactIdentities),
      own(duplicateSuggestions),
      own(contactChanges),
      own(targetCompanies),
      own(contactBriefs, "contact_id"),
      own(relationshipDigests, "contact_id"),
      own(contactProfiles),
      own(contactExperiences),
      own(contactCareerMoves),
      own(emailSends),
      // Derived from the notes, but derived about named people: AI-suggested opportunities,
      // which job postings matched them, and how often they come up (privacy audit F-10).
      own(contactOpportunities),
      own(jobPostingMatches),
      own(contactTouchCounts, "contact_id"),
      joined("contact_tags", (userId, limit, offset) => sql`SELECT ct.* FROM contact_tags ct JOIN contacts c ON c.id = ct.contact_id WHERE c.user_id = ${userId} ORDER BY ct.id LIMIT ${limit} OFFSET ${offset}`),
    ],
    // The `implies` list in `DATA_CATEGORY_META` is what stops this step from quietly
    // exceeding a partial request: `interactions`, `reminders`, `contact_embeddings` and
    // `contact_tags` are all `on delete cascade` from `contacts` and go the moment a
    // contact does, ticked or not.
    counts: [contacts, companies, contactMerges, emailSends],
    run: async (db, userId) => {
      // Queued and sent 1:1 mail. Deleted with contacts so a purge also stops anything still
      // waiting in the outbox — a queued send outliving its contact would still go out.
      await db.delete(emailSends).where(eq(emailSends.userId, userId));
      // Read before anything goes: the contact rows and merge snapshots are the only record
      // of which Blob objects are this user's. The objects have no foreign key to cascade.
      const photoRows = await db.execute(sql`
        SELECT profile_image_url AS url FROM contacts WHERE user_id = ${userId} AND profile_image_url LIKE '%.public.blob.vercel-storage.com/avatars/%'
        UNION
        SELECT loser_snapshot->>'profile_image_url' AS url FROM contact_merges WHERE user_id = ${userId} AND loser_snapshot->>'profile_image_url' LIKE '%.public.blob.vercel-storage.com/avatars/%'
      `);
      const photoUrls = rowsOf<{ url: string }>(photoRows).map((r) => r.url);
      // Duplicate-prevention rows. `contact_identities` and `duplicate_suggestions` do
      // cascade from `contacts`, but they are deleted explicitly for the same reason
      // `event_attendees` is: they carry their own `user_id`, so `smoke-purge` requires
      // them, and leaving them to a cascade means a change to that FK silently strips them
      // from account deletion.
      //
      // `contact_merges` is the one that genuinely must be here. It has NO foreign key on
      // either contact id — by design, since the losing contact's row is deleted — so
      // nothing cascades it, and `loser_snapshot` holds a whole archived contact: every
      // field of a person the user knew, surviving the deletion of the contact it came from.
      await db.delete(contactIdentities).where(eq(contactIdentities.userId, userId));
      await db.delete(duplicateSuggestions).where(eq(duplicateSuggestions.userId, userId));
      // Same reason: its own `user_id`, and old and new field values of people the user knew.
      await db.delete(contactChanges).where(eq(contactChanges.userId, userId));
      forgetDuplicateCount(userId);
      await db.delete(contactMerges).where(eq(contactMerges.userId, userId));
      // `contact_tags` has no `user_id` of its own, so it is deleted through its contacts.
      // One statement with a subquery, not a query for every contact followed by a delete
      // for each — that shape meant purging a 5,000-contact account took 5,001 round trips.
      await db.delete(contactTags).where(
        inArray(
          contactTags.contactId,
          db.select({ id: contacts.id }).from(contacts).where(eq(contacts.userId, userId))
        )
      );
      await db.delete(contacts).where(eq(contacts.userId, userId));
      contactCountChanged(userId);
      // Cascades from `companies`, and deleted explicitly for the same reason as the
      // duplicate-prevention rows above — it carries its own `user_id`. It's also a
      // statement of intent — where this person wants to work — which is not something to
      // leave behind.
      await db.delete(targetCompanies).where(eq(targetCompanies.userId, userId));
      await db.delete(companies).where(eq(companies.userId, userId));
      // After the rows: a Blob outage leaves orphaned objects, never undeleted people.
      await deleteAvatarBlobs(photoUrls);
      // Email attachments live under the user's own prefix, so the listing finds every one —
      // sent, queued or never sent — without a row to read first.
      if (hasBlobStorage()) await purgeEmailAttachmentsForUser(userId).catch(() => {});
    },
  },
  tags: {
    exports: [own(tags)],
    counts: [tags],
    run: async (db, userId) => {
      await db.delete(tags).where(eq(tags.userId, userId));
    },
  },
  preferences: {
    exports: [own(userSettings), own(draftEdits), own(draftFingerprints)],
    counts: [],
    run: async () => {
      // Handled by `purgeUserSettings` at the end of `purgeUserData`, not here: what survives
      // depends on `keepSettings`, which is a property of the caller rather than of the
      // category. Kept in the map so `Record<DataCategory, CategoryStep>` still forces
      // every category to be accounted for here.
    },
  },
};

export function exportSourcesFor(category: DataCategory): readonly ExportSource[] {
  return STEPS[category].exports;
}

export function countedTableNames(category: DataCategory): string[] {
  return STEPS[category].counts.map(getTableName);
}

/**
 * Everything on `user_settings` that is NOT the user's own content, and so survives a
 * delete. The reasoning is that "delete all data" means "delete the data I put in," not
 * "erase the account":
 *   - the BYO provider keys (`*_api_key_encrypted` for Gemini/OpenAI/Anthropic/Apollo/Resend/
 *     Twilio) plus `aiProvider`/`aiModel`, since a key without the selection that uses
 *     it is inert — these are credentials for third-party services the user pays for
 *     directly, not Orbit data about them, unlike the Gmail/Outlook OAuth tokens the
 *     `connections` step purges
 *   - `theme` and `desktopNotificationsEnabled`, cosmetic/device preferences rather than
 *     content
 *   - the Clerk identity mirror (`email`, `firstName`, `lastName`, `profileImageUrl`) and
 *     `createdAt` — account metadata, not something the user authored
 *   - billing/subscription fields — deleting these would silently disconnect a live
 *     subscription from Stripe or reverse a comp with no record of why
 *   - `suspendedAt`/`suspendedReason`/`suspendedBy` — an operator-set flag; a user's own
 *     "delete data" action must not be a backdoor out of a suspension
 *   - signup attribution and `lastActiveAt` — operational metadata about the account, not
 *     user-entered content
 * Everything else on the row — onboarding/wizard state, `desktopNotifiedIds`, `socialLinks`,
 * the calendar feed token and its timestamps, `recruiterSharing` (back to its default of 0,
 * revoking the opt-in since there is no longer data behind it to share) — genuinely is app
 * state tied to the data being deleted, so the row is deleted and recreated with nothing but
 * the id and the columns below, letting the rest fall back to a fresh row's defaults.
 *
 * ADDING A PER-USER FLAG? It belongs here unless it is content. A flag left off this list is
 * silently revoked by every delete, including a partial one.
 */
const PRESERVED_SETTINGS_COLUMNS = {
  geminiApiKeyEncrypted: true,
  openaiApiKeyEncrypted: true,
  anthropicApiKeyEncrypted: true,
  openrouterApiKeyEncrypted: true,
  typesafeApiKeyEncrypted: true,
  apolloApiKeyEncrypted: true,
  resendApiKeyEncrypted: true,
  twilioAccountSidEncrypted: true,
  twilioAuthTokenEncrypted: true,
  twilioFromNumber: true,
  aiProvider: true,
  aiModel: true,
  theme: true,
  desktopNotificationsEnabled: true,
  email: true,
  firstName: true,
  lastName: true,
  profileImageUrl: true,
  signupReferrer: true,
  signupUtmSource: true,
  signupUtmMedium: true,
  signupUtmCampaign: true,
  signupLandingPath: true,
  signupAttributedAt: true,
  compedPlan: true,
  lifetimePurchasedAt: true,
  // A deletion made while a Lifetime payment is still clearing must not strand it: the AI
  // gate reads this to recognise the payment before the webhook lands.
  lifetimeCheckoutSessionId: true,
  lifetimeCheckoutStartedAt: true,
  stripeCustomerId: true,
  subscriptionPlan: true,
  subscriptionStatus: true,
  subscriptionPeriodEnd: true,
  subscriptionEventAt: true,
  // Both were missing before pricing v2, so a partial delete reset an annual subscriber to
  // "never recorded", which reads as the monthly price.
  subscriptionMonthlyCents: true,
  subscriptionInterval: true,
  subscriptionPeriodStart: true,
  // Founding pricing is a promise made to the account, not to its contents.
  foundingEligible: true,
  foundingRedeemedAt: true,
  foundingWindowEndsAt: true,
  foundingSubscriptionId: true,
  aiKeyPreference: true,
  maxNudgeSeenAt: true,
  // Shown once per account; deleting data must not replay it.
  creditsIntroShownAt: true,
  // Credit emails: the person's choice, and what was already sent this cycle (so deleting
  // data mid-cycle never re-sends a notice).
  creditEmailEnabled: true,
  creditNoticePeriodStart: true,
  creditNoticeLevel: true,
  compedNote: true,
  compedAt: true,
  compedBy: true,
  suspendedAt: true,
  suspendedReason: true,
  suspendedBy: true,
  // Stealth admission is about the account, not its contents: a delete must not re-hold it.
  stealthClearedAt: true,
  createdAt: true,
  lastActiveAt: true,
  termsAcceptedAt: true,
  termsVersion: true,
  timelineBackfillEnabled: true,
  // A person who paused Radar did not ask for it back by deleting their data. The same goes
  // for autopilot, extension capture and the digest: preferences, not content. The digest's
  // week claim and unsubscribe hash survive too, so a delete neither re-sends this week's
  // email nor breaks the unsubscribe link in the last one.
  radarPaused: true,
  radarEnabledAt: true,
  radarOpenedAt: true,
  radarAutopilot: true,
  radarCaptureLinkedinActivity: true,
  radarDigestEnabled: true,
  radarDigestTz: true,
  radarDigestLastWeek: true,
  radarDigestUnsubTokenHash: true,
  // Same reasoning for the credit email: a delete must not break the link in the last one.
  creditEmailUnsubTokenHash: true,
  // Part of the Clerk identity mirror: without it, a replayed older user.updated could revert
  // the preserved email and name (audit L-07).
  clerkUserUpdatedAt: true,
} as const;

async function purgeUserSettings(db: Db, userId: string, keepSettings: boolean) {
  // Orbit's drafts next to what was sent (`@/lib/draft-edits`): learned writing preferences, and
  // messages to other people, so they always go with the preferences, kept settings or not.
  await db.delete(draftEdits).where(eq(draftEdits.userId, userId));
  // What Orbit remembers of messages that weren't in their own words. `own_words_since` goes with
  // the settings row below, so recording starts over instead of trusting what is gone.
  await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, userId));
  const preserved = keepSettings
    ? await db.query.userSettings.findFirst({
        where: eq(userSettings.userId, userId),
        columns: PRESERVED_SETTINGS_COLUMNS,
      })
    : undefined;
  await db.delete(userSettings).where(eq(userSettings.userId, userId));
  // The constellation's change counter (`constellation_versions`). Kept by triggers on the
  // contacts, tags and goals the steps before this one deleted, each of which moved it, so it
  // goes last: deleted any earlier, those deletes would have written it straight back.
  await db.delete(constellationVersions).where(eq(constellationVersions.userId, userId));
  if (preserved) {
    await db.insert(userSettings).values({ userId, ...preserved });
  }
}

export type PurgeOutcome = { runId: string | null; completed: PurgeStepKey[] };

/** Thrown when a step fails; the run stays `running` for `resumeStrandedPurges`. */
export class PurgeIncompleteError extends Error {
  readonly runId: string;
  readonly completed: PurgeStepKey[];
  readonly pending: PurgeStepKey[];
  constructor(runId: string, completed: PurgeStepKey[], pending: PurgeStepKey[], cause: unknown) {
    super(`Purge ${runId} stopped with ${pending.length} step(s) left`, { cause });
    this.name = "PurgeIncompleteError";
    this.runId = runId;
    this.completed = completed;
    this.pending = pending;
  }
}

/** A run touched more recently than this is assumed to still be in flight. */
export const PURGE_RESUME_AFTER_MS = 10 * 60 * 1000;
const PURGE_RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Keys a `billing_events.detail` writer could have filled with something personal. */
const BILLING_DETAIL_PERSONAL_KEYS = ["email", "name", "customerEmail", "customerName", "targetUserId", "userId", "ip"] as const;

async function runPurgeStep(db: Db, userId: string, key: PurgeStepKey, keepSettings: boolean, contactsToo: boolean) {
  if (key === "billing") {
    // Billing rows are the accounting record (finance keeps them), so they are anonymised:
    // the account id goes, and so does any personal field a writer put in `detail`. Stripe
    // object ids (charge, invoice, subscription) stay — they are what a refund is traced by.
    await db
      .update(billingEvents)
      .set({ userId: null, detail: sql`${billingEvents.detail} - ${sql.raw(BILLING_DETAIL_PERSONAL_KEYS.map((k) => `'${k}'`).join(" - "))}` })
      .where(eq(billingEvents.userId, userId));
    // The invitation ledger and the waitlist row are identity, not finance. The invite row is
    // kept so a wave's counts do not change retroactively, but it stops naming the person; the
    // waitlist row (email, name, UTMs) is deleted, which is what the waitlist notice promises
    // once someone has been let in. Runs before `preferences`, so the email is still readable.
    const [owner] = await db
      .select({ email: userSettings.email, stripeCustomerId: userSettings.stripeCustomerId })
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    await db
      .update(siteInvites)
      .set({ acceptedUserId: null, email: sql`'deleted-' || ${siteInvites.id}::text` })
      .where(eq(siteInvites.acceptedUserId, userId));
    await db.delete(interestListSignups).where(
      owner?.email
        ? or(eq(interestListSignups.userId, userId), eq(interestListSignups.email, owner.email.toLowerCase()))
        : eq(interestListSignups.userId, userId)
    );
    // The Stripe customer is NOT deleted (finance keeps its history); its metadata is marked
    // deleted so nobody reuses it. Best-effort: a Stripe outage must not block an erasure.
    if (!keepSettings && owner?.stripeCustomerId) {
      try {
        await retireStripeCustomer(owner.stripeCustomerId);
      } catch (err) {
        reportError(err, { where: "purge.stripe-customer-retire", userId });
      }
    }
    // Credit grants are money for the same reason billing rows are: a pack is cash received
    // and its unused credits are a liability, so the rows are anonymised, never deleted. The
    // account is gone, so whatever it had not spent is closed out as revoked — which is what
    // takes it off the outstanding-liability figure.
    await db
      .update(creditGrants)
      .set({
        userId: null,
        status: "revoked",
        revokedAt: sql`coalesce(${creditGrants.revokedAt}, now())`,
        revokedReason: sql`coalesce(${creditGrants.revokedReason}, 'account_deleted')`,
        microsRevoked: sql`coalesce(${creditGrants.microsRevoked}, 0) + ${creditGrants.microsRemaining}`,
        microsRemaining: 0,
        updatedAt: new Date(),
      })
      .where(eq(creditGrants.userId, userId));
    // A lock row, in-flight holds and monthly counters: operational, keyed on the person.
    await db.delete(creditHolds).where(eq(creditHolds.userId, userId));
    await db.delete(creditAccounts).where(eq(creditAccounts.userId, userId));
    await db.delete(planMeterUsage).where(eq(planMeterUsage.userId, userId));
    return;
  }
  if (key === "preferences") {
    // The settings row holds the only handle to the ElevenLabs dictionary: use it before it goes.
    await deleteElevenDictionary(userId);
    await purgeUserSettings(db, userId, keepSettings);
    return;
  }
  await STEPS[key].run(db, userId, contactsToo);
}

async function executePurgeRun(db: Db, run: DataPurgeRunRow): Promise<PurgeOutcome> {
  const plan = planPurgeSteps(run.categories, run.fullPurge);
  const done = new Set<string>(run.completedSteps);
  for (const key of plan) {
    if (done.has(key)) continue;
    try {
      await runPurgeStep(db, run.targetUserId, key, run.keepSettings, plan.includes("contacts"));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await db
        .update(dataPurgeRuns)
        .set({ lastError: `${key}: ${message}`.slice(0, 500) })
        .where(eq(dataPurgeRuns.id, run.id));
      throw new PurgeIncompleteError(
        run.id,
        plan.filter((k) => done.has(k)),
        plan.filter((k) => !done.has(k)),
        err
      );
    }
    done.add(key);
    await db
      .update(dataPurgeRuns)
      .set({ completedSteps: plan.filter((k) => done.has(k)) })
      .where(eq(dataPurgeRuns.id, run.id));
  }
  await db
    .update(dataPurgeRuns)
    .set({ status: "done", finishedAt: new Date(), lastError: null })
    .where(eq(dataPurgeRuns.id, run.id));
  return { runId: run.id, completed: plan };
}

/**
 * (keep the existing doc comment here, plus:)
 *
 * RESUMABLE. Every call is recorded in `data_purge_runs` before anything is deleted, and each
 * finished step is written back. A throw leaves the run `running` with its `last_error`, and
 * `resumeStrandedPurges` (the nightly job) re-runs what is left. neon-http has no
 * transactions, so this ledger is what stands in for one.
 */
export async function purgeUserData(
  userId: string,
  opts: { keepSettings?: boolean; only?: readonly DataCategory[] } = {}
): Promise<PurgeOutcome> {
  const keepSettings = opts.keepSettings ?? true;
  const selected = opts.only
    ? expandCategories(opts.only)
    : new Set<DataCategory>(DATA_CATEGORY_IDS);
  if (selected.size === 0) return { runId: null, completed: [] };
  const fullPurge = selected.size === DATA_CATEGORY_IDS.length;
  const db = await getDb();

  const [run] = await db
    .insert(dataPurgeRuns)
    .values({ targetUserId: userId, categories: [...selected], keepSettings, fullPurge })
    .returning();
  return executePurgeRun(db, run);
}

/** The nightly backstop: finish stranded runs, give up on hopeless ones, prune old ones. */
export async function resumeStrandedPurges(opts: { now: Date; limit?: number }) {
  const db = await getDb();
  const stats = { found: 0, finished: 0, stillFailing: 0, gaveUp: 0, pruned: 0 };
  const idleSince = new Date(opts.now.getTime() - PURGE_RESUME_AFTER_MS);
  const runs = await db
    .select()
    .from(dataPurgeRuns)
    .where(and(eq(dataPurgeRuns.status, "running"), lt(dataPurgeRuns.lastAttemptAt, idleSince)))
    .orderBy(asc(dataPurgeRuns.lastAttemptAt))
    .limit(opts.limit ?? 10);
  stats.found = runs.length;

  for (const run of runs) {
    if (run.attempts >= PURGE_MAX_ATTEMPTS) {
      await db.update(dataPurgeRuns).set({ status: "failed" }).where(eq(dataPurgeRuns.id, run.id));
      stats.gaveUp += 1;
      continue;
    }
    const attempts = run.attempts + 1;
    await db
      .update(dataPurgeRuns)
      .set({ attempts, lastAttemptAt: opts.now })
      .where(eq(dataPurgeRuns.id, run.id));
    try {
      await executePurgeRun(db, { ...run, attempts });
      stats.finished += 1;
    } catch {
      stats.stillFailing += 1;
    }
  }

  const pruneBefore = new Date(opts.now.getTime() - PURGE_RUN_RETENTION_MS);
  const pruned = await db
    .delete(dataPurgeRuns)
    .where(and(eq(dataPurgeRuns.status, "done"), lt(dataPurgeRuns.finishedAt, pruneBefore)))
    .returning();
  stats.pruned = pruned.length;
  return stats;
}

/**
 * How many rows each category would delete, so the dialog can say "1,240 contacts" instead
 * of asking someone to guess.
 *
 * One statement with a scalar subquery per table rather than a count per table: this runs on
 * dialog open, and the neon-http driver charges a round trip for every statement.
 */
export async function getDataFootprint(
  userId: string
): Promise<Record<DataCategory, number>> {
  const db = await getDb();
  const tableNames = [
    ...new Set(
      Object.values(STEPS).flatMap((step) => step.counts.map(getTableName))
    ),
  ];

  const result = await db.execute(
    sql`SELECT ${sql.join(
      tableNames.map(
        (name) =>
          sql`(SELECT count(*)::int FROM ${sql.identifier(name)} WHERE user_id = ${userId}) AS ${sql.identifier(name)}`
      ),
      sql`, `
    )}`
  );
  const row = rowsOf<Record<string, number>>(result)[0] ?? {};

  const footprint = {} as Record<DataCategory, number>;
  for (const { id } of DATA_CATEGORY_META) {
    footprint[id] = STEPS[id].counts.reduce(
      (sum, table) => sum + (Number(row[getTableName(table)]) || 0),
      0
    );
  }
  return footprint;
}

/**
 * A purge's result in the shape the settings dialog shows: categories only (the billing step
 * is bookkeeping, not something the user picked), and a stop reported as data rather than a
 * throw, because a thrown server-action error reaches production only as a digest.
 */
export async function deletionOutcome(
  runPurge: () => Promise<PurgeOutcome>
): Promise<{ deleted: DataCategory[]; pending: DataCategory[] }> {
  try {
    const outcome = await runPurge();
    return { deleted: outcome.completed.filter(isDataCategory), pending: [] };
  } catch (err) {
    if (!(err instanceof PurgeIncompleteError)) throw err;
    return {
      deleted: err.completed.filter(isDataCategory),
      pending: err.pending.filter(isDataCategory),
    };
  }
}
