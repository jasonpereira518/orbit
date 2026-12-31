/**
 * Asserts `purgeUserData` leaves nothing behind, table by table.
 *
 * This exists because the same bug class has bitten twice: `outlook_connections` and
 * `suggested_reminders` both carried `user_id`, both looked like they would be covered by
 * something else, and both silently survived account deletion — one holding encrypted OAuth
 * refresh tokens, the other holding excerpts of the user's own notes.
 *
 * The table list is DERIVED from the schema at runtime rather than hand-written, so a new
 * user-scoped table added later fails this test until it is either purged explicitly or
 * covered by a cascade. That is the whole point — a hand-maintained list would have the
 * same blind spot as the code it is checking.
 *
 * Run: npx tsx scripts/smoke-purge.ts
 */
import { randomUUID } from "node:crypto";
import "./smoke/_env";

import { eq, getTableColumns, getTableName, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { getDb, rowsOf } from "../src/db";
import * as schema from "../src/db/schema";
import { purgeUserData } from "../src/lib/user-data";
import { DATA_CATEGORY_META } from "../src/lib/data-categories";

const USER = "smoke-purge-user";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

/** Every exported pgTable that carries a `user_id` column. */
function userScopedTables(): Array<{ name: string; table: PgTable }> {
  const found: Array<{ name: string; table: PgTable }> = [];
  for (const value of Object.values(schema)) {
    if (!(value instanceof PgTable)) continue;
    const columns = getTableColumns(value);
    if (!("userId" in columns)) continue;
    found.push({ name: getTableName(value), table: value });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

async function countFor(tableName: string) {
  const db = await getDb();
  const result = await db.execute(
    sql.raw(
      `SELECT count(*)::int AS n FROM ${tableName} WHERE user_id = '${USER}'`
    )
  );
  return rowsOf<{ n: number }>(result)[0]?.n ?? 0;
}

async function seed() {
  const db = await getDb();
  const now = new Date();

  await db.insert(schema.userSettings).values({
    userId: USER,
    email: `${USER}@example.test`,
    // The BYO provider key is a deliberate survivor of purge — see `purgeUserData`.
    // The calendar feed token is not, and must not outlive the account.
    geminiApiKeyEncrypted: "ciphertext",
    calendarFeedToken: "feed-token",
    ownWordsSince: new Date(),
  });

  const [company] = await db
    .insert(schema.companies)
    .values({ userId: USER, name: "Acme", nameNormalized: "acme" })
    .returning();

  const [contact] = await db
    .insert(schema.contacts)
    .values({ userId: USER, fullName: "Ada Lovelace", companyId: company.id })
    .returning();

  const [tag] = await db
    .insert(schema.tags)
    .values({ userId: USER, name: "friend" })
    .returning();
  await db.insert(schema.contactTags).values({ contactId: contact.id, tagId: tag.id });

  await db.insert(schema.userGoals).values({ userId: USER, text: "meet more people" });
  await db.insert(schema.chatMemories).values({ userId: USER, text: "raising a seed round" });

  const [feedbackRow] = await db
    .insert(schema.feedback)
    .values({
      userId: USER,
      kind: "churn_reason",
      text: "their own words about Orbit",
    })
    .returning();

  // Carries `user_id` of its own rather than relying on the cascade from `feedback` —
  // which is exactly why `userScopedTables()` finds it, and why it needs a row here.
  await db.insert(schema.feedbackScreenshots).values({
    feedbackId: feedbackRow.id,
    userId: USER,
    storage: "inline",
    inlineData: "aGVsbG8=",
    contentType: "image/webp",
    byteSize: 5,
  });

  // The conversation on it — every row carries the reporter's id, operator replies included.
  await db.insert(schema.feedbackMessages).values({
    feedbackId: feedbackRow.id,
    userId: USER,
    author: "operator",
    body: "the operator's reply to them",
  });

  await db.insert(schema.gateEvents).values({
    userId: USER,
    feature: "contacts",
    plan: "free",
  });

  // v181 telemetry and identity links. product_events is deleted with "activity"; the waitlist
  // row an account came from is deleted on a full purge (the waitlist notice promises that once
  // someone has been let in), and the invite ledger row is anonymised rather than deleted.
  await db.insert(schema.productEvents).values({
    id: randomUUID(),
    name: "capture_saved",
    surface: "web",
    actor: "user",
    userId: USER,
    properties: { source_kind: "text" },
  });
  await db.insert(schema.interestListSignups).values({
    email: `${USER}@example.test`,
    unsubscribeToken: `${USER}-unsub`,
    userId: USER,
  });
  await db.insert(schema.siteInvites).values({
    email: `${USER}@example.test`,
    acceptedUserId: USER,
    source: "waitlist",
  });

  // Anonymised rather than deleted on purge — see `purgeUserData`. The count below is
  // `WHERE user_id = USER`, so nulling the column satisfies the no-leak check honestly.
  await db.insert(schema.billingEvents).values({
    source: "clerk",
    eventId: `${USER}-evt`,
    kind: "new",
    userId: USER,
    mrrDeltaCents: 500,
    effectiveAt: now,
  });

  // Pricing v2 credit ledger: a pack (money, so anonymised like billing_events), the lock
  // row, an in-flight hold and a monthly meter (all deleted).
  await db.insert(schema.creditGrants).values({
    userId: USER,
    kind: "pack",
    grantKey: `${USER}-pack`,
    microsGranted: 2_500_000,
    microsRemaining: 1_000_000,
    amountCents: 500,
    stripeRef: `cs_${USER}`,
  });
  await db.insert(schema.creditAccounts).values({ userId: USER });
  await db.insert(schema.creditHolds).values({
    userId: USER,
    micros: 20_000,
    operation: "chat.answer",
    expiresAt: new Date(now.getTime() + 60_000),
  });
  await db.insert(schema.planMeterUsage).values({
    userId: USER,
    meter: "hosted_enrichment",
    periodKey: "2026-09",
    used: 3,
  });

  await db.insert(schema.closenessCohorts).values({
    userId: USER,
    snapshot: {
      n: 1,
      evidencedN: 1,
      coverage: 1,
      relativeWeight: 0,
      quantiles: [0.5],
      averageRaw: 0.5,
      maxCompany: 1,
      maxSchool: 1,
      userDomain: null,
      mailConnected: false,
    },
    contactCount: 1,
  });

  // Email insights: a thread and the event read from it. Derived from the user's mail, so
  // both must leave with an insights delete.
  const [emailThread] = await db
    .insert(schema.emailThreads)
    .values({
      userId: USER,
      threadId: "smoke-purge-thread",
      lastMessageId: "smoke-purge-message",
      subject: "Thank you for applying",
      participants: ["no-reply@example.com"],
      decision: "ats_rule",
      status: "done",
    })
    .returning();
  await db.insert(schema.emailEvents).values({
    userId: USER,
    threadRowId: emailThread.id,
    kind: "process_update",
    stage: "applied",
    occurredAt: now,
    summary: "Applied",
    evidenceQuote: "We have received your application.",
  });
  // The person's corrections to the Recruiting board: a company named in that mail.
  await db.insert(schema.recruitingOverrides).values({ userId: USER, companyKey: "stripe", hiddenAt: now });

  const [interaction] = await db
    .insert(schema.interactions)
    .values({
      userId: USER,
      contactId: contact.id,
      interactionType: "note",
      rawNotes: "private note about a real person",
    })
    .returning();

  // The pasted text a note was parsed out of. Nothing cascades this — both
  // `note_batch_id` columns are plain uuids with no foreign key — so it only leaves with
  // the explicit delete in `purgeUserData`.
  const [noteBatch] = await db
    .insert(schema.noteBatches)
    .values({
      userId: USER,
      sourceHash: "note-batch-hash",
      sourceText: "the raw notes the user pasted, about named people",
      anchorDate: now,
      result: {} as never,
    })
    .returning();

  // A photo of the user's notes, one attached and one from a capture never saved. The
  // unattached one is the case a cascade from `note_batches` cannot reach.
  await db.insert(schema.capturePhotos).values([
    {
      userId: USER,
      noteBatchId: noteBatch.id,
      storage: "inline",
      inlineData: "aGVsbG8=",
      contentType: "image/jpeg",
      byteSize: 5,
    },
    {
      userId: USER,
      noteBatchId: null,
      storage: "inline",
      inlineData: "aGVsbG8=",
      contentType: "image/jpeg",
      byteSize: 5,
    },
  ]);

  // A recorded call and one line of it. The segment carries its own `user_id` and is
  // deleted explicitly, though it would also cascade from the session.
  const [meetingRow] = await db
    .insert(schema.meetingSessions)
    .values({ userId: USER, title: "Weekly sync" })
    .returning();
  await db.insert(schema.meetingTranscriptSegments).values({
    sessionId: meetingRow.id,
    userId: USER,
    seq: 0,
    startMs: 0,
    endMs: 60_000,
    text: "what everyone on the call said, verbatim",
    engine: "whisper",
  });

  // The Deepgram usage meter (v89). Tied to the same session id as the segment above —
  // the unique index on `session_id` is what makes a meeting's usage one row that grows.
  await db.insert(schema.speechUsage).values({
    userId: USER,
    kind: "meeting",
    seconds: 60,
    source: "stream",
    sessionId: meetingRow.id,
  });

  // Cascade-covered (from `contacts` / `interactions`), seeded anyway: the cascade is the
  // thing under test, and an unseeded table proves nothing about it.
  await db.insert(schema.contactBriefs).values({
    userId: USER,
    contactId: contact.id,
    standing: "a generated summary of a real relationship",
  });

  // Cascade-covered (from `contacts`), seeded anyway: the cascade is the thing under test,
  // and an unseeded table proves nothing about it. Holds the prose half of a captured
  // LinkedIn profile — headline, about, skills — for a real named person.
  await db.insert(schema.contactProfiles).values({
    userId: USER,
    contactId: contact.id,
    headline: "Computer Scientist at Acme",
    source: "extension",
  });

  // Cascade-covered (from `contacts`), seeded anyway, same reasoning as `contactProfiles`
  // above. Holds one role/school entry from that same captured profile.
  await db.insert(schema.contactExperiences).values({
    userId: USER,
    contactId: contact.id,
    kind: "role",
    organization: "Acme",
    organizationNormalized: "acme",
    source: "extension",
  });

  // Cascade-covered (from `contacts`), seeded anyway: the job-movement log.
  await db.insert(schema.contactCareerMoves).values({
    userId: USER,
    contactId: contact.id,
    kind: "joined",
    fromOrg: "Initech",
    toOrg: "Acme",
    source: "web",
    dedupeKey: "purge-smoke-move",
  });

  await db.insert(schema.actionItems).values({
    userId: USER,
    contactId: contact.id,
    interactionId: interaction.id,
    text: "send them the deck",
    itemHash: "action-item-hash",
  });

  // The relationship engine's per-contact digest and the run that produced it.
  await db.insert(schema.relationshipDigests).values({ userId: USER, contactId: contact.id, summary: "Talks about the deck." });
  await db.insert(schema.relationshipRuns).values({ userId: USER, status: "done" });

  await db.insert(schema.interactionMentions).values({
    userId: USER,
    interactionId: interaction.id,
    contactId: contact.id,
    mentionText: "Ada",
    confidence: 0.9,
    matchedBy: "exact_name",
  });

  // Cascade-covered (from `contacts`), seeded anyway, same reasoning as `contactBriefs`.
  // A typed opportunity carries a verbatim sentence out of someone's notes, so it is at
  // least as sensitive as the interaction it came from and must leave with the account.
  await db.insert(schema.contactOpportunities).values({
    userId: USER,
    contactId: contact.id,
    kind: "internship",
    label: "summer internship on the infra team",
    sourceInteractionId: interaction.id,
    sourceExcerpt: "she said they open summer internship applications in October",
    createdBy: "ai",
    itemHash: "opportunity-hash",
  });

  // `job_feed_sources` and `job_postings` are global, so `userScopedTables()` skips them —
  // but a MATCH names one of this user's contacts, carries a `user_id`, and is therefore
  // account data. Seeded from a real posting row so the cascade from `contacts` is what is
  // actually under test, not an orphan insert.
  const [feedSource] = await db
    .insert(schema.jobFeedSources)
    .values({
      id: "smoke.purge.feed",
      label: "Smoke feed",
      url: "https://example.com/listings.json",
      season: "Summer 2027",
    })
    .returning();
  const [posting] = await db
    .insert(schema.jobPostings)
    .values({
      sourceId: feedSource.id,
      externalId: "smoke-posting-1",
      companyName: "Acme",
      companyKey: "acme",
      title: "Software Engineer Intern",
      url: "https://example.com/jobs/1",
      terms: ["Summer 2027"],
      locations: ["Remote"],
      datePosted: new Date(),
      dateUpdated: new Date(),
    })
    .returning();
  await db.insert(schema.jobPostingMatches).values({
    userId: USER,
    postingId: posting.id,
    contactId: contact.id,
    companyKey: "acme",
    matchKind: "internship",
  });

  const [list] = await db
    .insert(schema.reminderLists)
    .values({ userId: USER, name: "Inbox", nameNormalized: "inbox" })
    .returning();

  const [reminder] = await db
    .insert(schema.reminders)
    .values({
      userId: USER,
      contactId: contact.id,
      listId: list.id,
      title: "follow up",
      dueDate: now,
    })
    .returning();

  // The FKs below are `on delete set null`, so this row outlives both of them.
  await db.insert(schema.suggestedReminders).values({
    userId: USER,
    contactId: contact.id,
    reminderId: reminder.id,
    captureBatchId: crypto.randomUUID(),
    title: "coffee next week",
    rawDatePhrase: "next week",
    dueDate: now,
    sourceExcerpt: "an excerpt of the user's own notes",
    sourceHash: "hash-a",
    itemHash: "hash-b",
  });

  const [importJob] = await db
    .insert(schema.imports)
    .values({ userId: USER, importType: "linkedin_connections" })
    .returning();

  await db.insert(schema.importJobRows).values({
    importId: importJob.id,
    userId: USER,
    rowIndex: 0,
    payload: {} as never,
  });

  await db.insert(schema.importFiles).values({
    importId: importJob.id,
    userId: USER,
    path: "Invitations.csv",
    byteSize: 1,
    role: "parsed",
    gz: "",
  });

  await db.insert(schema.calendarSubscriptions).values({
    userId: USER,
    icsUrl: "https://example.test/feed.ics",
  });

  // A scan handoff in flight when the account is deleted: a live grant, and a transcript
  // of the user's notes sitting behind it.
  await db.insert(schema.captureHandoffs).values({
    userId: USER,
    tokenHash: "0".repeat(64),
    expiresAt: new Date(Date.now() + 600_000),
    transcript: "Ada Lovelace — Analytical Engines",
  });

  // A capture mid-review, and the name it set aside.
  await db.insert(schema.captureJobs).values({
    userId: USER,
    sourceKind: "messy",
    status: "reviewing",
    inputText: "Met Ada Lovelace at the engine demo",
  });
  await db.insert(schema.ignoredPeople).values({
    userId: USER,
    nameKey: "charles babbage",
    displayName: "Charles Babbage",
    reason: "mentioned",
  });

  await db.insert(schema.aiSuggestions).values({
    userId: USER,
    suggestionType: "dormant_high_value",
    title: "Reach out",
  });

  // Radar: a live recommendation (cascades from contacts), a "not for this person" that
  // must not outlive the account, and a run ledger row, which has no FK at all.
  await db.insert(schema.recommendations).values({
    userId: USER,
    contactId: contact.id,
    kind: "reconnect",
    score: 30,
    bucket: "later",
    expiresAt: new Date(Date.now() + 7 * 86_400_000),
    inputsHash: "h",
  });
  await db.insert(schema.recommendationFeedback).values({
    userId: USER,
    contactId: contact.id,
    action: "never",
  });
  await db.insert(schema.radarRuns).values({ userId: USER, trigger: "manual" });
  await db.insert(schema.userProjects).values({ userId: USER, title: "Smoke project", detectedFrom: "manual" });
  await db.insert(schema.radarOpportunities).values({ userId: USER, kind: "event", title: "Smoke meetup", dedupeKey: "smoke-purge-opportunity" });
  await db.insert(schema.pushSubscriptions).values({ userId: USER, endpoint: "https://push.example.com/smoke-purge", p256dh: "smoke-key", auth: "smoke-auth" });
  await db.insert(schema.contactSignals).values({
    userId: USER,
    contactId: contact.id,
    kind: "linkedin_activity",
    occurredAt: new Date(),
    source: "linkedin",
    payload: { excerpt: "Shipped our new API today", network: "linkedin", url: null },
    dedupeHash: "smoke-purge-signal",
  });

  // Background AI still in flight at a provider when the account went.
  await db.insert(schema.aiBatchJobs).values({
    userId: USER,
    operation: "relationship.digest",
    provider: "gemini",
    model: "gemini-3.5-flash",
    keyOwner: "user",
    providerBatchId: "batches/smoke-purge",
    requestCount: 1,
    payload: { items: [] },
  });

  // A remembered AI answer: a recruiter verdict, a profile read or a draft — prose derived
  // from this person's mail and contacts, so it goes with their data.
  await db.insert(schema.aiResultCache).values({
    userId: USER,
    operation: "followup.draft",
    inputHash: "smoke-purge-hash",
    result: { v: "Great catching up last week — here is the deck I promised." },
  });

  await db.insert(schema.outreachCampaigns).values({ userId: USER, name: "Campaign" });

  await db.insert(schema.contactEmbeddings).values({
    userId: USER,
    contactId: contact.id,
    sourceType: "note",
    embedding: [0.1, 0.2],
    content: "embedded note content",
  });

  // A passage of the user's own note. Derived data, but derived from the most personal text
  // in the product — a deletion that left these behind would leave the notes behind.
  await db.insert(schema.memoryChunks).values({
    userId: USER,
    sourceKind: "interaction",
    sourceId: interaction.id,
    contactId: contact.id,
    contactIds: [contact.id],
    occurredAt: new Date(),
    chunkIndex: 0,
    content: "2026-03-12 · Note · Ada Lovelace\nShe is raising a Series A.",
    contentHash: "smoke-purge-memory-chunk-hash",
  });

  await db.insert(schema.embeddingFailures).values({
    userId: USER,
    sourceType: "meeting",
    sourceId: `cal:evt-unembeddable:${contact.id}`,
    errorKind: "other",
  });

  const [recruiter] = await db
    .insert(schema.recruiters)
    .values({ fullName: "Rec Ruiter", nameNormalized: "rec ruiter" })
    .returning();
  await db
    .insert(schema.userRecruiterLinks)
    .values({ userId: USER, recruiterId: recruiter.id });

  // Carries the user's own prose to a named third party, plus the Gmail ids that locate it
  // in a real mailbox. Exactly the class of row this suite exists to catch.
  await db.insert(schema.recruiterMessages).values({
    userId: USER,
    recruiterId: recruiter.id,
    intent: "set_up_chat",
    subject: "Following up on the role",
    body: "prose the user wrote about a real person",
  });

  // The recruiter scan's watermark, kept separate from `gmail_connections` on purpose but
  // no less user data than anything else here.
  await db.insert(schema.recruiterScanState).values({ userId: USER });
  await db.insert(schema.recruiterContactUnlocks).values({
    userId: USER,
    recruiterId: recruiter.id,
    costCredits: 1,
  });
  await db.insert(schema.cloudNoteSources).values({ userId: USER, provider: "google", cursor: "c1" });
  await db.insert(schema.cloudNoteFiles).values({ userId: USER, provider: "google", fileId: "doc-1", name: "1:1 notes" });

  // Duplicate-prevention rows. `contact_merges` is the one that matters most here: it has
  // no foreign key to either contact (the losing contact's row is deleted by design), so
  // nothing cascades it — and `loser_snapshot` is a whole archived contact, every field of
  // a person the user knew, which would otherwise outlive the account.
  await db.insert(schema.contactIdentities).values({
    userId: USER,
    contactId: contact.id,
    kind: "email",
    value: "ada@analytical.io",
  });
  const [otherContact] = await db
    .insert(schema.contacts)
    .values({ userId: USER, fullName: "Ada Lovelace (dup)" })
    .returning();
  await db.insert(schema.duplicateSuggestions).values({
    userId: USER,
    contactAId: contact.id < otherContact.id ? contact.id : otherContact.id,
    contactBId: contact.id < otherContact.id ? otherContact.id : contact.id,
    reason: "Same full name",
    confidence: 0.6,
  });
  await db.insert(schema.draftEdits).values({
    userId: USER,
    surface: "chat",
    kind: "email",
    aiText: "Hi Ada, good to see you.",
    finalText: "Hey Ada, good to see you.",
  });
  await db.insert(schema.draftFingerprints).values({ userId: USER, textHash: "0".repeat(16), runs: ["1".repeat(16)] });
  await db.insert(schema.contactChanges).values({
    userId: USER,
    contactId: contact.id,
    field: "company",
    before: "Analytical Engines",
    after: "Babbage & Co",
    source: "job_move",
    status: "suggested",
  });
  await db.insert(schema.contactMerges).values({
    userId: USER,
    winnerContactId: contact.id,
    loserContactId: otherContact.id,
    loserSnapshot: { full_name: "Ada Lovelace (dup)", email: "ada@analytical.io" },
    status: "done",
  });

  // An event, its roster, and a stored provider credential. The roster row deliberately
  // points at `contact` so the purge also has to survive the `ON DELETE SET NULL` FK — the
  // ordering bug that would otherwise rewrite every attendee on the way to deleting it.
  const [eventRow] = await db
    .insert(schema.events)
    .values({ userId: USER, title: "Deep Learning Summit", venue: "Moscone" })
    .returning();
  await db.insert(schema.eventAttendees).values({
    eventId: eventRow.id,
    userId: USER,
    fullName: "Ada Lovelace",
    email: "ada@analytical.io",
    contactId: contact.id,
    identityKey: "em:ada@analytical.io",
  });
  // Two aliases: one live, one a TOMBSTONE (`event_id` null), which is the row that would
  // outlive the account if purge left it to the `ON DELETE SET NULL` cascade. It holds the
  // user's calendar UIDs and event links.
  await db.insert(schema.eventAliases).values([
    {
      userId: USER,
      kind: "url",
      value: "luma.com/deep-learning-summit",
      eventId: eventRow.id,
      source: "gcal",
    },
    { userId: USER, kind: "source_ref", value: "gcal:dismissed-uid", eventId: null, source: "gcal" },
  ]);
  // A company at the event, and the same company on the user's target list — a statement
  // about where they want to work, which must not outlive the account.
  const [exhibitor] = await db
    .insert(schema.companies)
    .values({ userId: USER, name: "Stripe", nameNormalized: "stripe" })
    .returning();
  await db.insert(schema.eventCompanies).values({
    userId: USER,
    eventId: eventRow.id,
    companyId: exhibitor.id,
    role: "exhibitor",
    source: "paste",
  });
  await db.insert(schema.targetCompanies).values({
    userId: USER,
    companyId: exhibitor.id,
    priority: 1,
  });
  // Same class of secret as the Gmail/Outlook rows below.
  await db.insert(schema.eventProviderConnections).values({
    userId: USER,
    provider: "luma",
    authKind: "api_key",
    apiKeyEncrypted: "ciphertext-luma-key",
  });
  // Same class of secret as the rows above, for a connector that is not Gmail or Outlook.
  await db.insert(schema.connectorConnections).values({
    userId: USER,
    connectorId: "hubspot",
    authKind: "oauth2",
    accessTokenEncrypted: "ciphertext-hubspot-access",
    refreshTokenEncrypted: "ciphertext-hubspot-refresh",
  });
  // Maps this user's rows into someone else's system; must not outlive the connection.
  await db.insert(schema.externalLinks).values({
    userId: USER,
    connectorId: "apple_reminders",
    entityType: "reminder",
    entityId: "rem-1",
    remoteId: "remote-1",
  });
  // A pending write, possibly still carrying an unsent payload.
  await db.insert(schema.connectorOutbox).values({
    userId: USER,
    connectorId: "apple_reminders",
    action: "writeTask",
    entityType: "reminder",
    entityId: "rem-1",
    payload: { title: "Follow up" },
  });

  for (const table of [schema.gmailConnections, schema.outlookConnections]) {
    await db.insert(table).values({
      userId: USER,
      emailAddress: `${USER}@example.test`,
      accessTokenEncrypted: "ciphertext-access",
      refreshTokenEncrypted: "ciphertext-refresh",
    });
  }

  // An iCloud connection: an app-specific password rather than OAuth tokens.
  await db.insert(schema.appleConnections).values({
    userId: USER,
    emailAddress: `${USER}@icloud.test`,
    appPasswordEncrypted: "ciphertext-app-password",
    principalUrl: "https://caldav.icloud.com/1/principal/",
    calendarHomeUrl: "https://caldav.icloud.com/1/calendars/",
  });

  // A calendar picked off one of the connections above. No FK to any of the three connection
  // tables by design (they are separate — see provider-connections.ts), so any uuid does.
  const [calendarSource] = await db
    .insert(schema.calendarSources)
    .values({
      userId: USER,
      provider: "google",
      connectionId: randomUUID(),
      calendarId: "primary",
    })
    .returning();
  await db.insert(schema.calendarEvents).values({
    userId: USER,
    sourceId: calendarSource.id,
    providerEventId: "evt-1",
    title: "Coffee",
    startAt: new Date(),
  });

  const [thread] = await db
    .insert(schema.chatThreads)
    .values({ userId: USER, title: "thread" })
    .returning();
  await db.insert(schema.orbitVoiceSessions).values({
    userId: USER, threadId: thread.id, expiresAt: new Date(Date.now() + 600000),
    scope: { contacts: [[contact.id, "Ada Lovelace"]] },
  });
  await db.insert(schema.chatMessages).values({
    threadId: thread.id,
    userId: USER,
    role: "user",
    content: "a private question about my network",
  });

  await db.insert(schema.errorEvents).values({
    userId: USER,
    source: "oauth.gmail.callback",
    kind: "token_exchange_failed",
    message: "system error text",
  });

  await db.insert(schema.usageEvents).values({
    userId: USER,
    operation: "capture.parse",
    provider: "gemini",
    model: "gemini-3.5-flash",
    kind: "completion",
    keyOwner: "user",
  });

  // Per-user rate-limit window for the browser extension. Keyed on user id and nothing
  // else, so it is easy to forget it is personal data at all — which is how it became the
  // fourth user-scoped table to ship unpurged (found the first time this suite ran on a
  // fresh database instead of one that happened to hold a leftover row).
  // The account's own upgrade-celebration queue — deleted outright on purge.
  await db.insert(schema.planUpgradeEvents).values({
    userId: USER,
    plan: "orbit",
    source: "subscription",
    eventKey: `${USER}-upgrade`,
  });

  await db.insert(schema.extensionUsage).values({ userId: USER, requestCount: 3, aiCount: 1 });

  // The connector platform. `api_keys` is the one that would matter most if it survived a
  // deletion: a credential with no owning account still works.
  await db.insert(schema.apiKeys).values({
    userId: USER,
    name: "purge fixture",
    prefix: "orb_live_deadbeef",
    keyHash: "0".repeat(64),
    scopes: ["read"],
  });
  await db.insert(schema.assistantConnections).values({
    userId: USER,
    credential: "oauth:purge-fixture",
    via: "oauth",
    client: "claude",
  });
  // A message an assistant drafted. It holds a body the user never sent, which is exactly
  // the kind of content a deletion has to take with it.
  // A queued outbound email, body included.
  await db.insert(schema.emailSends).values({
    userId: USER,
    provider: "gmail",
    fromEmail: "me@example.org",
    to: ["friend@example.org"],
    subject: "Hi",
    bodyText: "Unsent body",
    origin: "compose",
    sendAt: new Date(),
    rfcMessageId: "<smoke-purge@orbit>",
  });
  await db.insert(schema.agentSendRequests).values({
    userId: USER,
    toEmail: "someone@example.org",
    body: "purge fixture",
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  await db.insert(schema.apiIdempotencyKeys).values({
    userId: USER,
    idempotencyKey: "purge-fixture",
    requestHash: "abc",
    statusCode: 200,
    responseBody: {},
  });
  const [endpoint] = await db
    .insert(schema.webhookEndpoints)
    .values({
      userId: USER,
      url: "https://example.com/hook",
      secretEncrypted: "enc",
      eventTypes: ["contact.created"],
      status: "active",
    })
    .returning();
  await db.insert(schema.outboundWebhookDeliveries).values({
    userId: USER,
    endpointId: endpoint.id,
    eventId: "evt_purge_fixture",
    eventType: "contact.created",
    payload: {},
  });

  // A page view from a signed-in session. Purge ANONYMISES this rather than deleting it,
  // the same way it treats billing_events — so like that row, it survives its own cleanup.
  await db.insert(schema.pageViews).values({
    id: randomUUID(),
    visitorHash: "purge-fixture-visitor",
    sessionId: randomUUID(),
    userId: USER,
    route: "/dashboard",
    device: "desktop",
  });

  // A second user's link keeps the shared row alive; a row only USER links must go.
  await db.insert(schema.userRecruiterLinks).values({ userId: "smoke-purge-other-linker", recruiterId: recruiter.id });
  const [soleRecruiter] = await db
    .insert(schema.recruiters)
    .values({ fullName: "Solo Recruiter", nameNormalized: "solo recruiter", email: "solo@example.test" })
    .returning();
  await db.insert(schema.userRecruiterLinks).values({ userId: USER, recruiterId: soleRecruiter.id, email: "solo@example.test" });

  return { recruiterId: recruiter.id, soleRecruiterId: soleRecruiter.id };
}

async function main() {
  const tables = userScopedTables();
  console.log(`Seeding one row in each of ${tables.length} user-scoped tables…`);

  // Start clean in case a previous run died mid-way. The billing row needs deleting by
  // hand: purge anonymises it rather than removing it, so it survives its own cleanup and
  // the unique `(source, event_id)` index would reject the next run's insert.
  await purgeUserData(USER).catch(() => {});
  await (await getDb())
    .delete(schema.billingEvents)
    .where(eq(schema.billingEvents.eventId, `${USER}-evt`))
    .catch(() => {});
  await (await getDb())
    .delete(schema.creditGrants)
    .where(eq(schema.creditGrants.grantKey, `${USER}-pack`))
    .catch(() => {});
  const { recruiterId, soleRecruiterId } = await seed();

  console.log("\nSeeded");
  const seededCounts = new Map<string, number>();
  for (const { name } of tables) {
    const n = await countFor(name);
    seededCounts.set(name, n);
  }
  const unseeded = tables.filter(({ name }) => (seededCounts.get(name) ?? 0) === 0);
  check(
    "every user-scoped table has a row to delete",
    unseeded.length === 0,
    `not seeded: ${unseeded.map((t) => t.name).join(", ")}`
  );

  console.log("\nPurging");
  await purgeUserData(USER);

  let leaked = 0;
  for (const { name } of tables) {
    // Asserted separately below: the BYO provider key is a deliberate survivor (see
    // `purgeUserData`), so this table legitimately keeps a row under the same user id.
    if (name === "user_settings") continue;
    const remaining = await countFor(name);
    if (remaining === 0) {
      console.log(`  ok  ${name} is empty`);
    } else {
      console.log(`  LEAK  ${name} still has ${remaining} row(s)`);
      leaked += 1;
    }
  }
  check("no user-scoped table retains rows", leaked === 0, `${leaked} table(s) leaked`);

  // The one table that is anonymised rather than deleted. Asserting the row SURVIVES is
  // as important as asserting the others are gone: if a future edit "tidies" this into a
  // delete, the no-leak sweep above would still pass and Orbit would quietly lose its
  // accounting history every time a customer left.
  const ledgerDb = await getDb();
  const kept = await ledgerDb
    .select()
    .from(schema.billingEvents)
    .where(eq(schema.billingEvents.eventId, `${USER}-evt`));
  check("billing_events survives the purge", kept.length === 1);
  check("...with the personal link severed", kept[0]?.userId === null);
  check("...and the money intact", kept[0]?.mrrDeltaCents === 500);
  await ledgerDb
    .delete(schema.billingEvents)
    .where(eq(schema.billingEvents.eventId, `${USER}-evt`));

  // Same rule for a credit pack: the grant survives, anonymised, and its unused credits are
  // closed out so they stop counting as an outstanding liability.
  const [pack] = await ledgerDb
    .select()
    .from(schema.creditGrants)
    .where(eq(schema.creditGrants.grantKey, `${USER}-pack`));
  check("credit pack survives the purge", pack !== undefined);
  check("...with the personal link severed", pack?.userId === null);
  check("...its paid amount intact", pack?.amountCents === 500);
  check(
    "...and its unused credits closed out",
    pack?.status === "revoked" && pack.microsRemaining === 0 && pack.microsRevoked === 1_000_000
  );
  await ledgerDb.delete(schema.creditGrants).where(eq(schema.creditGrants.grantKey, `${USER}-pack`));

  // The second deliberate survivor — see `purgeUserData`. Asserting BOTH halves matters:
  // the key surviving alone would miss a purge that forgot to delete-and-recreate the row,
  // and the row surviving without the key check would miss a purge that kept everything.
  const settingsAfterPurge = await ledgerDb.query.userSettings.findFirst({
    where: eq(schema.userSettings.userId, USER),
  });
  check("user_settings survives the purge", Boolean(settingsAfterPurge));
  check(
    "...with the BYO API key intact",
    settingsAfterPurge?.geminiApiKeyEncrypted === "ciphertext"
  );
  check(
    "...but the calendar feed token cleared",
    settingsAfterPurge?.calendarFeedToken === null
  );
  check(
    "...and own-words recording back to not started, as its fingerprints are gone",
    settingsAfterPurge?.ownWordsSince === null
  );
  await ledgerDb
    .delete(schema.userSettings)
    .where(eq(schema.userSettings.userId, USER));

  // `keepSettings: false` — the admin console's hard delete — must leave nothing behind,
  // including the fields the default path above deliberately preserves.
  await ledgerDb.insert(schema.userSettings).values({
    userId: USER,
    email: `${USER}@example.test`,
    geminiApiKeyEncrypted: "ciphertext",
  });
  await purgeUserData(USER, { keepSettings: false });
  const settingsAfterHardDelete = await ledgerDb.query.userSettings.findFirst({
    where: eq(schema.userSettings.userId, USER),
  });
  check(
    "keepSettings: false leaves no user_settings row at all",
    settingsAfterHardDelete === undefined
  );

  // contact_tags has no user_id of its own, so the derived sweep above cannot see it.
  const db = await getDb();
  const orphanTags = await db.execute(
    sql.raw(
      `SELECT count(*)::int AS n FROM contact_tags ct
       LEFT JOIN contacts c ON c.id = ct.contact_id WHERE c.id IS NULL`
    )
  );
  check(
    "contact_tags leaves no orphans",
    (rowsOf<{ n: number }>(orphanTags)[0]?.n ?? 0) === 0
  );

  // The shared recruiter directory is deliberately NOT user data — it must survive.
  const survivor = await db.query.recruiters.findFirst({
    where: eq(schema.recruiters.id, recruiterId),
  });
  check("the shared recruiters directory survives", Boolean(survivor));
  const sole = await db.query.recruiters.findFirst({ where: eq(schema.recruiters.id, soleRecruiterId) });
  check("a recruiter only this user linked is deleted with them", !sole);
  await db.delete(schema.recruiters).where(eq(schema.recruiters.id, recruiterId));

  // Deleting the list of assistants is not deleting their access, and the dialog must not imply it.
  const apiText = DATA_CATEGORY_META.find((c) => c.id === "api")?.description ?? "";
  check(
    "the delete dialog says an assistant signed in to Orbit keeps its access",
    /stops working immediately\. .*doesn.t disconnect .*signed in to Orbit.*keeps its access/.test(apiText),
    apiText
  );

  console.log("\nAll purge checks passed.");
}

main()
  .then(() => {
    // The pooled DB connection keeps the event loop alive; exit explicitly.
    process.exit(0);
  })
  .catch(async (e) => {
    console.error("\nFAILED:", e.message);
    await purgeUserData(USER).catch(() => {});
    process.exit(1);
  });
