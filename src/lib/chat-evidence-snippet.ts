/**
 * The database half of a `[eN]` citation. `pinCitations` runs once, when an answer is saved, and
 * records where the words it used sit in each source. `getEvidenceSnippet` (the server action in
 * `src/actions/chat.ts`) opens them again, through the same field names (`interactionParts` and
 * the two beside it). It hands an email event to `loadEmailEventSnippet`, which is separate so
 * the smoke can drive it without a session.
 *
 * No words of a source are ever stored with the answer, only its id, positions and fingerprints
 * (`@/lib/chat-passages`), so a chip always reads what the record says now: a deleted one reads
 * as removed.
 *
 * ## An email event is only shown while the feature is on
 *
 * Switching Email insights off removes the mail from chat search, and a citation in an older
 * answer must not keep showing it. The read joins the account's opt-in, and a dismissed event
 * or one of kind `other` reads as removed, exactly as search treats them.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { contacts, interactions, meetingSessions, meetingTranscriptSegments } from "@/db/schema";
import { claimsFor, type EvidenceSource, type ShownText } from "@/lib/chat-evidence";
import { pinPassages, type SourceParts } from "@/lib/chat-passages";
import { reportError } from "@/lib/report-error";

const SNIPPET_CHARS = 600;

export type EmailEventSnippet =
  | { found: false }
  | {
      found: true;
      kind: "email_event";
      contactId: string | null;
      contactName: string | null;
      date: string;
      /** The model's one-line summary of the email. */
      snippet: string;
      /** The short quote copied from the mail as evidence, or null. */
      quote: string | null;
    };

const LINE = "line:";

/** The fields of a note that a citation can point into. */
export const interactionParts = (row: { rawNotes: string | null; aiSummary: string | null }): SourceParts => ({
  notes: row.rawNotes,
  summary: row.aiSummary,
});

export const contactParts = (row: { aiSummary: string | null; notes: string | null; keyFacts: string[] | null }): SourceParts => ({
  summary: row.aiSummary,
  notes: row.notes,
  // On lines of their own, so each stands or falls by itself; flattened, it is what was shown.
  facts: (row.keyFacts ?? []).join(";\n"),
});

export function meetingParts(summary: string | null | undefined, lines: readonly { startMs: number; text: string }[]): SourceParts {
  const parts: Record<string, string> = {};
  for (const { startMs, text } of lines) {
    const part = `${LINE}${startMs}`;
    parts[part] = parts[part] ? `${parts[part]} ${text}` : text;
  }
  return { ...parts, summary };
}

/** The transcript lines a meeting's citation needs: the pinned ones, or the one older answers kept. */
export function citedLines(source: Extract<EvidenceSource, { kind: "meeting" }>): number[] {
  const pinned = (source.passages ?? []).filter((p) => p.part.startsWith(LINE)).map((p) => Number(p.part.slice(LINE.length)));
  return source.passages ? pinned : source.startMs === null ? [] : [source.startMs];
}

/** Transcript lines by when they were said, in the order they were said. */
export async function loadMeetingLines(userId: string, sessionIds: string[], startMs: number[]) {
  if (!sessionIds.length || !startMs.length) return [];
  const db = await getDb();
  return db.query.meetingTranscriptSegments.findMany({
    where: and(
      eq(meetingTranscriptSegments.userId, userId),
      inArray(meetingTranscriptSegments.sessionId, sessionIds),
      inArray(meetingTranscriptSegments.startMs, startMs)
    ),
    columns: { sessionId: true, startMs: true, text: true },
    orderBy: [asc(meetingTranscriptSegments.seq)],
  });
}

/**
 * The cited sources, each with the place of the words it was shown (`shown`, from the prompt).
 *
 * One read per kind, for cited sources only. It never fails the answer: a source that cannot be
 * read, or whose words are not found in it, keeps its citation without a passage and opens the
 * way it did before passages existed. An email event needs none: its chip shows the whole record.
 */
export async function pinCitations(
  userId: string,
  answer: string,
  evidence: Record<string, EvidenceSource>,
  shown: Record<string, readonly ShownText[]>
): Promise<Record<string, EvidenceSource>> {
  try {
    const sources = Object.entries(evidence)
      .filter(([id]) => shown[id]?.length)
      .map(([, source]) => source);
    const noteIds = sources.flatMap((s) => (s.kind === "interaction" ? [s.sourceId] : []));
    const contactIds = sources.flatMap((s) => (s.kind === "contact" ? [s.contactId] : []));
    const meetingIds = sources.flatMap((s) => (s.kind === "meeting" ? [s.sourceId] : []));
    const lineTimes = Object.values(shown).flatMap((cuts) => cuts.flatMap((cut) => (cut.startMs == null ? [] : [cut.startMs])));
    const db = await getDb();
    const [notes, people, meetings, lines] = await Promise.all([
      noteIds.length
        ? db.query.interactions.findMany({
            where: and(eq(interactions.userId, userId), inArray(interactions.id, noteIds)),
            columns: { id: true, rawNotes: true, aiSummary: true },
          })
        : [],
      contactIds.length
        ? db.query.contacts.findMany({
            where: and(eq(contacts.userId, userId), inArray(contacts.id, contactIds)),
            columns: { id: true, aiSummary: true, notes: true, keyFacts: true },
          })
        : [],
      meetingIds.length
        ? db.query.meetingSessions.findMany({
            where: and(eq(meetingSessions.userId, userId), inArray(meetingSessions.id, meetingIds)),
            columns: { id: true, digest: true },
          })
        : [],
      loadMeetingLines(userId, meetingIds, [...new Set(lineTimes)]),
    ]);
    const parts = new Map<string, SourceParts>([
      ...notes.map((row) => [`interaction:${row.id}`, interactionParts(row)] as const),
      ...people.map((row) => [`contact:${row.id}`, contactParts(row)] as const),
      ...meetings.map(
        (row) => [`meeting:${row.id}`, meetingParts(row.digest?.summary, lines.filter((l) => l.sessionId === row.id))] as const
      ),
    ]);
    return Object.fromEntries(
      Object.entries(evidence).map(([id, source]) => {
        if (source.kind === "email_event") return [id, source];
        const text = parts.get(`${source.kind}:${source.kind === "contact" ? source.contactId : source.sourceId}`);
        const passages = text ? pinPassages(text, (shown[id] ?? []).map((cut) => cut.text), claimsFor(answer, id)) : [];
        return [id, passages.length ? { ...source, passages } : source];
      })
    );
  } catch (err) {
    reportError(err, { where: "chat.citations.pin", userId, level: "warning" });
    return evidence;
  }
}

type EmailEventRow = { summary: string; evidence_quote: string; occurred_at: string | Date; contact_id: string | null };

export async function loadEmailEventSnippet(
  userId: string,
  source: Extract<EvidenceSource, { kind: "email_event" }>
): Promise<EmailEventSnippet> {
  const db = await getDb();
  let row: EmailEventRow | undefined;
  try {
    [row] = rowsOf<EmailEventRow>(
      await db.execute(sql`
        select e.summary, e.evidence_quote, e.occurred_at,
               (select m.contact_id
                  from memory_chunks m
                 where m.user_id = ${userId} and m.source_kind = 'email_event' and m.source_id = e.id
                 order by m.chunk_index
                 limit 1) as contact_id
          from email_events e
          join user_settings s on s.user_id = e.user_id and s.email_intel_enabled = 1
         where e.id = ${source.sourceId}::uuid
           and e.user_id = ${userId}
           and e.dismissed_at is null
           and e.kind <> 'other'
      `)
    );
  } catch {
    // A stored id that is not a uuid cannot be a live event.
    return { found: false };
  }
  if (!row) return { found: false };
  const contact = row.contact_id
    ? await db.query.contacts.findFirst({
        where: and(eq(contacts.id, row.contact_id), eq(contacts.userId, userId)),
        columns: { id: true, fullName: true, preferredName: true },
      })
    : undefined;
  return {
    found: true,
    kind: "email_event",
    contactId: contact?.id ?? null,
    contactName: contact ? contact.preferredName || contact.fullName : null,
    date: new Date(row.occurred_at).toISOString().slice(0, 10),
    snippet: row.summary.trim().slice(0, SNIPPET_CHARS),
    quote: row.evidence_quote.trim() ? row.evidence_quote.trim().slice(0, 240) : null,
  };
}
