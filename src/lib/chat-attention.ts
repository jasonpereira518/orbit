import { and, desc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { aiSuggestions, contacts } from "@/db/schema";
import { CONTEXT_CODES as RADAR_CONTEXT_CODES } from "@/lib/radar/score";
import { listPendingRecommendations } from "@/lib/radar/store";
import { reportAndContinue } from "@/lib/report-error";
import { withShownLastTouch } from "@/lib/shown-last-touch";

/**
 * The "who needs attention" half of chat grounding.
 *
 * "Who should I reconnect with this week?" is one of Orbit's own suggested questions and
 * the product's core claim — but semantic retrieval answers it with whichever contacts
 * happen to be near the query vector, which for that phrasing is nobody in particular.
 * The honest-but-useless reply ("I don't have enough details…") lands while the dashboard
 * two clicks away is showing eight overdue follow-ups.
 *
 * So the same two facts the dashboard renders are handed to the model directly: contacts
 * whose follow-up date has passed, and the standing outreach queue. Both are reads of
 * rows the product already computed — nothing here is inferred.
 */
export type AttentionBrief = {
  overdue: Array<{
    id: string;
    name: string;
    title: string | null;
    company: string | null;
    daysOverdue: number;
    daysSinceTouch: number | null;
    hasLoggedInteraction: boolean;
  }>;
  suggestions: Array<{
    id: string;
    name: string;
    title: string | null;
    company: string | null;
    /** e.g. "Gone quiet — last touch 105 days ago". Written by the suggestion builder. */
    reason: string;
  }>;
};

const OVERDUE_CAP = 12;
const SUGGESTION_CAP = 12;
const DAY_MS = 86_400_000;

// The predicate lives in `@/lib/chat-attention-match`, a leaf with no database reach: the
// composer's suggestion rules use it to drop questions that would trip this brief, and they
// run in a client bundle that must never pull `@/db` in behind it. Re-exported so callers
// that already have the brief in hand need not know that.
export { ATTENTION_PATTERNS, isAttentionQuestion } from "@/lib/chat-attention-match";

/** How many overdue people the one-line summary names before it stops counting out loud. */
const LITE_NAME_CAP = 5;

/**
 * The overdue queue as a single line, computed for EVERY question.
 *
 * `isAttentionQuestion` is a substring list, and a narrow one on purpose — the full brief
 * carries an instruction to name those people and not plead ignorance, which would hijack
 * "who do I know at Google?" if it fired on everything. But a narrow list has a cliff:
 * "anyone slipping through the cracks?" uses none of its phrases, so the model was told
 * nothing and answered that it had nothing, with eight overdue follow-ups sitting one query
 * away.
 *
 * This is the other side of that trade — one factual line, no instruction to act on it. It
 * costs one indexed read on a column the dashboard reads anyway, and it means the answer can
 * never be "I don't know" about a fact the product already computed.
 */
export async function renderAttentionLite(userId: string): Promise<string | null> {
  const db = await getDb();
  const now = new Date();
  const rows = await db.query.contacts.findMany({
    where: and(
      eq(contacts.userId, userId),
      isNotNull(contacts.nextFollowUpAt),
      lte(contacts.nextFollowUpAt, now)
    ),
    columns: { id: true, fullName: true, preferredName: true, nextFollowUpAt: true },
    orderBy: (c, { asc }) => [asc(c.nextFollowUpAt)],
    limit: OVERDUE_CAP,
  });

  if (!rows.length) return "No follow-up is overdue right now.";

  const nowMs = now.getTime();
  const named = rows.slice(0, LITE_NAME_CAP).map((c) => {
    const days = daysBetween(c.nextFollowUpAt, nowMs) ?? 0;
    return `${c.preferredName || c.fullName} (${days}d)`;
  });
  const more = rows.length > named.length ? `, +${rows.length - named.length} more` : "";
  const total = rows.length === OVERDUE_CAP ? `${OVERDUE_CAP}+` : String(rows.length);
  return `${total} follow-up${rows.length === 1 ? " is" : "s are"} overdue: ${named.join(", ")}${more}.`;
}

function daysBetween(from: Date | string | null, now: number) {
  if (!from) return null;
  const t = new Date(from).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((now - t) / DAY_MS));
}

export async function getAttentionBrief(
  userId: string,
  interactedIds?: Set<string>,
  /** Lead with Radar's list. Only for a viewer who can open Radar (`isSurfaceLive`). */
  opts: { radar?: boolean } = {}
): Promise<AttentionBrief> {
  const db = await getDb();
  const now = new Date();
  const nowMs = now.getTime();

  const [overdueRows, suggestionRows, radarRows] = await Promise.all([
    db.query.contacts.findMany({
      where: and(
        eq(contacts.userId, userId),
        isNotNull(contacts.nextFollowUpAt),
        lte(contacts.nextFollowUpAt, now)
      ),
      columns: {
        id: true,
        fullName: true,
        preferredName: true,
        title: true,
        company: true,
        nextFollowUpAt: true,
        lastInteractionAt: true,
      },
      orderBy: (c, { asc }) => [asc(c.nextFollowUpAt)],
      limit: OVERDUE_CAP,
    }),
    db.query.aiSuggestions.findMany({
      where: and(
        eq(aiSuggestions.userId, userId),
        eq(aiSuggestions.status, "pending")
      ),
      orderBy: [desc(aiSuggestions.confidenceScore)],
      limit: SUGGESTION_CAP,
    }),
    // Radar's live list, already joined to its contacts. Empty for anyone Radar has never
    // run for, so their brief is exactly what it was.
    opts.radar ? listPendingRecommendations(userId, SUGGESTION_CAP).catch(reportAndContinue({ where: "chat.context.radar", userId }, [])) : [],
  ]);

  const suggestionContactIds = suggestionRows
    .map((s) => s.relatedContactIds?.[0])
    .filter((id): id is string => Boolean(id));

  const suggestionContacts = suggestionContactIds.length
    ? await db.query.contacts.findMany({
        where: and(
          eq(contacts.userId, userId),
          inArray(contacts.id, suggestionContactIds)
        ),
        columns: {
          id: true,
          fullName: true,
          preferredName: true,
          title: true,
          company: true,
        },
      })
    : [];
  const byId = new Map(suggestionContacts.map((c) => [c.id, c]));

  // A contact already listed as overdue does not need a second entry as a suggestion —
  // the dashboard applies the same de-duplication.
  const overdueIds = new Set(overdueRows.map((c) => c.id));
  const radarContactIds = new Set(radarRows.map((r) => r.contactId));

  return {
    overdue: (await withShownLastTouch(userId, overdueRows)).map((c) => ({
      id: c.id,
      name: c.preferredName || c.fullName,
      title: c.title,
      company: c.company,
      daysOverdue: daysBetween(c.nextFollowUpAt, nowMs) ?? 0,
      daysSinceTouch: daysBetween(c.lastInteractionAt, nowMs),
      // Without this the model would report an import stamp as a conversation.
      hasLoggedInteraction: interactedIds ? interactedIds.has(c.id) : false,
    })),
    // Radar first: it is the same list the /radar page and the dashboard show, with its
    // own reasons. The legacy queue fills in for anyone Radar does not cover.
    suggestions: [
      ...radarRows
        .filter((r) => !overdueIds.has(r.contactId))
        .map((r) => ({
          id: r.contactId,
          name: r.contactName,
          title: r.title,
          company: r.company,
          reason: r.reasons
            .filter((reason) => reason.points > 0 && !RADAR_CONTEXT_CODES.has(reason.code))
            .slice(0, 2)
            .map((reason) => reason.label)
            .join("; "),
        })),
      ...suggestionRows.flatMap((s) => {
        const contactId = s.relatedContactIds?.[0];
        const contact = contactId ? byId.get(contactId) : null;
        if (!contact || overdueIds.has(contact.id) || radarContactIds.has(contact.id)) return [];
        return [
          {
            id: contact.id,
            name: contact.preferredName || contact.fullName,
            title: contact.title,
            company: contact.company,
            reason: (s.description || s.title || "").trim(),
          },
        ];
      }),
    ].slice(0, SUGGESTION_CAP),
  };
}
