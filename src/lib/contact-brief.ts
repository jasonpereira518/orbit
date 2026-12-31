import { promptNow } from "@/lib/user-clock";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, not, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { isAiAccessError } from "@/lib/ai-access";
import { getDb } from "@/db";
import { contactBriefs, contactOpportunities, contacts, interactions, relationshipDigests, reminders } from "@/db/schema";
import { askMail, mailReminderSql } from "@/lib/assistants/account-mail";
import { withoutFindReasons } from "@/lib/assistants/find-reasons";
import { descriptionsHeldBack, mailAbout } from "@/lib/assistants/mail-about";
import { conversationsOf } from "@/lib/assistants/share-cards";
import { DERIVED_ORBIT_TYPE, sharedFields, sharedJobMove, sharedSummary } from "@/lib/assistants/share-rules";
import { hasHappened } from "@/lib/interaction-provenance";
import { completeJson } from "@/lib/ai";
import { resolveAiAccess } from "@/lib/ai-access";
import { chooseCompletionKey } from "@/lib/managed-ai-policy";
import { gateSkips, gateText } from "@/lib/decisions/gates";
import { openEngines, type Engines } from "@/lib/decisions/engine";
import { formatHowMetSummary, metContextLabel } from "@/lib/met-context";
import { rebuildContactEmbedding } from "@/lib/search";
import { listOpenActionItems } from "@/lib/action-items";
import { getCareerLines } from "@/lib/contact-profile";
import { getRecentMoveLines } from "@/lib/job-changes";
import { OPEN_OPPORTUNITY_STATUSES, opportunityKindLabel } from "@/lib/opportunity-kinds";
import { isoDay } from "@/lib/suggested-reminder-utils";
import { reportUnlessQuiet } from "@/lib/report-error";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { fenceUntrusted } from "@/lib/ai-security";
import { listActiveGoalsForUser } from "@/lib/user-goals";

/** Never reject a good summary over an overlong standing paragraph — truncate instead. */
export function clampStanding(s: string) {
  return s.trim().slice(0, 600);
}

const contactBriefSchema = z.object({
  summary: z.string().min(1),
  standing: z.string().min(1).transform(clampStanding),
  /**
   * Optional and nullable on purpose. "Nothing is open" is a real and common answer, and a
   * required field would push the model into inventing a next step to fill it — which is
   * exactly the generic "stay in touch" noise this was added to replace.
   */
  next_step: z
    .string()
    .nullish()
    .transform((v) => {
      const t = v?.replace(/\s+/g, " ").trim();
      return t ? t.slice(0, 160) : null;
    }),
  /**
   * Only asked for when the user has goals (`GOAL_FIT_SYSTEM`). `.catch(null)` on purpose: a
   * malformed goal_fit must cost the goal fit, never the summary the same response carries.
   * Ids are checked against the goals actually shown in `sanitizeGoalFit`, not here.
   */
  goal_fit: z
    .array(z.object({ goal_id: z.string(), why: z.string() }))
    .nullish()
    .catch(null),
});

/** How many open items of each kind reach the prompt. Enough to choose from, not a list. */
const OPEN_ITEM_LIMIT = 8;

/** How many of the user's newest active goals reach the prompt, and so can be judged. */
export const GOAL_FIT_GOAL_LIMIT = 8;

/**
 * Appended to `BRIEF_SYSTEM` only when the user has active goals, so an account with none
 * neither pays for the extra output nor sees its brief hashes change when this ships.
 */
const GOAL_FIT_SYSTEM = `
Also return "goal_fit": [{ "goal_id": string, "why": string }].
goal_fit — the user's active goals are listed with ids under "Active goals". Include ONLY goals this person genuinely bears on, judged from what you were given: their role, company, career, notes, discussions or open items. "why" is ONE sentence, second person, under 30 words, naming the concrete link ("Runs infra at Stripe, where you want an intro"). Use goal_id exactly as listed. An empty array is the right answer when nothing fits, and usually the common one — never stretch a weak or generic link to fill the list.`;

export type GoalFit = NonNullable<ContactBrief["goalFit"]>;

/**
 * The model's goal_fit reduced to what can be trusted: only goals that were actually in the
 * prompt (so it cannot cite a goal that does not exist, or someone else's), each once, with a
 * non-empty one-line reason. Anything else is dropped rather than repaired.
 */
export function sanitizeGoalFit(
  raw: { goal_id: string; why: string }[] | null | undefined,
  goals: readonly { id: string }[]
): GoalFit["items"] {
  const shown = new Set(goals.map((g) => g.id));
  const seen = new Set<string>();
  const items: GoalFit["items"] = [];
  for (const r of raw ?? []) {
    const goalId = r.goal_id.trim();
    const why = r.why.replace(/\s+/g, " ").trim().slice(0, 220);
    if (!shown.has(goalId) || seen.has(goalId) || !why) continue;
    seen.add(goalId);
    items.push({ goalId, why });
  }
  return items;
}

/**
 * Whether a stored fit predates a goal the user has since added. A goal deleted since is not
 * "out of date" — readers drop items whose goal is gone — and no goals means nothing to judge.
 */
export function goalFitOutOfDate(
  goals: readonly { id: string }[],
  goalFit: ContactBrief["goalFit"]
): boolean {
  if (goals.length === 0) return false;
  const judged = new Set(goalFit?.judged ?? []);
  return goals.some((g) => !judged.has(g.id));
}

const BRIEF_SYSTEM = `You write concise relationship memory for a personal networking CRM called Orbit.
Return strict JSON: { "summary": string, "standing": string, "next_step": string|null }
summary — 2–4 sentences as before (who, how met, what discussed).
standing — 2–3 sentences on WHERE THINGS STAND RIGHT NOW: the most recent thread, anything the user owes or is waiting on, and the natural next step. Present tense, second person, under 70 words, grounded only in what you were given. If nothing is open, say so plainly.
next_step — ONE imperative clause naming the single most useful thing to do next, 12 words or fewer, no trailing period. Prefer a named open commitment or opportunity over anything generic: "Ask Maya about the infra referral" beats "stay in touch". Null when nothing is open — do not invent one to fill the field.

Write 2–4 sentences for summary that cover:
1) who this person is (role/company when known),
2) how the user met them (context, date, details),
3) what they have talked about or the relationship substance so far.

Rules:
- Use only facts supported by the profile, the open items and the interactions. Do not invent.
- Open opportunities and open commitments are things this relationship already owes or offers. They are the strongest evidence for what to do next; name one rather than reaching for a generic gesture.
- Prefer concrete topics and context over generic praise.
- Write in second person about the relationship ("You met…", "You've talked about…").
- Keep summary under 90 words.`;

/**
 * What the model would be asked, hashed. Stored with the brief so a regeneration whose
 * inputs have not changed — an opportunity touched and put back, a capture that mentioned
 * this contact without saying anything new, a page view after a calendar sync — returns the
 * brief already on file instead of paying for the same answer again. The system prompt is
 * part of the hash, so editing it invalidates every brief; the model is not, so switching
 * models in Settings does not.
 */
export function briefInputHash(user: string, system: string = BRIEF_SYSTEM): string {
  return createHash("sha256").update(system).update("\0").update(user).digest("hex");
}

export type ContactBrief = typeof contactBriefs.$inferSelect;

export type RecentDiscussion = {
  interactionId: string;
  dateIso: string;
  line: string;
};
export const RECENT_DISCUSSIONS_LIMIT = 5;

function firstSentence(text: string) {
  const line = text.split(/\n/)[0]?.trim() || text.trim();
  const m = line.match(/^(.+?[.!?])(\s|$)/);
  const s = (m ? m[1] : line).trim();
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
}

export function buildRecentDiscussions(
  rows: {
    id: string;
    interactionDate: Date | string;
    interactionType: string;
    aiSummary: string | null;
    rawNotes: string | null;
  }[]
): RecentDiscussion[] {
  return [...rows]
    .sort(
      (a, b) =>
        new Date(b.interactionDate).getTime() -
        new Date(a.interactionDate).getTime()
    )
    .map((r) => {
      const text = (r.aiSummary || r.rawNotes || "").trim();
      if (!text) return null;
      return {
        interactionId: r.id,
        dateIso: isoDay(new Date(r.interactionDate)),
        line: firstSentence(text),
      };
    })
    .filter((x): x is RecentDiscussion => x !== null)
    .slice(0, RECENT_DISCUSSIONS_LIMIT);
}

/**
 * How often a brief is re-checked while the contact's latest interaction is still in the
 * future. See `isBriefStale`.
 */
const FUTURE_INTERACTION_RECHECK_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the contact page should regenerate this brief in the background.
 *
 * Stale when an interaction happened after the brief was written. The trap is the future:
 * calendar sync logs meetings up to 60 days AHEAD as interactions, and `last_interaction_at`
 * only ever widens, so a contact with an upcoming meeting had a `lastInteractionAt` no brief
 * could ever be newer than — and paid for a model call on every single page view until the
 * meeting date passed. A future date says nothing has happened yet, so the page only
 * re-checks such a brief daily; real edits regenerate it directly anyway, and an unchanged
 * regeneration costs no model call (`input_hash`).
 */
export function isBriefStale(
  brief: { generatedAt: Date | string } | null,
  lastInteractionAt: Date | string | null,
  now: Date = new Date()
) {
  if (!brief) return true;
  if (!lastInteractionAt) return false;
  const generated = new Date(brief.generatedAt).getTime();
  const last = new Date(lastInteractionAt).getTime();
  if (last > now.getTime()) return generated < now.getTime() - FUTURE_INTERACTION_RECHECK_MS;
  return generated < last;
}

/** What a Refresh on a person with nothing on file says, in place of a model call. */
export const NOTHING_TO_WRITE_FROM =
  "Nothing to write from yet — add how you met or log a note first";

/**
 * The brief's goal fits, each with its goal's text, for goals that are still active, in the
 * brief's order. A fit for a goal deleted since is dropped here, not by a regeneration.
 */
export function resolveGoalFits(
  goalFit: ContactBrief["goalFit"] | null | undefined,
  goals: { id: string; text: string }[]
): { goalId: string; goalText: string; why: string }[] {
  const goalById = new Map(goals.map((g) => [g.id, g.text]));
  return (goalFit?.items ?? []).flatMap((item) => {
    const goalText = goalById.get(item.goalId);
    return goalText ? [{ goalId: item.goalId, goalText, why: item.why }] : [];
  });
}

export async function getContactBrief(
  userId: string,
  contactId: string
): Promise<ContactBrief | null> {
  const db = await getDb();
  return (
    (await db.query.contactBriefs.findFirst({
      where: and(
        eq(contactBriefs.contactId, contactId),
        eq(contactBriefs.userId, userId)
      ),
    })) ?? null
  );
}

/**
 * Trim to a word boundary and mark the cut.
 *
 * A hard `slice` ended snippets mid-word: a real profile read "...to ping her after
 * their pl; ... she thinks most teams over-pro." — which looks like corrupted data
 * rather than an abridged note. This is the summary Orbit falls back to whenever the AI
 * provider is missing or failing, so it is exactly what is on screen if a key runs out
 * mid-demo. Falls back to a hard cut only when a single word is longer than the budget.
 */
function clip(text: string, max: number) {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  const body = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${body.replace(/[\s,;:.\u2013\u2014-]+$/, "")}\u2026`;
}

function buildDeterministicSummary(input: {
  fullName: string;
  preferredName?: string | null;
  title?: string | null;
  company?: string | null;
  metContext?: string | null;
  dateMet?: Date | string | null;
  howMet?: string | null;
  notes?: string | null;
  interactionSnippets: string[];
}) {
  const name = input.preferredName?.trim() || input.fullName;
  const roleBits = [input.title, input.company].filter(Boolean).join(" at ");
  const met = formatHowMetSummary({
    metContext: input.metContext,
    dateMet: input.dateMet,
    howMet: input.howMet,
  });

  const parts: string[] = [];
  parts.push(
    roleBits
      ? `${name} is ${roleBits}.`
      : `${name} is in your orbit.`
  );
  if (met) {
    // `formatHowMetSummary` joins context, date and details with "·" for the profile
    // card's label. Dropping that into prose produced "You met through Jul 3, 2026 ·
    // AWS Summit — hallway track…", so it is introduced as a label here too.
    parts.push(`How you met: ${met}.`);
  } else if (metContextLabel(input.metContext)) {
    parts.push(`You connected via ${metContextLabel(input.metContext)}.`);
  }
  if (input.notes?.trim()) {
    parts.push(clip(input.notes, 280));
  }
  if (input.interactionSnippets.length > 0) {
    const covered = input.interactionSnippets.slice(0, 3).join("; ");
    // No trailing period when the last snippet was clipped — "over-pro….' reads worse
    // than either mark on its own.
    parts.push(
      `Recent conversations covered: ${covered}${covered.endsWith("\u2026") ? "" : "."}`
    );
  }
  return clip(parts.join(" "), 1200);
}

/**
 * Builds (or rebuilds) a person-level AI brief covering who they are, how you met,
 * what you've talked about, and where things currently stand. Persists to
 * `contacts.ai_summary` (the narrative summary) and `contact_briefs` (summary +
 * standing + deterministic recent discussions).
 *
 * Nothing read out of email goes in (`mailAbout`), because an assistant the person connects may
 * read the result. It is marked `mail_free` to say so. The recent discussions still list mail: the
 * app shows them, and an assistant is given each only if its conversation may be shared.
 */
export async function generateAndStoreContactBrief(
  userId: string,
  contactId: string,
  options?: {
    force?: boolean;
    engines?: Engines;
    /**
     * False for a caller already metered by its own bucket (the Knowledge page's refresh,
     * a capture). Everything else spends the `brief` bucket when the model is asked (M-07).
     */
    meter?: boolean;
  }
): Promise<{ summary: string | null; standing: string | null; nextStep?: string | null; aiError: string | null } | null> {
  const db = await getDb();
  // Projected to exactly what the prompt, the deterministic fallback and the stored brief
  // read. Unprojected, the contact brought its inline avatar and every enrichment column,
  // and the tag join its whole tag rows, to a function that reads names and a few fields.
  const stored = await db.query.contacts.findFirst({
    where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
    columns: {
      source: true,
      fieldSources: true,
      fullName: true,
      preferredName: true,
      title: true,
      company: true,
      location: true,
      industry: true,
      metContext: true,
      dateMet: true,
      howMet: true,
      notes: true,
      keyFacts: true,
      aiSummary: true,
    },
    with: {
      contactTags: { columns: { tagId: true }, with: { tag: { columns: { name: true } } } },
    },
  });
  if (!stored) return null;
  const accountMail = askMail(userId);
  const [mail, [notes]] = await Promise.all([mailAbout(userId, [contactId], accountMail), withoutFindReasons(userId, [stored.notes], accountMail)]);
  const contact = { ...sharedFields(stored), notes };
  const hasMail = mail.people.has(contactId);

  // The conversation digest stands in for the raw message threads it already covers.
  const digest = await db.query.relationshipDigests.findFirst({
    where: and(eq(relationshipDigests.contactId, contactId), eq(relationshipDigests.userId, userId)),
  });
  const hasDigest = Boolean(digest?.summary || digest?.whatTheyDo);

  const recentColumns = {
    id: true,
    interactionDate: true,
    interactionType: true,
    source: true,
    direction: true,
    externalId: true,
    aiSummary: true,
    rawNotes: true,
  } as const;
  const readInteractions = async () => {
    // Drives the stored recent discussions and the basis interaction. Only what has happened:
    // calendar sync logs meetings up to 60 days ahead, and those would fill all 20.
    const recent = await db.query.interactions.findMany({
      where: and(eq(interactions.userId, userId), eq(interactions.contactId, contactId), hasHappened()),
      columns: recentColumns,
      orderBy: [desc(interactions.interactionDate)],
      limit: 20,
    });
    // The prompt's transcript only: mail is left out, and with a digest raw chat messages are too.
    // Excluded in SQL, not after the limit, so dozens of messages cannot push a meeting out of the
    // newest 20. coalesce keeps NULL-source rows (NOT over NULL would drop them).
    const forPrompt = hasDigest || mail.notMail
      ? await db.query.interactions.findMany({
          where: and(
            eq(interactions.userId, userId),
            eq(interactions.contactId, contactId),
            hasHappened(),
            mail.notMail,
            hasDigest
              ? sql`NOT (${interactions.interactionType} = 'linkedin_message' OR (${interactions.interactionType} = 'message' AND coalesce(${interactions.source}, '') IN ('whatsapp', 'imessage')))`
              : undefined
          ),
          columns: recentColumns,
          orderBy: [desc(interactions.interactionDate)],
          limit: 20,
        })
      : recent;
    // The next one on the calendar, told to the model as booked: it is often the next step.
    const next = await db.query.interactions.findFirst({
      where: and(eq(interactions.userId, userId), eq(interactions.contactId, contactId), not(hasHappened()), mail.notMail),
      columns: recentColumns,
      orderBy: [asc(interactions.interactionDate)],
    });
    // Asked of the rows themselves as well: one can arrive after `mailAbout` has read.
    return { recent, promptInteractions: forPrompt.filter((i) => !mail.isMail(i)), booked: next && !mail.isMail(next) ? next : undefined };
  };
  const { recent, promptInteractions, booked } = await readInteractions();

  // What the brief could never see before: the things this relationship actually owes.
  // Loaded in parallel and each guarded, because a brief that fails because one side query
  // failed is strictly worse than a brief written without that side.
  const [openOpportunities, pendingReminders, openItems, careerLines, moveLines, goals] = await Promise.all([
    db
      .select({
        id: contactOpportunities.id,
        kind: contactOpportunities.kind,
        label: contactOpportunities.label,
        dueDate: contactOpportunities.dueDate,
        sourceExcerpt: contactOpportunities.sourceExcerpt,
      })
      .from(contactOpportunities)
      .where(
        and(
          eq(contactOpportunities.userId, userId),
          eq(contactOpportunities.contactId, contactId),
          inArray(contactOpportunities.status, [...OPEN_OPPORTUNITY_STATUSES]),
          mail.heldOpportunities.size ? notInArray(contactOpportunities.id, [...mail.heldOpportunities]) : undefined
        )
      )
      .orderBy(asc(contactOpportunities.dueDate))
      .limit(OPEN_ITEM_LIMIT)
      // One can be saved from an email's card after `mailAbout` has read.
      .then((rows) => rows.filter((o) => mail.clearOpportunities.has(o.id)))
      .catch(() => []),
    db
      .select({ title: reminders.title, dueDate: reminders.dueDate })
      .from(reminders)
      .where(
        and(
          eq(reminders.userId, userId),
          eq(reminders.contactId, contactId),
          eq(reminders.status, "pending"),
          not(mailReminderSql)
        )
      )
      .orderBy(asc(reminders.dueDate))
      .limit(OPEN_ITEM_LIMIT)
      .catch(() => []),
    listOpenActionItems(userId, contactId)
      .then(async (items) => {
        const from = await conversationsOf(userId, items.map((i) => i.interactionId));
        const clear = new Set(from.filter((c) => !mail.isMail(c)).map((c) => c.id));
        return items.filter((i) => clear.has(i.interactionId));
      })
      .catch(() => []),
    // The one-line work history ("Stripe, ex-Google · MIT") stored from LinkedIn, so the
    // brief can place someone by their career, not only by their current title.
    getCareerLines(userId, [contactId]).catch(() => new Map<string, string>()),
    // The job they left can be a detail read out of mail, and the move doesn't say.
    getRecentMoveLines(userId, [contactId], undefined, hasMail ? sharedJobMove : undefined).catch(() => new Map<string, string>()),
    // Newest first, bounded: what the fit is judged against. A failed read costs the goal
    // fit, not the brief.
    listActiveGoalsForUser(userId, { limit: GOAL_FIT_GOAL_LIMIT }).catch(() => []),
  ]);
  const career = careerLines.get(contactId) ?? null;
  const moves = moveLines.get(contactId) ?? null;

  const opportunityLines = openOpportunities.map((o) =>
    [
      `- [${opportunityKindLabel(o.kind)}] ${o.label}`,
      o.dueDate ? ` — due ${isoDay(new Date(o.dueDate))}` : "",
      o.sourceExcerpt ? ` — "${o.sourceExcerpt.slice(0, 160)}"` : "",
    ].join("")
  );
  const commitmentLines = [
    ...pendingReminders.map(
      (r) => `- ${r.dueDate ? `${isoDay(new Date(r.dueDate))} · ` : ""}${r.title}`
    ),
    ...openItems.slice(0, OPEN_ITEM_LIMIT).map((i) => `- ${i.text}`),
  ];

  const BOOKED = " · booked, has not happened yet";
  const interactionSnippets = [...(booked ? [booked] : []), ...promptInteractions]
    .map((i) => {
      const words = hasMail && i.interactionType === DERIVED_ORBIT_TYPE ? sharedSummary(i) : i.aiSummary || i.rawNotes;
      const text = (words || "").trim();
      if (!text) return null;
      const when = i.interactionDate
        ? new Date(i.interactionDate).toISOString().slice(0, 10)
        : "?";
      return `[${when} · ${i.interactionType}${i === booked ? BOOKED : ""}] ${text.slice(0, 400)}`;
    })
    .filter(Boolean) as string[];

  const hasSignal =
    Boolean(contact.howMet?.trim()) ||
    Boolean(contact.metContext) ||
    Boolean(contact.notes?.trim()) ||
    Boolean(contact.title || contact.company || career) ||
    Boolean(contact.keyFacts?.length) ||
    hasDigest ||
    interactionSnippets.length > 0;

  // A name and nothing else: the model could only restate the empty profile, so it is not
  // asked, not even by a Refresh click (KNOW-10). The click is told what would help instead.
  if (!hasSignal) {
    return {
      summary: contact.aiSummary,
      standing: null,
      aiError: options?.force ? NOTHING_TO_WRITE_FROM : null,
    };
  }

  const profileBlock = [
    `Name: ${contact.fullName}`,
    contact.preferredName ? `Preferred name: ${contact.preferredName}` : null,
    contact.title ? `Role: ${contact.title}` : null,
    contact.company ? `Company: ${contact.company}` : null,
    career ? `Career: ${career}` : null,
    moves ? `Recent moves: ${moves}` : null,
    contact.location ? `Location: ${contact.location}` : null,
    contact.industry ? `Industry: ${contact.industry}` : null,
    formatHowMetSummary({
      metContext: contact.metContext,
      dateMet: contact.dateMet,
      howMet: contact.howMet,
    })
      ? `How you met: ${formatHowMetSummary({
          metContext: contact.metContext,
          dateMet: contact.dateMet,
          howMet: contact.howMet,
        })}`
      : null,
    contact.notes?.trim() ? `Notes: ${contact.notes.trim().slice(0, 800)}` : null,
    contact.contactTags?.length
      ? `Tags: ${contact.contactTags.map((ct) => ct.tag.name).join(", ")}`
      : null,
    contact.keyFacts?.length
      ? `Key facts: ${contact.keyFacts.join("; ")}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  const transcript =
    interactionSnippets.length > 0
      ? interactionSnippets.join("\n").slice(0, 12_000)
      : "(no interactions logged yet)";

  const userPrompt = [
    `Profile:\n${profileBlock}`,
    opportunityLines.length ? `Open opportunities:\n${opportunityLines.join("\n")}` : null,
    commitmentLines.length ? `Open commitments:\n${commitmentLines.join("\n")}` : null,
    hasDigest
      ? [
          "Conversation digest:",
          digest!.whatTheyDo ? `What they do: ${digest!.whatTheyDo}` : null,
          digest!.workingOn ? `Working on: ${digest!.workingOn}` : null,
          digest!.summary ? `Summary: ${digest!.summary}` : null,
          digest!.topics.length ? `Topics: ${digest!.topics.map((t) => t.label).join(", ")}` : null,
          digest!.openThreads.length ? `Open threads: ${digest!.openThreads.map((t) => t.text).join("; ")}` : null,
        ]
          .filter(Boolean)
          .join("\n")
      : null,
    goals.length
      ? `Active goals (id — goal):\n${goals.map((g) => `- ${g.id} — ${g.text}`).join("\n")}`
      : null,
    `Interactions (newest first):\n${transcript}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const system = goals.length ? BRIEF_SYSTEM + GOAL_FIT_SYSTEM : BRIEF_SYSTEM;
  const inputHash = briefInputHash(userPrompt, system);

  if (!options?.force) {
    const written = await getContactBrief(userId, contactId);
    // One that may hold mail is written again. Its hash can't clear it: the gate below keeps an
    // old text under a new hash.
    const mayHoldMail = written !== null && written.mailFree !== 1 && (await descriptionsHeldBack(userId, [contactId], accountMail, async () => mail)).has(contactId);
    const onFile = mayHoldMail ? null : written;
    if (onFile?.inputHash === inputHash) {
      // Same question, same answer: mark it current so the page stops asking, and skip the
      // model entirely. The question had no mail in it, so the answer is marked as well.
      await db
        .update(contactBriefs)
        .set({ generatedAt: new Date(), mailFree: 1 })
        .where(and(eq(contactBriefs.contactId, contactId), eq(contactBriefs.userId, userId)));
      return { summary: contact.aiSummary, standing: onFile.standing, nextStep: onFile.nextStep, aiError: null };
    }
    // The input changed — a tag, a logged call, an edited note — but a changed input is not
    // the same as a changed relationship, and rewriting the brief to say what it already
    // says costs a full-model call. With a decision model, a confident "nothing new here"
    // keeps the brief on file and marks it current against the new input. Without one, or
    // on any less certain answer, it regenerates exactly as it always has. `force` (the
    // Regenerate button) never reaches this. The text stays, so `mail_free` does too.
    // A goal added since the fit was judged is new information the gate cannot see: the
    // brief text itself may be unchanged while the person now bears on a new goal.
    const goalsUnjudged = goalFitOutOfDate(goals, onFile?.goalFit ?? null);
    if (onFile && contact.aiSummary && !goalsUnjudged) {
      const engines = options?.engines ?? (await openEngines(userId));
      const skip = await gateSkips(engines, "brief", {
        current_brief: [contact.aiSummary, onFile.standing, onFile.nextStep].filter(Boolean).join(" "),
        new_input: gateText(userPrompt),
      });
      if (skip) {
        await db
          .update(contactBriefs)
          .set({ generatedAt: new Date(), inputHash })
          .where(and(eq(contactBriefs.contactId, contactId), eq(contactBriefs.userId, userId)));
        return { summary: contact.aiSummary, standing: onFile.standing, nextStep: onFile.nextStep, aiError: null };
      }
    }
  }

  let summary: string | null = null;
  let standing: string | null = null;
  let nextStep: string | null = null;
  let model: string | null = null;
  let aiError: string | null = null;
  let goalFit: GoalFit | null = null;

  try {
    // Charged only here, where the model is about to be asked: the hash match and the gate
    // above are free. Past the limit this lands in the catch below like a refused key — the
    // model-written brief on file is kept, or the plain-language one is written.
    if (options?.meter !== false) await consumeBucket("brief", userId, RATE_LIMITS.brief);
    // The account is opened once and handed to the call. This used to mint a second grant just to
    // read the model name (`getAiConfig`): on Orbit's key that placed a credit hold nothing ever
    // settled, so each brief reserved its estimate twice for ten minutes, and near an empty
    // balance the stray hold could get the real call refused.
    const access = await resolveAiAccess(userId);
    const planned = chooseCompletionKey(access.facts());
    const content = await completeJson(userId, {
      operation: "contact.brief",
      access,
      temperature: 0.3,
      // Fenced for the model only: `inputHash` and the skip gate stay on the plain input, so
      // adding the fence did not make every brief on file look stale.
      user: fenceUntrusted("RECORDS", userPrompt),
      // Today, so "three weeks ago" and "this Thursday" in the brief are right on the day it is written.
      system: `${promptNow(await viewerTimeZone(userId), new Date(), { time: false })}\n${system}`,
    });
    const parsed = contactBriefSchema.parse(JSON.parse(content));
    summary = parsed.summary.trim();
    standing = parsed.standing;
    nextStep = parsed.next_step;
    // contact.brief is on the user tier, so the model that ran is the one the gate chose.
    model = planned.ok ? planned.model : access.selectedModel;
    // Null, not empty, when there were no goals to judge: nothing was looked at.
    goalFit = goals.length
      ? { judged: goals.map((g) => g.id), items: sanitizeGoalFit(parsed.goal_fit, goals) }
      : null;
  } catch (err) {
    if (isAiAccessError(err) || isRateLimitedError(err)) aiError = err.message;
    // The deterministic summary is a fine fallback, but a brief that silently never uses
    // the model is a fault worth seeing — unless the cause is the person's own key setup.
    reportUnlessQuiet(err, { where: "job.contact-brief", userId, extra: { contactId } });
    // A failed or refused refresh never replaces a brief the model wrote (`model` is set
    // only on those) with template text. Nothing is touched, `generatedAt` included: a stale
    // brief stays stale, so it is retried on the next open — once per open, not in a loop.
    const onFile = await getContactBrief(userId, contactId).catch(() => null);
    if (onFile?.model && contact.aiSummary?.trim()) {
      return { summary: contact.aiSummary, standing: onFile.standing, nextStep: onFile.nextStep, aiError };
    }
    summary = buildDeterministicSummary({
      fullName: contact.fullName,
      preferredName: contact.preferredName,
      title: contact.title,
      company: contact.company,
      metContext: contact.metContext,
      dateMet: contact.dateMet,
      howMet: contact.howMet,
      notes: contact.notes,
      interactionSnippets: interactionSnippets.filter((s) => !s.includes(BOOKED)).map((s) =>
        clip(s.replace(/^\[[^\]]+\]\s*/, ""), 120)
      ),
    });
    standing = summary;
    // The no-API-key path still answers "what now" — this is what is on screen when a key
    // runs out mid-demo, and a catch-up card that cannot name a next step is the thing this
    // whole change exists to fix.
    nextStep = deterministicNextStep(opportunityLines, commitmentLines);
    model = null;
    goalFit = null;
  }

  if (!summary?.trim()) return { summary: contact.aiSummary, standing: null, aiError };

  // A note logged and then undone (or edited) while the model was writing: this brief was
  // written from notes that no longer stand, and the write that changed them queued its own
  // refresh. Storing it anyway let whichever run finished last win, so an undone note could
  // stay in the summary. The later run owns the brief; this one steps aside.
  // ponytail: covers the interaction rows only; a tag or reminder changed mid-run still races,
  // and the page's stale-hash check repairs those on the next open.
  if (JSON.stringify(await readInteractions()) !== JSON.stringify({ recent, promptInteractions, booked })) {
    return { summary: contact.aiSummary, standing: null, aiError };
  }

  await db
    .update(contacts)
    .set({
      aiSummary: summary.trim(),
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));

  const recentRows = recent.map((i) => ({
    id: i.id,
    interactionDate: i.interactionDate,
    interactionType: i.interactionType,
    aiSummary: i.aiSummary,
    rawNotes: i.rawNotes,
  }));
  const recentDiscussions = buildRecentDiscussions(recentRows);
  const generatedAt = new Date();
  const basisInteractionId = recent[0]?.id ?? null;
  // Only a brief the model wrote is keyed by its inputs. The deterministic fallback (no key,
  // or the call failed) must be replaced as soon as a model can run, so it is never "current".
  const briefHash = model ? inputHash : null;
  await db
    .insert(contactBriefs)
    .values({
      contactId,
      userId,
      standing,
      recentDiscussions,
      nextStep,
      generatedAt,
      basisInteractionId,
      model,
      inputHash: briefHash,
      goalFit,
      mailFree: 1,
    })
    .onConflictDoUpdate({
      target: contactBriefs.contactId,
      set: {
        standing,
        recentDiscussions,
        nextStep,
        generatedAt,
        basisInteractionId,
        model,
        inputHash: briefHash,
        goalFit,
        mailFree: 1,
      },
    });

  await rebuildContactEmbedding(userId, contactId).catch((err) => {
    reportUnlessQuiet(err, { where: "job.contact-brief.embedding", userId, extra: { contactId } });
    return null;
  });

  return { summary: summary.trim(), standing, nextStep, aiError };
}

/**
 * The next step when there is no model: the earliest dated commitment, else the first open
 * opportunity, else nothing.
 *
 * Deliberately not a sentence template — the lines already read as imperatives, and dressing
 * them up ("You should consider...") makes the fallback look like a worse model rather than
 * an honest absence of one.
 */
function deterministicNextStep(
  opportunityLines: readonly string[],
  commitmentLines: readonly string[]
): string | null {
  const first = commitmentLines[0] ?? opportunityLines[0] ?? null;
  if (!first) return null;
  return first.replace(/^-\s*/, "").replace(/\s+—\s+".*$/, "").trim().slice(0, 160) || null;
}
