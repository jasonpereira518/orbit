/**
 * The capture parse, with no auth and no request-scope dependency: pasted or transcribed
 * notes in, reviewable people + dated commitments + mentions out.
 *
 * Two callers, one pipeline:
 *   - `parseBulkCaptureNotes` (src/actions/capture.ts) — the chat side sheet, the
 *     onboarding wizard and `log-interaction-sheet.tsx`, which parse inside a request.
 *   - `runCaptureJobById` (src/lib/capture-job-runner.ts) — the /capture page's durable
 *     job, which may run from `after()`, an internal kick, or the stall cron.
 *
 * Throws `UserFacingError` for the cases the person should read verbatim ("No people or
 * dates found…"); anything else is a real failure the callers word with `friendlyError`.
 */
import { promptNow, userDayAnchor } from "@/lib/user-clock";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, tags } from "@/db/schema";
import {
  parseMultiPersonNotesWithAI,
  type ParseProgress,
  type CaptureParseHints,
  type ParsedNote,
  type SharedNoteContext,
} from "@/lib/ai";
import {
  fetchRawCommitments,
  validateCadences,
  validateCommitments,
  emptyCommitmentResult,
} from "@/lib/date-commitment-extract";
import { normalizePastedCaptureText } from "@/lib/capture-ingest";
import {
  buildDuplicateIndex,
  findDuplicateCandidatesIndexed,
  findLooseNameCandidates,
  DUPLICATE_MERGE_CONFIDENCE,
  type DuplicateMatch,
  type DuplicateSubject,
} from "@/lib/duplicates";
import { UserFacingError } from "@/lib/errors";
import { reportUnlessQuiet } from "@/lib/report-error";
import { resolvePastedLinkedInProfiles } from "@/lib/linkedin-capture";
import {
  extractLinkedInProfileRefs,
  isLinkedInOnlyPaste,
  linkedInFactsBlock,
  linkedInOnlyNoteText,
  parsedNoteFromLinkedInPerson,
  type LinkedInProfileRef,
} from "@/lib/linkedin-paste";
import { isSelf } from "@/lib/meeting-digest";
import { collapseSamePeople } from "@/lib/capture/person-cleanup";
import { isPersonName } from "@/lib/names/classify";
import { companyFromEmail } from "@/lib/guest-profiles";
import { lookUpNewPeople } from "@/lib/capture/web-lookup";
import type { PersonResearcher } from "@/lib/web-research";
import { getMeetingTranscript, loadMeetingSelf } from "@/lib/meeting-sessions";
import { openEngines, type Engines } from "@/lib/decisions/engine";
import { decideCaptureChecks, decideMentions, decideMergeTargets } from "@/lib/decisions/capture";
import { resolveMentionsWithPicks, type MentionCandidate } from "@/lib/mention-resolution";
import type { MentionPick } from "@/lib/mentions/mention-picks";
import { dropSamePhraseRepeats, planNameKey, whoIsNamed, type PreviewMention } from "@/lib/note-batches";
import { hashSourceNote, isoDay, isoDayToLocalNoon } from "@/lib/suggested-reminder-utils";
import { duePhrasePassed, emptyOpportunityResult, resolveDuePhrase, validateOpportunities } from "@/lib/opportunity-extract";
import { emptyImpliedResult, validateImpliedNextSteps } from "@/lib/implied-next-steps";
import {
  MAX_PERSONAL_DETAILS,
  MAX_TAKEAWAYS,
  cleanLines,
  normalizePhone,
  normalizeWebsite,
  normalizeXHandle,
  promiseReminderTitle,
  promisesNeedingReminders,
  summaryToTakeaways,
  validateConnections,
  validatePromises,
} from "@/lib/capture/person-enrichment";
import {
  scoreReminderImportance,
  resolveSmartFollowUpTiming,
} from "@/lib/smart-reminders-extract";
import { inferReminderActionKind } from "@/lib/reminder-action-kind";
import { withSeedContact, type SeedContact } from "@/lib/capture/review-reducer";
import { listActiveGoalTextsForUser } from "@/lib/user-goals";
import type {
  BulkNotePersonPreview,
  CaptureParseResult,
  MentionedOnlyPerson,
  SuggestedReminderPreview,
} from "@/lib/capture/types";

export type { CaptureParseResult } from "@/lib/capture/types";

export type CaptureParseOptions = {
  /**
   * Set when the notes are a recorded meeting's corpus (`analyzeMeetingSession`). Three
   * things change: dated commitments are verified against the meeting's stored transcript
   * rather than the AI-written corpus, the user is never offered as a person, and a
   * meeting with no people and no dates is still a valid result — its summary, blockers
   * and questions are worth saving on their own.
   */
  meetingSessionId?: string | null;
  /** The user's active goals for `relevance` scoring. Loaded from `user_goals` when omitted. */
  goals?: string[];
  /**
   * Contacts named with `@` in the composer.
   *
   * Sanitised by the boundary that took them from the browser (`sanitizeMentionPicks`) and
   * checked against the user's own contacts by `resolveMentionsWithPicks`, which is the
   * only thing here that knows what the user owns.
   */
  mentionPicks?: readonly MentionPick[];
  /**
   * Nothing is waiting on this parse and nobody reviews its result (a Drive import): its model
   * calls run under the unattended operation ids, so the managed background floor applies.
   */
  background?: boolean;
  /**
   * The contact whose page the note was logged from (`/capture?contactId=`). They are always
   * a participant, named or not — see `withSeedContact`. Checked against the user's own
   * contacts here, so a forged id is simply nobody.
   */
  seedContactId?: string | null;
  /** Injectable clock, for the smoke suite. */
  now?: Date;
  /** The user's IANA zone; read from the viewer's cookie, else the account, when absent. */
  timeZone?: string;
  /**
   * The account's decision engines — who a mention means, and a card's default save target
   * (decisions/capture.ts). Opened here when absent; pass `NO_ENGINES` for the rules alone.
   */
  engines?: Engines;
  /**
   * Called after each model call of the people parse. The capture runner heartbeats its
   * claim here so a long multi-call parse is never mistaken for a dead one and run twice.
   */
  onProgress?: ParseProgress;
  /**
   * Look up people who would be NEW contacts on the web and fill their empty fields. Only
   * the review flow sets it: unattended syncs (Granola, Drive) would spend the account's
   * search budget on people nobody has looked at.
   */
  lookUpNewPeople?: boolean | { researcher: PersonResearcher };
};

export const NO_PEOPLE_OR_DATES_MESSAGE = "No people or dates found in those notes";

function namesMatch(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function sharedNotesForPerson(
  personName: string | null,
  sharedNotes: SharedNoteContext[]
): SharedNoteContext[] {
  if (!personName?.trim()) return [];
  return sharedNotes.filter((s) => s.person_names.some((n) => namesMatch(n, personName)));
}

/** Compose person-specific excerpt with any shared group context. */
function composePersonNotes(
  sourceExcerpt: string | null | undefined,
  sharedForPerson: SharedNoteContext[],
  fallbackNotes: string
): string {
  const personal = sourceExcerpt?.trim() || "";
  const sharedBlock = sharedForPerson
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join("\n\n");

  if (sharedBlock && personal) {
    return `${sharedBlock}\n\n---\n\n${personal}`;
  }
  return personal || sharedBlock || fallbackNotes;
}

function mergeTopics(personTopics: string[] | undefined, shared: SharedNoteContext[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [...(personTopics || []), ...shared.flatMap((s) => s.topics || [])]) {
    const key = t.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(t.trim());
  }
  return out;
}

export async function runCaptureParse(
  userId: string,
  notes: string,
  hints: CaptureParseHints | null | undefined,
  opts: CaptureParseOptions = {}
): Promise<CaptureParseResult> {
  if (!notes.trim()) throw new UserFacingError("Notes are required");

  const meeting = opts.meetingSessionId
    ? await getMeetingTranscript(userId, opts.meetingSessionId)
    : null;
  if (opts.meetingSessionId && !meeting) {
    throw new UserFacingError("That meeting no longer exists");
  }
  // Every capture, not only recordings: the user writes their own notes too, and "I" in a
  // pasted note is them.
  const self = await loadMeetingSelf(userId).catch(() => null);
  const goals = opts.goals ?? (await listActiveGoalTextsForUser(userId).catch(() => [] as string[]));

  const profileRefs = extractLinkedInProfileRefs(notes);

  // Paste a profile URL and nothing else and there is no prose to read — the model pass
  // would be a round-trip and a charge to learn nothing the URL doesn't already say. It
  // also means this works with no AI key at all, which is the only reason "paste a
  // LinkedIn URL" is a dependable way in rather than one more thing gated on setup.
  // Never for a meeting: that corpus is a transcript, and its own rules apply.
  if (!meeting && profileRefs.length && isLinkedInOnlyPaste(notes)) {
    return parsePastedLinkedInProfiles(userId, profileRefs, opts.now ?? new Date());
  }

  // Auto-detect pasted ICS / email forwards when caller didn't supply hints.
  const timeZone = opts.timeZone ?? (await viewerTimeZone(userId));
  const detected = await normalizePastedCaptureText(notes, timeZone);

  // URLs sitting inside real notes: resolve them first so the model attaches a role and
  // company to the right person instead of guessing from a slug, or leaving the URL as
  // the only thing it knows about them.
  const linkedin = profileRefs.length
    ? await resolvePastedLinkedInProfiles(userId, profileRefs)
    : null;

  /**
   * Only profiles that actually resolved may speak into a note.
   *
   * A slug-derived name is a reading of a URL, and the notes already name the person in
   * their own words — asserting "Name: Sfounder" next to "met Marcus at the summit"
   * invites the model to split one person into two. The URL itself is in the prose
   * verbatim either way, so nothing is lost by staying quiet.
   */
  const resolvedProfiles = (linkedin?.people || []).filter((p) => p.source === "apollo");

  // Looked up before the model runs so it can read "she" as them. A bad id, or somebody
  // else's contact, is nobody.
  const seed: SeedContact | null = opts.seedContactId
    ? await getDb()
        .then((db) =>
          db.query.contacts.findFirst({
            where: and(eq(contacts.id, opts.seedContactId!), eq(contacts.userId, userId)),
            columns: { id: true, fullName: true, company: true, title: true },
          })
        )
        .then((c) => c ?? null)
        .catch(() => null)
    : null;

  const seedPeople = mergeSeedPeople([
    ...(seed ? [{ name: seed.fullName, title: seed.title, company: seed.company }] : []),
    ...(hints?.seedPeople || []),
    ...(detected.hints.seedPeople || []),
    ...resolvedProfiles.map((p) => ({
      name: p.name,
      email: p.email,
      linkedinUrl: p.url,
      title: p.title,
      company: p.company,
    })),
  ]);
  // The user's day, not the server's (UTC): relative phrases, the year of "March 3", and
  // which dates are already past are all read against it.
  const today = userDayAnchor(timeZone, opts.now ?? new Date());
  const mergedHints: CaptureParseHints = {
    eventDate: hints?.eventDate || detected.hints.eventDate || null,
    today: promptNow(timeZone, opts.now ?? new Date(), { time: false }),
    seedPeople: seedPeople.length ? seedPeople : undefined,
    interactionType: hints?.interactionType || detected.hints.interactionType || null,
    metAt: hints?.metAt || null,
    goals: goals.length ? goals : undefined,
    self: self
      ? { name: [self.firstName, self.lastName].filter(Boolean).join(" ") || null, email: self.email }
      : null,
  };

  const baseCorpus =
    detected.sources.includes("calendar") || detected.sources.includes("email")
      ? detected.text
      : notes;

  // Folded into the corpus, not just the hints: the facts end up on the saved note too,
  // which is where the provenance of a role nobody typed belongs.
  const factsBlock = linkedInFactsBlock(resolvedProfiles);
  const corpus = factsBlock ? `${baseCorpus}\n\n---\n\n${factsBlock}` : baseCorpus;

  // Run all three concurrently. The commitment pass is failure-isolated: contact
  // extraction is the core value and must survive a bad dates response. The duplicate
  // lookup only depends on userId, so it doesn't need to wait on either AI call.
  // Opened here rather than at its first use below: the dates pass is gated on a decision
  // model, and it starts inside this same Promise.all.
  const enginesP = opts.engines ? Promise.resolve(opts.engines) : openEngines(userId, { llm: true });
  const [personParse, rawCommitments, existing] = await Promise.all([
    parseMultiPersonNotesWithAI(userId, corpus, mergedHints, { onProgress: opts.onProgress, background: opts.background }),
    fetchRawCommitments(userId, corpus, {
      today,
      knownPeople: seedPeople.map((p) => p.name).filter(Boolean) as string[],
      engines: enginesP,
      background: opts.background,
    }).catch((err) => {
      reportUnlessQuiet(err, { where: "capture.dates", userId });
      return { commitments: [], cadences: [] };
    }),
    getDb().then((db) =>
      db.query.contacts.findMany({
        where: eq(contacts.userId, userId),
        columns: {
          ...({
            id: true,
            fullName: true,
            email: true,
            linkedinUrl: true,
            xHandle: true,
            company: true,
            title: true,
            phone: true,
          } satisfies Record<keyof DuplicateSubject, true>),
          // For the loose first-name / nickname candidates only.
          preferredName: true,
          lastInteractionAt: true,
        },
      })
    ),
  ]);

  const { shared_notes, interaction_date } = personParse;
  // One entry per person first, so a self or org check sees the merged identifiers.
  // The user is never a contact (a meeting corpus even says "I am <name>"), and neither is a
  // company the model filed as a person.
  const skippedNonPeople: string[] = [];
  const people = collapseSamePeople(personParse.people).filter((p) => {
    if (!p.name) return true;
    if (self && isSelf(p.name, self, {
      email: p.email,
      linkedinUrl: p.linkedin_url,
      // On a recording the model may attach the user's own company to them; in a note the
      // user wrote, "Jason from Stripe" is somebody else.
      company: meeting ? null : p.company,
    })) return false;
    if (!isPersonName(p.name, { email: p.email, company: p.company })) {
      skippedNonPeople.push(p.name.trim());
      return false;
    }
    return true;
  });
  // people[] mixes two roles: participants (actually talked to) and mentions demoted into
  // people[] because the note gave them real profile detail. Only participants get a
  // review card; demoted mentions fold into mention resolution below, and are also
  // surfaced as `mentionedOnly` so the job path can file them as ignored people.
  const participants = people.filter((p) => p.presence !== "mentioned");
  const demoted = people.filter((p) => p.presence === "mentioned");
  // The anchor is the date the notes are ABOUT: what the people pass found, else the
  // calendar/email hint, else the upload moment. Relative phrases count from it.
  const anchorSource = interaction_date || mergedHints.eventDate || null;
  const anchor = anchorSource ? isoDayToLocalNoon(anchorSource) : today;
  const anchorBasis: "note" | "hint" | "upload" = interaction_date
    ? "note"
    : mergedHints.eventDate
      ? "hint"
      : "upload";
  const commitmentResult = (() => {
    try {
      // For a meeting, the corpus is AI-written, so "the phrase appears in the note"
      // would only prove the digest wrote it. The transcript is what was actually said.
      return validateCommitments(rawCommitments.commitments, meeting ? meeting.text : corpus, { today, anchor });
    } catch {
      return emptyCommitmentResult();
    }
  })();

  // Cadences ride the same pass. They are not reminders: a stated rhythm changes how long
  // this person may go quiet before Orbit says anything, which is a property of the contact.
  const cadences = (() => {
    try {
      return validateCadences(rawCommitments.cadences, meeting ? meeting.text : corpus, { today, anchor });
    } catch {
      return [];
    }
  })();
  /** By card: this pass may say "Priya" where the people pass said "Priya Raman". */
  const cadenceByCard = new Map(
    cadences.flatMap((c) => {
      const hits = whoIsNamed(participants.map((p) => p.name), c.personName);
      return hits.length === 1 ? [[hits[0], c] as const] : [];
    })
  );
  // A cadence stated with nobody named belongs to the only person in the note; with several
  // people it is ambiguous, and guessing would retune the wrong relationship.
  const unnamedCadence = cadences.find((c) => !c.personName) ?? null;

  const defaultDate = interaction_date || mergedHints.eventDate || null;
  const interactionType = mergedHints.interactionType || "meeting_note";

  // One index for every person in the note, rather than a fresh scan of the whole
  // contact list per person.
  const duplicateIndex = buildDuplicateIndex(existing);

  /**
   * Picked contacts, by every name they could be written under in the note.
   *
   * `@Sarah` is the user answering the question the duplicate matcher is about to guess at,
   * so where they agree this changes nothing and where they disagree the user wins. The
   * case it exists for is the one the matcher cannot do anything about: a contact filed as
   * "Sarah Chen-Alvarez" and a note that says Sarah.
   */
  const ownedById = new Map(existing.map((c) => [c.id, c]));
  const pickedByName = new Map<string, string>();
  for (const pick of opts.mentionPicks ?? []) {
    // Not the caller's contact — forged, or deleted since the pick. Same check, and same
    // reasoning, as `resolveMentionsWithPicks`.
    const contact = ownedById.get(pick.id);
    if (!contact) continue;
    for (const name of [pick.name, contact.fullName]) {
      const key = name?.trim().toLowerCase();
      // First pick wins, so two people cannot fight over one spelling.
      if (key && !pickedByName.has(key)) pickedByName.set(key, pick.id);
    }
  }

  // The exact matcher, then what it cannot see — "Mike" for Michael Torres, an accent the
  // note dropped — offered on the card (below the merge bar) rather than becoming a new
  // contact. The best score per contact wins.
  const candidatesFor = (parsed: ParsedNote) => {
    const best = new Map<string, DuplicateMatch>();
    for (const m of [
      ...findDuplicateCandidatesIndexed(duplicateIndex, {
        fullName: parsed.name,
        email: parsed.email,
        linkedinUrl: parsed.linkedin_url,
        xHandle: parsed.x_handle,
        company: parsed.company,
        title: parsed.role,
      }),
      ...findLooseNameCandidates(existing, { fullName: parsed.name, company: parsed.company }),
    ]) {
      const prev = best.get(m.contact.id);
      if (!prev || m.confidence > prev.confidence) best.set(m.contact.id, m);
    }
    return [...best.values()].sort((a, b) => b.confidence - a.confidence).slice(0, 5);
  };
  const toCardDuplicates = (matches: ReturnType<typeof candidatesFor>) =>
    matches.map((d) => ({
      id: d.contact.id,
      fullName: d.contact.fullName,
      company: d.contact.company,
      title: d.contact.title,
      reason: d.reason,
      confidence: d.confidence,
    }));

  const items: BulkNotePersonPreview[] = participants.map((person, index) => {
    const { source_excerpt, ...parsedBase } = person;
    const sharedForPerson = sharedNotesForPerson(parsedBase.name, shared_notes);

    // Same haystack choice the commitments pass makes above, for the same reason: a
    // meeting's corpus is AI-written, so containment in it would only prove the digest
    // wrote it. The transcript is what was actually said.
    const haystack = meeting ? meeting.text : corpus;

    const takeaways = cleanLines(
      parsedBase.takeaways?.length ? parsedBase.takeaways : summaryToTakeaways(parsedBase.summary),
      MAX_TAKEAWAYS
    );
    // A work address names its employer ("priya@harbor-health.com" → Harbor Health) when the
    // note did not; flagged as a guess so the card says "check this".
    const emailCompany = parsedBase.company ? null : companyFromEmail(parsedBase.email);
    const parsed: ParsedNote = {
      ...parsedBase,
      company: parsedBase.company || emailCompany,
      low_confidence_fields: emailCompany
        ? [...new Set([...(parsedBase.low_confidence_fields ?? []), "company"])]
        : parsedBase.low_confidence_fields,
      met_at: parsedBase.met_at || sharedForPerson.find((s) => s.met_at)?.met_at || mergedHints.metAt || null,
      topics: mergeTopics(parsedBase.topics, sharedForPerson),
      interaction_date: parsedBase.interaction_date || defaultDate,
      // Cleaned and verified here, once, so the review card and the save path read the
      // same thing — see person-enrichment.ts for what each check is for.
      takeaways,
      personal_details: cleanLines(parsedBase.personal_details, MAX_PERSONAL_DETAILS),
      work: parsedBase.work
        ? { ...parsedBase.work, priorities: cleanLines(parsedBase.work.priorities, 5) }
        : null,
      phone: normalizePhone(parsedBase.phone),
      x_handle: normalizeXHandle(parsedBase.x_handle),
      website: normalizeWebsite(parsedBase.website),
      school: parsedBase.school ?? null,
      industry: parsedBase.industry ?? null,
      connections: validateConnections(parsedBase.connections, haystack, parsedBase.name),
      promises: validatePromises(parsedBase.promises, haystack),
    };

    const duplicates = candidatesFor(parsed);

    const top = duplicates[0];
    const suggestedMergeId =
      pickedByName.get(parsed.name?.trim().toLowerCase() ?? "") ??
      (top && top.confidence >= 0.85 ? top.contact.id : null);

    const opportunityResult = (() => {
      try {
        return validateOpportunities(parsed.opportunities, haystack, { today, anchor });
      } catch {
        return emptyOpportunityResult();
      }
    })();
    const impliedResult = (() => {
      try {
        return validateImpliedNextSteps(parsed.implied_next_steps, haystack, {
          explicitActionItems: parsed.action_items,
          // Collides against every dated commitment in the note, not just this person's:
          // the commitments pass does not always attribute one, and an inference that
          // duplicates an unattributed commitment is just as redundant.
          commitmentTitles: commitmentResult.commitments.map((c) => c.title),
        });
      } catch {
        return emptyImpliedResult();
      }
    })();

    return {
      key: `${index}-${parsed.name || "person"}`,
      notes: composePersonNotes(source_excerpt, sharedForPerson, corpus),
      parsed,
      opportunities: opportunityResult.opportunities.map((o) => ({
        kind: o.kind,
        label: o.label,
        direction: o.direction,
        sourceExcerpt: o.sourceExcerpt,
        rawDatePhrase: o.rawDatePhrase,
        confidenceScore: o.confidenceScore,
        dueDateIso: o.dueDate ? isoDay(o.dueDate) : null,
        ...(o.overriddenKind ? { overriddenKind: o.overriddenKind } : {}),
      })),
      impliedSteps: impliedResult.steps,
      cadence: (() => {
        const c = cadenceByCard.get(index) ?? (participants.length === 1 ? unnamedCadence : null);
        return c ? { days: c.days, phrase: c.rawPhrase, sourceExcerpt: c.sourceExcerpt } : null;
      })(),
      duplicates: toCardDuplicates(duplicates),
      suggestedMergeId,
      sharedNoteTexts: sharedForPerson.map((s) => s.text),
      interactionDate: parsed.interaction_date,
      interactionType,
    };
  });

  const mentionedOnly: MentionedOnlyPerson[] = demoted
    .filter((p) => p.name?.trim())
    .map((p) => ({ name: p.name!.trim(), context: p.summary ?? null, company: p.company ?? null }));

  const candidates: MentionCandidate[] = [
    ...personParse.mentions.map((m) => ({ name: m.name, context: m.context, nearPerson: m.near_person })),
    // A demoted mention with no usable name has nothing to resolve against — the
    // non-null assertion above would otherwise hand `resolveMentions` a null name.
    ...mentionedOnly.map((p) => ({ name: p.name, context: p.context, company: p.company, nearPerson: null })),
  ];
  const engines = await enginesP;

  // A card's default target, where the rules only have a sub-0.85 name match to offer. Done
  // before mentions, which exclude whoever a card already saves into.
  const targets = await decideMergeTargets(
    engines,
    items.map((item) => ({
      person: { name: item.parsed.name, company: item.parsed.company ?? null, role: item.parsed.role ?? null, excerpt: item.notes },
      duplicates: item.duplicates,
    }))
  ).catch(() => items.map(() => null));
  items.forEach((item, i) => {
    const target = targets[i];
    if (!target || item.suggestedMergeId) return;
    if (target === "new") item.suggestedNew = true;
    else item.suggestedMergeId = target;
  });

  // Referral overrides, tags and invented people, read against the note (Jev only).
  if (engines.jev) {
    const existingTags = await (async () => {
      const db = await getDb();
      const rows = await db.select({ name: tags.name }).from(tags).where(eq(tags.userId, userId));
      return rows.map((r) => r.name);
    })().catch(() => [] as string[]);
    await decideCaptureChecks(engines, { items, corpus, existingTags }).catch(() => null);
  }

  // Look the new people up and fill what the note left empty. A lookup that found their
  // full name or profile can reveal they ARE a contact ("Priya" → Priya Raman, already
  // saved), so those cards are matched again — a confident hit becomes their target.
  if (opts.lookUpNewPeople) {
    await lookUpNewPeople(userId, items, {
      researcher: typeof opts.lookUpNewPeople === "object" ? opts.lookUpNewPeople.researcher : undefined,
      onProgress: opts.onProgress,
    }).catch(() => undefined);
    for (const item of items) {
      if (!item.web?.filled.some((f) => f === "name" || f === "LinkedIn")) continue;
      const again = candidatesFor(item.parsed);
      if (!again.length) continue;
      item.duplicates = toCardDuplicates(again);
      if (again[0].confidence >= DUPLICATE_MERGE_CONFIDENCE) {
        item.suggestedMergeId = again[0].contact.id;
        item.suggestedNew = undefined;
      }
    }
  }

  const subjects = existing.map((c) => ({ id: c.id, fullName: c.fullName, email: c.email, linkedinUrl: c.linkedinUrl, xHandle: c.xHandle, company: c.company, title: c.title }));
  const ruled = resolveMentionsWithPicks(
    subjects,
    candidates,
    opts.mentionPicks ?? [],
    { excludeContactIds: items.map((i) => i.suggestedMergeId).filter((id): id is string => Boolean(id)) }
  );
  // The rules' blind first-name guesses and unsettled names, read against their sentence.
  const excluded = new Set(items.map((i) => i.suggestedMergeId).filter((id): id is string => Boolean(id)));
  const { resolved, unresolved } = await decideMentions(engines, {
    ...ruled,
    subjects: subjects.filter((s) => !excluded.has(s.id)),
    corpus,
  }).catch(() => ruled);
  const mentions: PreviewMention[] = [
    ...resolved.map((m) => ({ text: m.text, context: m.context, nearPerson: m.nearPerson, contactId: m.contactId, confidence: m.confidence, matchedBy: m.matchedBy })),
    ...unresolved.map((m) => ({ text: m.text, context: m.context, nearPerson: m.nearPerson, contactId: null, confidence: 0, matchedBy: null })),
  ];

  // A note can legitimately carry dates but no people ("Board review 15th of October"),
  // so only fail when both extractions came back empty.
  // Mentions alone are not saveable: they hang on a participant's interaction.
  // A note logged from a person's page always has that person.
  if (!meeting && !seed && !participants.length && !commitmentResult.commitments.length) {
    throw new UserFacingError(NO_PEOPLE_OR_DATES_MESSAGE);
  }

  // A dated line names people as its sentence does ("Priya"); its reminder says who by the card.
  const cardName = (name: string | null) => {
    const hits = whoIsNamed(items.map((item) => item.parsed.name), name);
    return hits.length === 1 ? items[hits[0]].parsed.name : name;
  };

  const sourceHash = hashSourceNote(corpus);
  const suggestedReminders: SuggestedReminderPreview[] = commitmentResult.commitments.map(
    (c, index) => {
      const scoring = scoreReminderImportance({
        title: c.title,
        description: c.description,
        sourceExcerpt: c.sourceExcerpt,
        hasExplicitDate: true,
      });
      const timing = resolveSmartFollowUpTiming({
        anchorDate: anchor,
        rawDatePhrase: c.rawDatePhrase,
        resolvedDueDate: c.dueDate,
        noteContext: c.sourceExcerpt,
        category: scoring.category,
        priority: scoring.priority,
      });
      return {
        key: `${index}-${c.rawDatePhrase}`,
        title: c.title,
        description: c.description,
        rawDatePhrase: c.rawDatePhrase,
        dueDateIso: isoDay(c.dueDate),
        yearInferred: c.yearInferred,
        personName: cardName(c.personName),
        actionKind: c.actionKind,
        confidenceScore: c.confidenceScore,
        sourceExcerpt: c.sourceExcerpt,
        dateBasis: c.dateBasis,
        anchorIso: c.anchorIso,
        origin: "explicit" as const,
        rationale: null,
        priority: scoring.priority,
        category: scoring.category,
        importanceReason: scoring.importanceReason,
        timingRationale: timing.timingRationale,
      };
    }
  );

  // Implied next steps ride the same review list as dated commitments, because they end up
  // as the same kind of row — but they carry `origin: "implied"` and a rationale instead of
  // a date phrase, and `defaultReminderKeys` only pre-ticks the ones above the auto-tick bar.
  const impliedReminders: SuggestedReminderPreview[] = items.flatMap((item, personIndex) =>
    item.impliedSteps.map((step, stepIndex) => {
      const scoring = scoreReminderImportance({
        title: step.text,
        description: step.rationale,
        sourceExcerpt: step.sourceExcerpt,
        contactCloseness: item.parsed.relationship_score_suggestion,
        hasExplicitDate: false,
      });
      const timing = resolveSmartFollowUpTiming({
        anchorDate: anchor,
        today,
        noteContext: `${step.rationale} ${step.sourceExcerpt}`,
        category: scoring.category,
        priority: scoring.priority,
        closeness: item.parsed.relationship_score_suggestion,
      });
      return {
        key: `implied-${personIndex}-${stepIndex}`,
        title: step.text,
        description: step.rationale,
        // No date was said, so there is no phrase to quote. The review UI shows the rationale
        // in this slot instead — see `SourceLine`.
        rawDatePhrase: null,
        dueDateIso: timing.dueDateIso,
        yearInferred: false,
        personName: item.parsed.name,
        actionKind: inferReminderActionKind({
          title: step.text,
          description: step.rationale,
          reminderType: "ai_suggested",
          contactId: item.suggestedMergeId,
        }),
        confidenceScore: step.confidenceScore,
        sourceExcerpt: step.sourceExcerpt,
        dateBasis: "vague" as const,
        anchorIso: isoDay(anchor),
        origin: "implied" as const,
        rationale: step.rationale,
        priority: scoring.priority,
        category: scoring.category,
        importanceReason: scoring.importanceReason,
        timingRationale: timing.timingRationale,
      };
    })
  );

  // Promises said out loud, in either direction. Explicit, so they ride with the dated
  // commitments — but only the ones no other pass has already drafted: the person pass's
  // action items and the dates pass read the same sentence and agree constantly.
  const draftedTitles = [
    ...suggestedReminders.map((r) => r.title),
    ...impliedReminders.map((r) => r.title),
  ];
  const promiseReminders: SuggestedReminderPreview[] = items.flatMap((item, personIndex) =>
    promisesNeedingReminders(item.parsed.promises ?? [], [...item.parsed.action_items, ...draftedTitles]).map(
      (promise, promiseIndex) => {
        const title = promiseReminderTitle(promise, item.parsed.name);
        const resolved = promise.due_phrase ? resolveDuePhrase(promise.due_phrase, { today, anchor }) : null;
        const passed = Boolean(promise.due_phrase) && duePhrasePassed(promise.due_phrase!, { today, anchor });
        const scoring = scoreReminderImportance({
          title,
          sourceExcerpt: promise.source_excerpt,
          direction: promise.direction,
          contactCloseness: item.parsed.relationship_score_suggestion,
          hasExplicitDate: Boolean(resolved),
        });
        const timing = resolveSmartFollowUpTiming({
          anchorDate: anchor,
          today,
          rawDatePhrase: promise.due_phrase,
          resolvedDueDate: resolved,
          noteContext: promise.source_excerpt,
          category: scoring.category,
          priority: scoring.priority,
          closeness: item.parsed.relationship_score_suggestion,
        });
        return {
          key: `promise-${personIndex}-${promiseIndex}`,
          title,
          description: null,
          rawDatePhrase: promise.due_phrase,
          // A stated date is used exactly as resolved (main's behaviour); only an undated
          // promise takes the timing rule's date.
          dueDateIso: resolved ? isoDay(resolved) : timing.dueDateIso,
          yearInferred: false,
          personName: item.parsed.name,
          actionKind: inferReminderActionKind({
            title,
            description: null,
            reminderType: "ai_suggested",
            contactId: item.suggestedMergeId,
          }),
          // What you owe arrives ticked; chasing what they owe is offered, not assumed. So is a
          // promise whose own deadline has gone: it may be long done, and its day is Orbit's guess.
          confidenceScore: promise.direction === "you_owe" && !passed ? 75 : 55,
          sourceExcerpt: promise.source_excerpt,
          dateBasis: resolved ? ("absolute" as const) : ("vague" as const),
          anchorIso: isoDay(anchor),
          origin: "explicit" as const,
          rationale: null,
          priority: scoring.priority,
          category: scoring.category,
          importanceReason: scoring.importanceReason,
          timingRationale: passed ? "The day in the note has passed" : timing.timingRationale,
        };
      }
    )
  );

  return withSeedContact({
    items,
    sharedNotes: shared_notes,
    interactionDate: defaultDate,
    interactionType,
    anchorIso: isoDay(anchor),
    anchorBasis,
    hints: mergedHints,
    sourceText: corpus,
    sourceHash,
    // The dates pass and the promises pass read the same sentence; one follow-up is one row.
    suggestedReminders: dropSamePhraseRepeats(
      [...suggestedReminders, ...impliedReminders, ...promiseReminders],
      (r) => planNameKey(r.personName),
      (r) => r.dueDateIso
    ),
    suggestionsSkipped: commitmentResult.rejected,
    mentions,
    mentionedOnly,
    skippedNonPeople,
    linkedinLookup: linkedin
      ? {
          found: linkedin.people.length,
          resolved: resolvedProfiles.length,
          // Nothing is guessed on this path: an unresolved URL contributes no fields,
          // because the notes themselves already say who the person is.
          guessed: 0,
          degraded: linkedin.degraded,
          dropped: linkedin.dropped,
        }
      : null,
  }, seed, corpus);
}

/**
 * Collapse seed people from every source (calendar, email, the locked profile, pasted
 * LinkedIn URLs) into one entry per person, keeping the first non-empty value of each
 * field. A plain concat would hand the model the same attendee twice, once with a role and
 * once without; a plain de-dupe would drop whichever copy carried the profile fields.
 */
function mergeSeedPeople(
  seeds: NonNullable<CaptureParseHints["seedPeople"]>
): NonNullable<CaptureParseHints["seedPeople"]> {
  const byKey = new Map<string, (typeof seeds)[number]>();
  for (const seed of seeds) {
    const name = seed.name?.trim() || "";
    const email = seed.email?.trim() || "";
    if (!name && !email) continue;
    // Email identifies a person outright; a bare name only matches another bare name.
    const key = email ? `email:${email.toLowerCase()}` : `name:${name.toLowerCase()}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...seed });
      continue;
    }
    byKey.set(key, {
      name: existing.name?.trim() || seed.name || null,
      email: existing.email?.trim() || seed.email || null,
      linkedinUrl: existing.linkedinUrl?.trim() || seed.linkedinUrl || null,
      title: existing.title?.trim() || seed.title || null,
      company: existing.company?.trim() || seed.company || null,
    });
  }
  return [...byKey.values()];
}

/**
 * The no-model path: pasted profile URLs straight to review cards.
 *
 * Returns the same `CaptureParseResult` the parsed path does — same items, same hash
 * contract — so a URL-logged person goes through review, dedupe and saving exactly like a
 * person the model found, on both the in-request and the durable-job caller. The only
 * thing skipped is the reading.
 */
async function parsePastedLinkedInProfiles(
  userId: string,
  refs: LinkedInProfileRef[],
  today: Date
): Promise<CaptureParseResult> {
  const { people, degraded, dropped } = await resolvePastedLinkedInProfiles(userId, refs);
  const named = people.filter((p) => p.name?.trim());
  if (!named.length) {
    throw new UserFacingError("Couldn’t read that LinkedIn profile — add their name");
  }

  const db = await getDb();
  const existing = await db.query.contacts.findMany({
    where: eq(contacts.userId, userId),
    columns: {
      id: true,
      fullName: true,
      email: true,
      linkedinUrl: true,
      xHandle: true,
      company: true,
      title: true,
      phone: true,
    } satisfies Record<keyof DuplicateSubject, true>,
  });
  const duplicateIndex = buildDuplicateIndex(existing);

  const items: BulkNotePersonPreview[] = named.map((person, index) => {
    const parsed = parsedNoteFromLinkedInPerson(person);
    const duplicates = findDuplicateCandidatesIndexed(duplicateIndex, {
      fullName: parsed.name,
      email: parsed.email,
      linkedinUrl: parsed.linkedin_url,
      company: parsed.company,
      title: parsed.role,
    }).slice(0, 5);
    const top = duplicates[0];
    return {
      key: `${index}-${person.slug}`,
      notes: linkedInOnlyNoteText(person),
      parsed,
      // A URL states who someone is; it does not discuss anything. Nothing here was said,
      // so there is nothing to offer as an opportunity, a next step or a cadence.
      opportunities: [],
      impliedSteps: [],
      cadence: null,
      duplicates: duplicates.map((d) => ({
        id: d.contact.id,
        fullName: d.contact.fullName,
        company: d.contact.company,
        title: d.contact.title,
        reason: d.reason,
        confidence: d.confidence,
      })),
      suggestedMergeId: top && top.confidence >= 0.85 ? top.contact.id : null,
      sharedNoteTexts: [],
      interactionDate: null,
      interactionType: "note",
    };
  });

  // One canonical corpus per set of URLs, so the same profile pasted twice — in any
  // formatting — hashes the same and does not log a second interaction.
  const sourceText = named.map((person) => linkedInOnlyNoteText(person)).join("\n\n---\n\n");

  return {
    items,
    sharedNotes: [],
    interactionDate: null,
    interactionType: "note",
    anchorIso: isoDay(today),
    anchorBasis: "upload",
    hints: {
      seedPeople: named.map((p) => ({
        name: p.name,
        email: p.email,
        linkedinUrl: p.url,
        title: p.title,
        company: p.company,
      })),
    },
    sourceText,
    sourceHash: hashSourceNote(sourceText),
    suggestedReminders: [],
    suggestionsSkipped: emptyCommitmentResult().rejected,
    mentions: [],
    mentionedOnly: [],
    linkedinLookup: {
      found: named.length,
      resolved: named.filter((p) => p.source === "apollo").length,
      guessed: named.filter((p) => p.source === "url").length,
      degraded,
      dropped,
    },
  };
}
