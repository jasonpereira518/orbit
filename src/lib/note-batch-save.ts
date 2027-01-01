/**
 * Everything a confirmed note paste writes, in one place and with no auth dependency, so
 * `scripts/smoke-note-batch.ts` can drive it against PGlite. `src/actions/capture.ts` is a
 * thin `"use server"` wrapper.
 *
 * Idempotency, per row type:
 *   interactions  — `externalId = notes:<sourceHash>:<contactId>` (unique per user)
 *   reminders     — `itemHash = sha256(sourceHash|dueIso|title)` (unique per user, NULLs allowed)
 *   undo          — marks reminders `dismissed`, never deletes, so the hash keeps blocking
 *   delete        — undo first, then the batch row itself; the hashes still block
 */
import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { actionItems, captureJobs, contactOpportunities, contacts, ignoredPeople, interactionMentions, interactions, meetingSessions, noteBatches, reminders, type CaptureSourceKind, type NoteBatchMeeting, type NoteBatchResult, type ReminderActionKind, type ReminderOrigin, type ReminderPriority, type ReminderCategory } from "@/db/schema";
import { syncActionItems } from "@/lib/action-items";
import type { ParsedNote } from "@/lib/ai";
import type { DatedCommitment } from "@/lib/date-commitment-extract";
import type { MentionMatchedBy } from "@/lib/mention-resolution";
import { markRadarDirty } from "@/lib/radar/triggers";
import {
  createContactForUser,
  logNoteInteractionForUser,
  updateContactForUser,
  addTagsForUser,
} from "@/lib/contact-writes";
import {
  DEFAULT_FOLLOW_UP_WINDOW_DAYS,
  draftDay,
  dropSupersededWindowDrafts,
  emptyNoteBatchResult,
  isNearDuplicateReminder,
  noteInteractionExternalId,
  ownedTitles,
  titlesCollide,
  windowDueDate,
  windowFromToday,
} from "@/lib/note-batches";
import {
  buildOpportunityItemHash,
  dismissOpportunitiesForBatch,
  insertOpportunities,
  syncContactOpportunityMirrors,
} from "@/lib/contact-opportunities";
import type { ExtractedOpportunity } from "@/lib/opportunity-extract";
import { syncMemoryChunkMentions } from "@/lib/memory-chunks";
import { enrichmentKeyFacts, takeawaysToSummary } from "@/lib/capture/person-enrichment";
import { identityKeysFor } from "@/lib/duplicates";
import { findIdentityOwners, withoutOthersPhone } from "@/lib/contact-identity";
import { isHandle } from "@/lib/contact-name-guess";
import { shouldReplaceName } from "@/lib/names/compare";
import { splitName } from "@/lib/names/parse";

import { getInboxListId } from "@/lib/reminder-lists";
import { inferReminderActionKind } from "@/lib/reminder-action-kind";
import { buildSuggestionItemHash, isoDay, isoDayToLocalNoon } from "@/lib/suggested-reminder-utils";
import { reportAndContinue } from "@/lib/report-error";
import { giveBackOffers, takeBackOffers } from "@/lib/stale-offers";
import { owedByFromDigest } from "@/lib/meeting-extras";
import { deleteCapturePhotosForBatch } from "@/lib/capture-photos";
import { trackFollowUpSet } from "@/lib/reminder-writes";
import { userDayAnchor } from "@/lib/user-clock";
import { viewerTimeZone } from "@/lib/viewer-time-zone";

export type NoteBatchParticipantInput = {
  notes: string;
  /**
   * The cached web brief this card was filled from (`capture/web-lookup.ts`). Not read
   * here: the capture runner attaches the brief's work history after the save.
   */
  webResearchKey?: string | null;
  /**
   * The note this person came from, when the batch folds several (a combined upload). Keys
   * their interaction, so the same contact in two notes gets both conversations; and a
   * later card for a name an earlier card in this batch just created saves into that
   * contact rather than creating a second one.
   */
  sourceHash?: string;
  parsed: ParsedNote;
  mergeContactId?: string | null;
  createReminder: boolean;
  relationshipScore: number;
  /**
   * The person picked `relationshipScore` themselves (touched a closeness control). A merge
   * writes the score only then: a model suggestion must never overwrite a rating someone set
   * by hand. Creates always write it — there is nothing to overwrite.
   */
  closenessChosen?: boolean;
  tagNames: string[];
  followUpDays?: number | null;
  interactionDate?: string | null;
  interactionType?: string | null;
  /** This person's own `externalIdBase` / `interactionSource`, over the batch's (a Granola card). */
  externalIdBase?: string;
  interactionSource?: string;
  /**
   * Typed opportunities this person's card kept. Already validated and already filtered by
   * whatever the review UI left ticked — this module stores, it does not re-decide.
   */
  opportunities?: NoteBatchOpportunityInput[];
  /** A cadence the notes stated for this person, resolved to days. */
  cadenceDays?: number | null;
  cadencePhrase?: string | null;
  /**
   * An unattended merge (a Drive import — no one reviews it). Fills the contact's EMPTY
   * identity fields and leaves any value already there alone: a shared doc, or a model's
   * misread of one, must not be able to rename a contact or change their email.
   */
  fillOnly?: boolean;
};

export type NoteBatchOpportunityInput = Pick<
  ExtractedOpportunity,
  "kind" | "label" | "direction" | "sourceExcerpt" | "rawDatePhrase" | "confidenceScore"
> & {
  /** YYYY-MM-DD, so the date round-trips through the client without timezone drift. */
  dueDateIso?: string | null;
};

export type NoteBatchCommitmentInput = Omit<
  Pick<
    DatedCommitment,
    "title" | "description" | "rawDatePhrase" | "yearInferred" | "personName" | "actionKind" | "confidenceScore" | "sourceExcerpt" | "dateBasis" | "anchorIso"
  >,
  "rawDatePhrase"
> & {
  dueDateIso: string;
  contactId?: string | null;
  /**
   * Null for an implied next step, which travels this same path: nobody named a date, so
   * there is no phrase to quote back. `DatedCommitment` keeps it non-null because a dated
   * commitment by definition has one.
   */
  rawDatePhrase: string | null;
  /** Defaults to `"explicit"` — everything that reached here before implied steps existed was. */
  origin?: ReminderOrigin;
  priority?: ReminderPriority;
  category?: ReminderCategory;
  timingRationale?: string | null;
  importanceReason?: string | null;
};

export type NoteBatchMentionInput = { text: string; context: string | null; nearPerson: string | null; contactId: string | null; confidence: number; matchedBy: MentionMatchedBy | null };

/**
 * A digest item from a recorded meeting that the user ticked "make a reminder" on: an
 * action item nobody's card carried, a blocker, or an open question.
 */
export type MeetingExtraReminderInput = {
  kind: "action" | "blocker" | "question";
  title: string;
  /** A participant's name, resolved to their contact when they are in this batch. */
  ownerName: string | null;
  sourceExcerpt: string | null;
};

export type SaveNoteBatchInput = {
  sourceText: string;
  sourceHash: string;
  anchorIso: string;
  anchorBasis: "note" | "hint" | "upload";
  entryPoint: "capture" | "profile";
  seedContactId?: string | null;
  participants: NoteBatchParticipantInput[];
  commitments: NoteBatchCommitmentInput[];
  mentions?: NoteBatchMentionInput[];
  skipped: { relative: number; unverifiable: number; past: number };
  /** How the notes arrived — see `noteBatches.inputSources`. Defaults to none recorded. */
  inputSources?: CaptureSourceKind[];
  /**
   * Set when the batch is a recorded meeting. Its summary is stored on the result, and a
   * meeting is saveable with no people and no dates — the summary is the point.
   */
  meeting?: { summary: NoteBatchMeeting; extraReminders: MeetingExtraReminderInput[] } | null;
  /**
   * Record `followup_set` (origin "capture") for each reminder this save creates. Opt-in:
   * the review flow sets it because the person ticked those reminders; an unattended caller
   * (the Drive importer) leaves it off, since a reminder nobody reviewed is not one they set.
   */
  trackFollowUps?: boolean;
  /** `interactions.source` for the logged interactions. Defaults to `"capture"`. */
  interactionSource?: string;
  /**
   * A connector's own stable id for the note (e.g. `granola:<noteId>`), used in place of the
   * text hash so an edited note resolves to the same interaction instead of logging a second.
   */
  externalIdBase?: string;
};

const MEETING_REMINDER_PREFIX: Record<MeetingExtraReminderInput["kind"], string> = {
  action: "",
  blocker: "Unblock: ",
  question: "Answer: ",
};

export type SaveNoteBatchOutput = {
  batchId: string;
  created: number;
  updated: number;
  contactIds: string[];
  remindersCreated: number;
  result: NoteBatchResult;
};

/**
 * No `after()`, no embedding API call, no summary regeneration from inside this module:
 * `after()` throws outside a request scope and the embedding call needs a live key, and this
 * runs from smoke scripts. Touched contacts are stamped `embeddingStaleAt` instead; the
 * server action that wraps this kicks the backfill and the brief regeneration in `after()`.
 */
// `mergeFactLists` because this is an extraction: it has read one note. Without it, a note
// that mentions an existing contact in passing replaced their accumulated key facts, shared
// interests and opportunities with the empty lists the model returned for them.
const WRITE_OPTS = { skipRevalidate: true, skipEmbedding: true, skipSummary: true, mergeFactLists: true } as const;

type ReminderDraft = {
  contactId: string | null;
  sourceInteractionId: string | null;
  title: string;
  description: string | null;
  dueDate: Date;
  reminderType: "extracted_date" | "ai_suggested";
  actionKind: ReminderActionKind;
  dateBasis: NoteBatchResult["reminders"][number]["dateBasis"];
  rawDatePhrase: string | null;
  sourceExcerpt: string | null;
  actionItemId: string | null;
  origin: ReminderOrigin;
  confidenceScore: number | null;
  priority: ReminderPriority;
  category: ReminderCategory;
  timingRationale: string | null;
  importanceReason: string | null;
};

export type SaveNoteBatchOptions = {
  /**
   * Pick up a batch whose previous attempt threw part-way (`status = "failed"`). The
   * participants that already landed are skipped — their contacts and interactions exist —
   * and every later step re-runs on its own idempotency keys. The batch row is reused, so
   * the history shows one capture, not one per attempt. See `runSave` in
   * `capture-job-runner.ts`.
   */
  resumeBatchId?: string;
  /** The user's day, as local noon. Read from their zone when left out; a check passes a fixed one. */
  today?: Date;
};

export async function saveNoteBatch(
  userId: string,
  input: SaveNoteBatchInput,
  opts: SaveNoteBatchOptions = {}
): Promise<SaveNoteBatchOutput> {
  if (!input.meeting && !input.participants.length && !input.commitments.length) {
    throw new Error("Nothing to save");
  }
  // Refused before anything is written. A nameless card that is not a merge used to throw
  // from the middle of the loop below, leaving the people before it saved and the people
  // after it lost — and the batch row already said "saved" (audit H-05).
  for (const p of input.participants) {
    if (!p.mergeContactId && !p.parsed.name?.trim()) throw new Error("A name is required to create a contact");
  }
  const db = await getDb();
  let result = emptyNoteBatchResult();
  // Counts only. The phrase list is review-screen copy that comes back from the client with
  // the save; the batch result has no use for it and should not store client strings.
  result.skipped = {
    relative: input.skipped.relative,
    unverifiable: input.skipped.unverifiable,
    past: input.skipped.past,
    duplicate: 0,
  };
  if (input.meeting) result.meeting = input.meeting.summary;
  const anchor = isoDayToLocalNoon(input.anchorIso);
  const today = opts.today ?? userDayAnchor(await viewerTimeZone(userId));

  // The row is born `saving` and becomes `saved` only after the last step below. A reader
  // that finds `saving` is looking at a runner mid-write; `failed` is an attempt that threw,
  // with `result` holding exactly what landed.
  let batchId: string;
  let skipParticipants = 0;
  if (opts.resumeBatchId) {
    const prior = await db.query.noteBatches.findFirst({
      where: and(eq(noteBatches.id, opts.resumeBatchId), eq(noteBatches.userId, userId)),
    });
    if (!prior || prior.status !== "failed") throw new Error("That capture cannot be resumed");
    batchId = prior.id;
    result = { ...emptyNoteBatchResult(), ...prior.result, skipped: result.skipped, meeting: result.meeting };
    // Everything after the participant loop is rebuilt from scratch on its own keys.
    result.mentions = [];
    result.unresolvedMentions = [];
    result.reminders = [];
    skipParticipants = Math.min(result.participants.length, input.participants.length);
    await db.update(noteBatches).set({ status: "saving" }).where(eq(noteBatches.id, batchId));
  } else {
    const [batch] = await db
      .insert(noteBatches)
      .values({
        userId,
        sourceHash: input.sourceHash,
        sourceText: input.sourceText,
        entryPoint: input.entryPoint,
        seedContactId: input.seedContactId ?? null,
        anchorDate: anchor,
        anchorBasis: input.anchorBasis,
        status: "saving",
        result,
        inputSources: input.inputSources ?? [],
      })
      .returning();
    batchId = batch.id;
  }

  let created = result.participants.filter((p) => p.created).length;
  let updated = result.participants.filter((p) => !p.created).length;
  let remindersCreated = 0;
  const contactIds: string[] = result.participants.map((p) => p.contactId);
  const interactionIdByContact = new Map<string, string>(
    result.participants.flatMap((p) => (p.interactionId ? [[p.contactId, p.interactionId] as const] : []))
  );
  // Who a name in the notes means: null once two people in this batch share it, so nothing that
  // only names "Alex" is pinned on whichever Alex came last.
  const contactIdByName = new Map<string, string | null>();
  const nameContact = (name: string, id: string) => {
    const key = name.trim().toLowerCase();
    contactIdByName.set(key, contactIdByName.has(key) && contactIdByName.get(key) !== id ? null : id);
  };
  for (const p of result.participants) if (p.name && p.name !== "Unnamed") nameContact(p.name, p.contactId);

  const drafts: ReminderDraft[] = [];

  try {
    // 1. Participants → contacts + interactions.
    for (const p of input.participants.slice(skipParticipants)) {
      const { parsed } = p;
      let contactId = p.mergeContactId || null;
      // A combined upload has one card per note, so the same new person can arrive twice.
      // The first card creates them; a later one with the same name joins that contact.
      if (!contactId && p.sourceHash && parsed.name) {
        contactId = contactIdByName.get(parsed.name.trim().toLowerCase()) ?? null;
      }
      let wasCreated = false;
      // Spec §3: a capture that asks for a reminder also moves the contact's own
      // follow-up stamp, on create AND on merge — the profile's "next follow-up" and
      // the follow-up queue read this column, not the reminder rows.
      const windowDate = p.createReminder
        ? windowDueDate(anchor, p.followUpDays || p.parsed.follow_up_days || DEFAULT_FOLLOW_UP_WINDOW_DAYS)
        : null;
      const followUpDate = windowDate && windowFromToday(windowDate, anchor, today);
      // Takeaways are what the card shows and edits; `summary` is the fallback for a job
      // parsed before they existed.
      const aiSummary = takeawaysToSummary(parsed.takeaways ?? []) || parsed.summary || undefined;
      const keyFacts = [...parsed.key_facts, ...enrichmentKeyFacts(parsed)];
      const fields = {
        company: parsed.company || undefined,
        title: parsed.role || undefined,
        location: parsed.location || undefined,
        email: parsed.email || undefined,
        linkedinUrl: parsed.linkedin_url || undefined,
        phone: parsed.phone || undefined,
        xHandle: parsed.x_handle || undefined,
        website: parsed.website || undefined,
        school: parsed.school || undefined,
        industry: parsed.industry || undefined,
        howMet: parsed.met_at || undefined,
        aiSummary,
        keyFacts,
        sharedInterests: parsed.shared_interests,
        // `opportunities` is deliberately NOT written here any more.
        //
        // It used to be, on both the create and the merge branch — and
        // `updateContactForUser` overwrites the column outright, so a second note about the
        // same person silently deleted the first note's opportunities. The typed rows in
        // `contact_opportunities` are the record now, and `contacts.opportunities` is a
        // mirror DERIVED from them by `syncContactOpportunityMirror` (step 1d below), which
        // is the only writer left.
        relationshipScore: p.relationshipScore,
        statedCloseness: p.relationshipScore,
        tagNames: p.tagNames,
        // A rhythm the notes stated, e.g. "check in monthly". Written on create AND merge:
        // the newest note is the most recent thing the person said about how often they want
        // to hear from you, so it supersedes an older one rather than racing it.
        ...(p.cadenceDays
          ? {
              cadenceDays: p.cadenceDays,
              cadencePhrase: p.cadencePhrase ?? null,
              cadenceSource: "note" as const,
              cadenceSetAt: new Date(),
            }
          : {}),
        ...(followUpDate ? { nextFollowUpAt: followUpDate.toISOString() } : {}),
      };
      // A card headed for "new" whose email, LinkedIn, phone or X handle already belongs to
      // one contact is that contact: update them rather than minting a duplicate that the
      // identity claim would then leave orphaned.
      if (!contactId) {
        const keys = await withoutOthersPhone(userId, parsed.name, identityKeysFor(fields));
        if (keys.length) {
          const owners = new Set((await findIdentityOwners(userId, keys)).map((o) => o.contactId));
          if (owners.size === 1) contactId = [...owners][0];
        }
      }
      if (contactId) {
        // Merge: never overwrite contacts.notes — the new material lives on the timeline.
        // Tags are ADDED to the contact's own, never a replacement list: `updateContactForUser`
        // sets the full list, and the note's tags alone would delete the rest (an empty list
        // deleted them all).
        const { tagNames, phone, xHandle, website, school, industry, keyFacts: noteFacts, relationshipScore, statedCloseness, ...restAll } = fields;
        let rest: typeof restAll = restAll;
        // Handles fill gaps and never overwrite: a phone the person typed on the contact
        // outranks one a note happened to mention. Key facts accumulate — writing the note's
        // list outright would delete everything earlier notes taught Orbit about them.
        const [current] = await db
          .select({
            fullName: contacts.fullName,
            phone: contacts.phone,
            xHandle: contacts.xHandle,
            website: contacts.website,
            school: contacts.school,
            industry: contacts.industry,
            keyFacts: contacts.keyFacts,
            company: contacts.company,
            title: contacts.title,
            location: contacts.location,
            email: contacts.email,
            linkedinUrl: contacts.linkedinUrl,
            howMet: contacts.howMet,
            aiSummary: contacts.aiSummary,
            nextFollowUpAt: contacts.nextFollowUpAt,
          })
          .from(contacts)
          .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)))
          .limit(1);
        if (p.fillOnly && current) {
          const IDENTITY = ["company", "title", "location", "email", "linkedinUrl", "howMet", "aiSummary"] as const;
          const kept = { ...restAll } as Record<string, unknown>;
          for (const key of IDENTITY) {
            if (typeof current[key] === "string" && current[key].trim()) delete kept[key];
          }
          rest = kept as typeof restAll;
        }
        // A note about a meeting so old that its own follow-up has passed says nothing about when
        // to reach out next: a follow-up already set stays, and one that is due stays due.
        if (followUpDate !== windowDate && current?.nextFollowUpAt) {
          rest = { ...rest, nextFollowUpAt: undefined };
        }
        const gaps = {
          ...(phone && !current?.phone ? { phone } : {}),
          ...(xHandle && !current?.xHandle ? { xHandle } : {}),
          ...(website && !current?.website ? { website } : {}),
          ...(school && !current?.school ? { school } : {}),
          ...(industry && !current?.industry ? { industry } : {}),
        };
        const priorFacts = current?.keyFacts ?? [];
        const priorKeys = new Set(priorFacts.map((f) => f.trim().toLowerCase()));
        const addedFacts = noteFacts.filter((f) => !priorKeys.has(f.trim().toLowerCase()));
        await updateContactForUser(
          userId,
          contactId,
          {
            // Unattended runs only fill a blank (or a bare handle) name; the rest may upgrade a partial one.
            ...((p.fillOnly
              ? !current?.fullName?.trim() || isHandle(current.fullName.trim())
              : shouldReplaceName(current?.fullName, parsed.name)) && parsed.name
              ? { fullName: parsed.name }
              : {}),
            ...rest,
            // updateContactForUser mirrors this into statedCloseness.
            ...(p.closenessChosen ? { relationshipScore } : {}),
            ...gaps,
            ...(addedFacts.length ? { keyFacts: [...priorFacts, ...addedFacts] } : {}),
          },
          // A reviewed card is the person's own record; an unattended run is a kept one.
          { ...WRITE_OPTS, by: p.fillOnly ? "unattended_capture" : "capture" }
        );
        // Added, never replaced, and without reading the current list first (audit M-13).
        if (tagNames?.length) await addTagsForUser(userId, contactId, tagNames);
        updated += 1;
      } else {
        if (!parsed.name) throw new Error("A name is required to create a contact");
        const row = await createContactForUser(
          userId,
          {
            fullName: parsed.name,
            firstName: splitName(parsed.name).firstName ?? undefined,
            lastName: splitName(parsed.name).lastName ?? undefined,
            ...fields,
            dateMet: p.interactionDate?.trim() || parsed.interaction_date?.trim() || input.anchorIso,
            source: "ai_capture",
            notes: p.notes,
          },
          WRITE_OPTS
        );
        contactId = row.id;
        created += 1;
        wasCreated = true;
      }
      contactIds.push(contactId);
      if (parsed.name) nameContact(parsed.name, contactId);

      const interactionDate = p.interactionDate?.trim() || parsed.interaction_date?.trim() || input.anchorIso;
      const { row, created: interactionCreated } = await logNoteInteractionForUser(
        userId,
        {
          contactId,
          rawNotes: p.notes,
          aiSummary,
          topics: parsed.topics,
          actionItems: parsed.action_items,
          interactionType: p.interactionType || "meeting_note",
          source: p.interactionSource ?? input.interactionSource ?? "capture",
          interactionDate,
          externalId: (p.externalIdBase ?? input.externalIdBase)
            ? `${p.externalIdBase ?? input.externalIdBase}:${contactId}`
            : noteInteractionExternalId(p.sourceHash ?? input.sourceHash, contactId),
          noteBatchId: batchId,
        },
        WRITE_OPTS
      );
      interactionIdByContact.set(contactId, row.id);
      // A note that was already there is an earlier paste's, or this batch's own, from a writer that
      // died before it could say so. Its own counts as new, once: two cards here can share a note.
      const own = interactionCreated || (row.noteBatchId === batchId && !result.participants.some((done) => done.interactionId === row.id));
      // That writer may not have got to the note's action items.
      if (own && !interactionCreated) await syncActionItems(userId, row.id, contactId, row.actionItems ?? []);
      if (!own) result.skipped.duplicate += 1;
      result.participants.push({ contactId, interactionId: row.id, name: parsed.name || "Unnamed", created: wasCreated, duplicate: !own });

      // 1c. What this note takes back, before it opens any offers of its own. Read from the whole
      //     note, because the excerpt kept for a person can leave out the "scratch that" after it.
      //     One about several people does not say whose offer it means.
      if (own && input.participants.length === 1) {
        const takenBack = await takeBackOffers(userId, { contactId, note: input.sourceText, noteDate: row.interactionDate }).catch(
          reportAndContinue({ where: "job.stale-offers.capture", userId, extra: { batchId } }, [])
        );
        if (takenBack.length) result.takenBack = [...(result.takenBack ?? []), ...takenBack];
      }

      // 1d. Typed opportunities. After the interaction, so `source_interaction_id` can point
      //     at it. Hashed on (sourceHash, contactId, kind, label) so a re-paste creates
      //     nothing — the same idempotency contract as the reminders below, and for the same
      //     reason: people re-paste a note to fix a typo, not to duplicate their pipeline.
      if (p.opportunities?.length) {
        const inserted = await insertOpportunities(
          userId,
          p.opportunities.map((o) => ({
            contactId: contactId,
            kind: o.kind,
            label: o.label,
            direction: o.direction,
            sourceInteractionId: row.id,
            noteBatchId: batchId,
            sourceExcerpt: o.sourceExcerpt,
            dueDate: o.dueDateIso ? isoDayToLocalNoon(o.dueDateIso) : null,
            rawDatePhrase: o.rawDatePhrase,
            confidenceScore: o.confidenceScore,
            createdBy: "ai" as const,
            itemHash: buildOpportunityItemHash(input.sourceHash, contactId, o.kind, o.label),
          }))
        );
        // `emptyNoteBatchResult` always seeds this, but the field is optional on the type so
        // that batches saved before it existed still parse — hence the local narrowing.
        const opportunityResults = (result.opportunities ??= []);
        for (const r of inserted) {
          opportunityResults.push({
            id: r.id,
            contactId: contactId,
            kind: r.kind,
            label: r.label,
            dueIso: r.dueDate ? isoDay(new Date(r.dueDate)) : null,
          });
        }
      }

      // 1a. Each new open action item gets its own window reminder draft. On a resume it may have
      // its reminder already. It is drafted all the same: step 3 has to see that the note gave
      // this person something, and step 5's hash keeps it to one reminder.
      if (own && parsed.action_items.length) {
        const openItems = await db
          .select({ id: actionItems.id, text: actionItems.text })
          .from(actionItems)
          .where(and(eq(actionItems.userId, userId), eq(actionItems.interactionId, row.id)));
        // A recorded call's digest says who took each item on; carry that onto the row, which
        // is what lets "you owe Priya" and "Priya owes you" be told apart later.
        const digestItems = input.meeting?.summary.actionItems ?? [];
        for (const item of digestItems.length ? openItems : []) {
          const owedBy = owedByFromDigest(item.text, parsed.name ?? null, digestItems);
          if (owedBy) await db.update(actionItems).set({ owedBy }).where(and(eq(actionItems.id, item.id), eq(actionItems.userId, userId)));
        }
        for (const item of openItems) {
          drafts.push({
            contactId, sourceInteractionId: row.id, title: item.text, description: null,
            dueDate: windowDueDate(anchor), reminderType: "ai_suggested",
            actionKind: inferReminderActionKind({ title: item.text, description: null, reminderType: "ai_suggested", contactId }),
            dateBasis: "window", rawDatePhrase: null, sourceExcerpt: null, actionItemId: item.id,
            // An action item is something the note SAID somebody would do.
            origin: "explicit", confidenceScore: null,
            priority: "high",
            category: "action_item",
            timingRationale: "Action item from notes",
            importanceReason: "Direct action item from interaction",
          });
          result.actionItems.push({ id: item.id, contactId, text: item.text, reminderId: null });
        }
      }
    }

    // 1a (resumed). The skipped participants' action items were written by the previous
    //     attempt, but their window drafts lived only in that attempt's memory. Rebuilt here
    //     from the rows, exactly as 1a builds them, so a resume reminds about the same things.
    if (skipParticipants > 0) {
      const priorInteractionIds = result.participants
        .slice(0, skipParticipants)
        .filter((p) => !p.duplicate)
        .map((p) => p.interactionId)
        .filter((id): id is string => Boolean(id));
      const openItems = priorInteractionIds.length
        ? await db
            .select({ id: actionItems.id, text: actionItems.text, interactionId: actionItems.interactionId, contactId: actionItems.contactId })
            .from(actionItems)
            .where(and(eq(actionItems.userId, userId), inArray(actionItems.interactionId, priorInteractionIds)))
        : [];
      for (const item of openItems) {
        if (!item.contactId) continue;
        drafts.push({
          contactId: item.contactId, sourceInteractionId: item.interactionId, title: item.text, description: null,
          dueDate: windowDueDate(anchor), reminderType: "ai_suggested",
          actionKind: inferReminderActionKind({ title: item.text, description: null, reminderType: "ai_suggested", contactId: item.contactId }),
          dateBasis: "window", rawDatePhrase: null, sourceExcerpt: null, actionItemId: item.id,
          origin: "explicit", confidenceScore: null,
          priority: "high",
          category: "action_item",
          timingRationale: "Action item from notes",
          importanceReason: "Direct action item from interaction",
        });
      }
    }

    // 1b. Mentions → links on the nearest participant's interaction. A dates-only batch has
    //     no interaction to hang them on, so they stay in the result as unresolved.
    const participantIds = new Set(contactIds);
    const firstInteraction = result.participants[0]?.interactionId ?? null;
    // Every mention's contact id is confirmed to be this user's before anything is written.
    // The ids reach here from a browser — `confirmBulkCapture` takes them straight off the
    // request — so without this, a forged id writes a row into `interaction_mentions`
    // pointing at somebody else's contact. It also covers the honest case: a contact deleted
    // between the parse and the save, which reads here as exactly what it is, a name in the
    // note that no longer links to anyone.
    // Commitments carry browser-supplied contact ids too (they become reminders below).
    const claimedIds = [
      ...new Set(
        [...(input.mentions ?? []), ...input.commitments]
          .map((m) => m.contactId)
          .filter((id): id is string => Boolean(id))
      ),
    ];
    const ownedIds = new Set<string>(
      claimedIds.length
        ? (await db
            .select({ id: contacts.id })
            .from(contacts)
            .where(and(eq(contacts.userId, userId), inArray(contacts.id, claimedIds)))
          ).map((r) => r.id)
        : []
    );
    const mentionRows: (typeof interactionMentions.$inferInsert)[] = [];
    for (const m of input.mentions ?? []) {
      // A mention that resolved to somebody already IN this batch is not unresolved — the
      // person is right there on the results page as a participant. Drop it silently
      // rather than offering "add as a contact" for someone just created.
      if (m.contactId && participantIds.has(m.contactId)) continue;
      if (!m.contactId || !ownedIds.has(m.contactId)) {
        result.unresolvedMentions.push({ text: m.text, context: m.context });
        continue;
      }
      const nearId = m.nearPerson ? contactIdByName.get(m.nearPerson.trim().toLowerCase()) : undefined;
      const interactionId = (nearId && interactionIdByContact.get(nearId)) || firstInteraction;
      if (!interactionId) { result.unresolvedMentions.push({ text: m.text, context: m.context }); continue; }
      mentionRows.push({ userId, interactionId, contactId: m.contactId, mentionText: m.text, confidence: m.confidence, matchedBy: m.matchedBy ?? "user_pick" });
      result.mentions.push({ interactionId, contactId: m.contactId, text: m.text, confidence: m.confidence, matchedBy: m.matchedBy ?? "user_pick" });
    }
    if (mentionRows.length) {
      await db.insert(interactionMentions).values(mentionRows).onConflictDoNothing({ target: [interactionMentions.interactionId, interactionMentions.contactId] });
      // The passages of these interactions, if any exist yet, were chunked before these rows
      // existed and so name only the person the note was filed under. Batch writes set
      // `skipEmbedding`, so usually there are none and the sweep picks the mentions up itself
      // — this is for the re-paste onto an interaction that has already been indexed, which
      // the sweep will never revisit (it claims only interactions with no passages at all).
      // Never fatal: failing to widen the index must not fail saving the batch.
      await syncMemoryChunkMentions(userId, mentionRows.map((m) => m.interactionId)).catch(
        (err) => console.warn("[memory-chunks] could not apply mentions", err)
      );
    }

    // 2. Dated commitments → reminder drafts.
    for (const c of input.commitments) {
      // A claimed id counts only if it is this user's (checked above) or was created by this
      // batch; otherwise fall back to the name, exactly as if no id had been sent.
      const claimed =
        c.contactId && (ownedIds.has(c.contactId) || participantIds.has(c.contactId))
          ? c.contactId
          : null;
      const contactId = claimed ?? (c.personName ? contactIdByName.get(c.personName.trim().toLowerCase()) ?? null : null);
      drafts.push({
        contactId,
        sourceInteractionId: contactId ? interactionIdByContact.get(contactId) ?? null : null,
        title: c.title,
        description: c.description,
        dueDate: isoDayToLocalNoon(c.dueDateIso),
        reminderType: c.dateBasis === "vague" ? "ai_suggested" : "extracted_date",
        actionKind: c.actionKind,
        dateBasis: c.dateBasis,
        rawDatePhrase: c.rawDatePhrase,
        sourceExcerpt: c.sourceExcerpt,
        actionItemId: null,
        origin: c.origin ?? "explicit",
        confidenceScore: c.confidenceScore,
        priority: c.priority ?? "normal",
        category: c.category ?? "action_item",
        timingRationale: c.timingRationale ?? null,
        importanceReason: c.importanceReason ?? null,
      });
    }

    // 3. Fallback follow-up per participant — only when the note gave them nothing else.
    for (const [i, p] of input.participants.entries()) {
      if (!p.createReminder || !p.parsed.name) continue;
      // By card, not by name: two people here can share one.
      const contactId = contactIds[i];
      if (!contactId) continue;
      if (drafts.some((d) => d.contactId === contactId)) continue;
      const days = p.followUpDays || p.parsed.follow_up_days || DEFAULT_FOLLOW_UP_WINDOW_DAYS;
      const title = p.parsed.follow_up_recommendation || `Follow up with ${p.parsed.name}`;
      drafts.push({
        contactId,
        sourceInteractionId: interactionIdByContact.get(contactId) ?? null,
        title,
        description: p.parsed.suggested_next_message || null,
        dueDate: windowDueDate(anchor, days),
        reminderType: "ai_suggested",
        actionKind: inferReminderActionKind({ title, description: p.parsed.suggested_next_message, reminderType: "ai_suggested", contactId }),
        dateBasis: "window",
        rawDatePhrase: null,
        sourceExcerpt: null,
        actionItemId: null,
        origin: "explicit",
        confidenceScore: null,
        priority: "normal",
        category: "next_step",
        timingRationale: `Scheduled based on relationship cadence (${days} days)`,
        importanceReason: "Follow-up to maintain connection",
      });
    }

    // 3b. Meeting digest items the user ticked. Due on the default window, like an action
    //     item. Skipped when a draft above already says the same thing — the per-person
    //     parse and the call-level digest read the same meeting and often agree.
    for (const extra of input.meeting?.extraReminders ?? []) {
      const text = extra.title.replace(/\s+/g, " ").trim().slice(0, 300);
      if (!text) continue;
      const prefix = MEETING_REMINDER_PREFIX[extra.kind];
      const title = prefix && !text.toLowerCase().startsWith(prefix.trim().toLowerCase()) ? `${prefix}${text}` : text;
      if (drafts.some((d) => titlesCollide(d.title, text) || titlesCollide(d.title, title))) continue;
      const contactId = extra.ownerName ? contactIdByName.get(extra.ownerName.trim().toLowerCase()) ?? null : null;
      drafts.push({
        contactId,
        sourceInteractionId: contactId ? interactionIdByContact.get(contactId) ?? null : null,
        title,
        description: input.meeting!.summary.title ? `From the meeting "${input.meeting!.summary.title}"` : null,
        dueDate: windowDueDate(anchor),
        reminderType: "ai_suggested",
        actionKind:
          extra.kind === "action"
            ? inferReminderActionKind({ title, description: null, reminderType: "ai_suggested", contactId })
            : "task",
        dateBasis: "window",
        rawDatePhrase: null,
        sourceExcerpt: extra.sourceExcerpt?.slice(0, 500) ?? null,
        actionItemId: null,
        // A digest item is something the call produced, not something Orbit inferred.
        origin: "explicit",
        confidenceScore: null,
        priority: extra.kind === "blocker" ? "critical" : "high",
        category: "action_item",
        timingRationale: "Action item from meeting digest",
        importanceReason: `Meeting ${extra.kind}`,
      });
    }

    // 4. Collision rule. Action-item and fallback drafts carry a `window` date Orbit chose;
    //    one yields to a dated commitment for the same contact that says the same thing
    //    (see `dropSupersededWindowDrafts`), so one follow-up never becomes two reminders.
    //    The review's Save button counts with the same function (`planReminders`).
    const dueOf = (d: ReminderDraft) => (d.dateBasis === "window" ? windowFromToday(d.dueDate, anchor, today) : d.dueDate);
    const windowKept = dropSupersededWindowDrafts(drafts, (d) => d.contactId, dueOf);

    //    Across batches: a person's pending reminder from an earlier note already says it.
    //    Only window-dated drafts (a date Orbit chose) yield; a draft with a date the note
    //    stated is kept, since it may move the date. This batch's own rows are skipped so a
    //    resumed save keeps what it already wrote.
    const contactsWithDrafts = [...new Set(windowKept.map((d) => d.contactId).filter((id): id is string => !!id))];
    const pendingTitles = new Map<string, string[]>();
    if (contactsWithDrafts.length) {
      const pending = await db
        .select({ contactId: reminders.contactId, title: reminders.title })
        .from(reminders)
        .where(
          and(
            eq(reminders.userId, userId),
            eq(reminders.status, "pending"),
            inArray(reminders.contactId, contactsWithDrafts),
            or(isNull(reminders.noteBatchId), ne(reminders.noteBatchId, batchId))
          )
        );
      for (const r of pending) {
        if (r.contactId) pendingTitles.set(r.contactId, [...(pendingTitles.get(r.contactId) ?? []), r.title]);
      }
    }
    //    Nor does an import nobody reviews (Drive, Granola) turn an old note's undated tasks into
    //    reminders: their window closed long ago, and nobody ticked them.
    const unattended = new Set(contactIds.filter((_, i) => input.participants[i]?.fillOnly));
    const kept = windowKept.filter(
      (d) =>
        d.dateBasis !== "window" ||
        !d.contactId ||
        (!(unattended.has(d.contactId) && dueOf(d) !== d.dueDate) &&
          !(pendingTitles.get(d.contactId) ?? []).some((t) => isNearDuplicateReminder(t, d.title)))
    );

    // 5. Insert reminders, idempotent through itemHash. An action-item draft hashes its
    //    own item id rather than its title: two participants in one batch can share the
    //    same action-item text and the same window due date, and hashing the title would
    //    collide them under the (userId, itemHash) unique index, silently dropping the
    //    second reminder. The item id is unique per row, so this stays collision-free while
    //    remaining idempotent across re-pastes — `action_items` rows are keyed by
    //    (interactionId, text) and the interaction by externalId, so a re-paste resolves to
    //    the same item id and therefore the same hash. The hash keeps the day counted from the
    //    note even when the reminder is due later (`dueOf`, `draftDay`), or a re-paste tomorrow would differ.
    if (kept.length) {
      const ownedTitle = ownedTitles(kept.filter((d) => !d.actionItemId), (d) => isoDay(draftDay(d, anchor)), (d) => d.contactId);
      const listId = await getInboxListId(userId);
      const inserted = await db
        .insert(reminders)
        .values(
          kept.map((d) => ({
            userId,
            contactId: d.contactId,
            listId,
            title: d.title,
            description: d.description,
            dueDate: dueOf(d),
            status: "pending",
            reminderType: d.reminderType,
            actionKind: d.actionKind,
            createdBy: "ai",
            noteBatchId: batchId,
            sourceInteractionId: d.sourceInteractionId,
            sourceExcerpt: d.sourceExcerpt,
            rawDatePhrase: d.rawDatePhrase,
            dateBasis: d.dateBasis,
            actionItemId: d.actionItemId,
            origin: d.origin,
            confidenceScore: d.confidenceScore,
            priority: d.priority,
            category: d.category,
            timingRationale: d.timingRationale,
            importanceReason: d.importanceReason,
            itemHash: d.actionItemId
              ? buildSuggestionItemHash(input.sourceHash, isoDay(d.dueDate), `action-item:${d.actionItemId}`)
              : buildSuggestionItemHash(input.sourceHash, isoDay(draftDay(d, anchor)), ownedTitle(d)),
          }))
        )
        .onConflictDoNothing({ target: [reminders.userId, reminders.itemHash] })
        .returning();
      // Deterministic per (reminder, due day), so the resumed save of a crashed job is a no-op.
      if (input.trackFollowUps) {
        for (const r of inserted) trackFollowUpSet(userId, r, "capture");
      }
      // A resumed save re-offers the drafts the failed attempt already inserted; the conflict
      // on itemHash drops them from `inserted`, so the result would forget them. Fold the
      // batch's existing rows back in so the result lists every reminder this capture made.
      const landed = opts.resumeBatchId
        ? await db.select().from(reminders).where(and(eq(reminders.userId, userId), eq(reminders.noteBatchId, batchId)))
        : inserted;
      remindersCreated = landed.length;
      const reminderByActionItem = new Map<string, string>();
      for (const r of landed) {
        result.reminders.push({
          id: r.id, contactId: r.contactId, title: r.title, dueIso: isoDay(new Date(r.dueDate!)),
          dateBasis: (r.dateBasis ?? "window"),
          rawDatePhrase: r.rawDatePhrase, sourceExcerpt: r.sourceExcerpt,
          priority: r.priority,
          category: r.category,
          timingRationale: r.timingRationale,
          importanceReason: r.importanceReason,
        });
        if (r.actionItemId) {
          reminderByActionItem.set(r.actionItemId, r.id);
          const entry = result.actionItems.find((a) => a.id === r.actionItemId);
          if (entry) entry.reminderId = r.id;
        }
      }
      // Back-link every action item to its reminder in one statement rather than one per
      // reminder. Keyed by item id (last reminder wins, as the per-row updates left it):
      // UPDATE ... FROM would pick an arbitrary match if an id appeared twice.
      if (reminderByActionItem.size) {
        const links = [...reminderByActionItem].map(
          ([actionItemId, reminderId]) => sql`(${actionItemId}::uuid, ${reminderId}::uuid)`
        );
        await db.execute(sql`
          UPDATE action_items AS a
             SET reminder_id = v.reminder_id
            FROM (VALUES ${sql.join(links, sql`, `)}) AS v(id, reminder_id)
           WHERE a.id = v.id AND a.user_id = ${userId}
        `);
      }
    }
  } catch (err) {
    // Persist what was written so the results page, undo and a resume can all see it — and
    // say it failed, so nothing downstream mistakes a partial batch for a finished one.
    await db
      .update(noteBatches)
      .set({ result, status: "failed" })
      .where(eq(noteBatches.id, batchId))
      .catch(reportAndContinue({ where: "job.note-batch.persist-partial", userId, extra: { batchId } }, null));
    throw err;
  }

  // 6. Re-derive `contacts.opportunities` from the rows just written. Once per contact,
  //    after the loop rather than inside it: a contact with three new opportunities would
  //    otherwise have the same column rewritten three times. This also stamps
  //    `embeddingStaleAt`, which is why the blanket stamp below skips the touched ones.
  const opportunityContactIds = [...new Set((result.opportunities ?? []).map((o) => o.contactId))];
  if (opportunityContactIds.length) {
    await syncContactOpportunityMirrors(userId, opportunityContactIds);
  }

  const needStamp = contactIds.filter((id) => !opportunityContactIds.includes(id));
  if (needStamp.length) {
    await db.update(contacts).set({ embeddingStaleAt: new Date() }).where(and(eq(contacts.userId, userId), inArray(contacts.id, needStamp)));
  }
  await db.update(noteBatches).set({ result, status: "saved" }).where(eq(noteBatches.id, batchId));
  await markRadarDirty(userId, { contactIds });
  return { batchId, created, updated, contactIds, remindersCreated, result };
}

/**
 * The batch for this exact corpus, created since `since` (a capture job's own start): finished
 * (`saved`) or an attempt that did not finish (`failed`, or `saving` from a writer that died). An
 * `undone` batch is excluded on purpose — the person reverted it, and a resume must not bring it
 * back. Pass `seedContactId` to ask only for one saved from that profile, or, with null, from none.
 */
export async function findBatchForCorpus(userId: string, sourceHash: string, since: Date, seedContactId?: string | null) {
  const db = await getDb();
  const row = await db.query.noteBatches.findFirst({
    where: and(
      eq(noteBatches.userId, userId),
      eq(noteBatches.sourceHash, sourceHash),
      inArray(noteBatches.status, ["saved", "failed", "saving"]),
      gte(noteBatches.createdAt, since),
      seedContactId === undefined
        ? undefined
        : seedContactId === null
          ? isNull(noteBatches.seedContactId)
          : eq(noteBatches.seedContactId, seedContactId)
    ),
    orderBy: [desc(noteBatches.createdAt)],
  });
  return row ?? null;
}

/**
 * Marks a batch its writer left in `saving` as `failed`, so that a save can carry on with it. Only for
 * a caller who knows that the writer is gone. Comes back as the batch is now: one that was finished
 * after all is a save, not something to carry on with.
 */
export async function failAbandonedBatch(batch: typeof noteBatches.$inferSelect) {
  const db = await getDb();
  const [failed] = await db
    .update(noteBatches)
    .set({ status: "failed" })
    .where(and(eq(noteBatches.id, batch.id), eq(noteBatches.userId, batch.userId), eq(noteBatches.status, "saving")))
    .returning();
  if (failed) return failed;
  const now = await db.query.noteBatches.findFirst({
    where: and(eq(noteBatches.id, batch.id), eq(noteBatches.userId, batch.userId)),
  });
  return now ?? null;
}

/** How long a save sent again waits between two looks at a batch that is still being written. */
export const STILL_SAVING_LOOK_MS = 1_500;

/** What saving this batch answered, read back from what it kept. */
export function summarizeExistingBatch(batch: typeof noteBatches.$inferSelect): SaveNoteBatchOutput {
  const result = batch.result;
  const participants = result?.participants ?? [];
  return {
    batchId: batch.id,
    created: participants.filter((p) => p.created).length,
    updated: participants.filter((p) => !p.created).length,
    contactIds: participants.map((p) => p.contactId),
    remindersCreated: result?.reminders.length ?? 0,
    result: result,
  };
}

export async function undoNoteBatchForUser(userId: string, batchId: string) {
  const db = await getDb();
  const batch = await db.query.noteBatches.findFirst({
    where: and(eq(noteBatches.id, batchId), eq(noteBatches.userId, userId)),
  });
  if (!batch) throw new Error("Batch not found");
  if (batch.status === "undone") return { remindersDismissed: 0, mentionsRemoved: 0, opportunitiesDismissed: 0 };

  const dismissed = await db
    .update(reminders)
    .set({ status: "dismissed" })
    .where(and(eq(reminders.userId, userId), eq(reminders.noteBatchId, batchId), eq(reminders.status, "pending")))
    .returning();

  // Only the exact (interaction, contact) links THIS batch wrote. Deleting every mention
  // on the batch's interactions would also wipe links written by an earlier paste, a
  // later paste, or by hand — undo owns its own rows and nothing else.
  const pairs = batch.result.mentions
    .filter((m) => m.interactionId && m.contactId)
    .map((m) => and(eq(interactionMentions.interactionId, m.interactionId), eq(interactionMentions.contactId, m.contactId)));
  let mentionsRemoved = 0;
  if (pairs.length) {
    const removed = await db
      .delete(interactionMentions)
      .where(and(eq(interactionMentions.userId, userId), or(...pairs)))
      .returning();
    mentionsRemoved = removed.length;
  }

  // Opportunities this batch opened are dismissed, never deleted — the `item_hash` has to
  // keep blocking, or re-pasting the same note would recreate everything just undone. An
  // opportunity the person has since marked `landed` is a decision they made after the save,
  // so `dismissOpportunitiesForBatch` leaves it alone.
  const dismissedOpportunities = await dismissOpportunitiesForBatch(userId, batchId);
  if (dismissedOpportunities.length) {
    await syncContactOpportunityMirrors(
      userId,
      dismissedOpportunities.map((o) => o.contactId)
    );
  }

  const saved = await db
    .select({ contactId: interactions.contactId, note: interactions.rawNotes, noteDate: interactions.interactionDate, savedAt: interactions.createdAt })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), eq(interactions.noteBatchId, batchId)));
  for (const row of saved) await giveBackOffers(userId, { ...row, batchId, taken: batch.result.takenBack });

  await db.update(noteBatches).set({ status: "undone", undoneAt: new Date() }).where(eq(noteBatches.id, batchId));
  return {
    remindersDismissed: dismissed.length,
    mentionsRemoved,
    opportunitiesDismissed: dismissedOpportunities.length,
  };
}

/**
 * Remove a capture from the history for good: its notes, its photos, the record itself.
 *
 * Whatever undo reverses goes first — pending reminders dismissed, this batch's mention
 * links removed, its opportunities dismissed — so nothing live is left pointing at a
 * capture that no longer exists. The people and interactions it saved stay, exactly as
 * they do after an undo: those are the person's CRM now, not the capture's.
 *
 * `note_batch_id` is a plain column (no foreign key) everywhere except `capture_photos`,
 * so the rows that carried it are detached by hand; a dangling id would otherwise render
 * as "From a capture" with nothing behind it. Neither the interaction `externalId` nor the
 * reminder `itemHash` is touched, so re-pasting the same note still creates nothing twice.
 *
 * Idempotent: a batch that is already gone (or never was this user's) returns `false`.
 */
export async function deleteNoteBatchForUser(userId: string, batchId: string) {
  const db = await getDb();
  const batch = await db.query.noteBatches.findFirst({
    where: and(eq(noteBatches.id, batchId), eq(noteBatches.userId, userId)),
    columns: { id: true, status: true },
  });
  if (!batch) return false;

  if (batch.status !== "undone") await undoNoteBatchForUser(userId, batchId);

  const detach = { noteBatchId: null } as const;
  await Promise.all([
    db.update(interactions).set(detach).where(and(eq(interactions.userId, userId), eq(interactions.noteBatchId, batchId))),
    db.update(reminders).set(detach).where(and(eq(reminders.userId, userId), eq(reminders.noteBatchId, batchId))),
    db.update(contactOpportunities).set(detach).where(and(eq(contactOpportunities.userId, userId), eq(contactOpportunities.noteBatchId, batchId))),
    db.update(meetingSessions).set(detach).where(and(eq(meetingSessions.userId, userId), eq(meetingSessions.noteBatchId, batchId))),
    db.update(captureJobs).set(detach).where(and(eq(captureJobs.userId, userId), eq(captureJobs.noteBatchId, batchId))),
    db.update(ignoredPeople).set(detach).where(and(eq(ignoredPeople.userId, userId), eq(ignoredPeople.noteBatchId, batchId))),
  ]);

  await deleteCapturePhotosForBatch(userId, batchId);
  await db.delete(noteBatches).where(and(eq(noteBatches.id, batchId), eq(noteBatches.userId, userId)));
  return true;
}

export async function dismissNoteReminderForUser(userId: string, reminderId: string) {
  const db = await getDb();
  await db
    .update(reminders)
    .set({ status: "dismissed" })
    .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId), eq(reminders.status, "pending")));
}
