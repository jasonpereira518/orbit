/**
 * The optional AI line on a Radar card: one sentence of why, and one opening line.
 *
 * It is NOT the recommender. `scoreContactKinds` already chose the row, from facts, with
 * reasons a person can read, and the feature is whole without this. The model is asked to
 * say it in a sentence, which cannot reshuffle anything (the `src/lib/events/explain.ts`
 * principle, which this follows with the guards that file lacks: a fenced prompt, a schema
 * on the reply, and the output guard on anything stored).
 *
 * Runs only on the account's own key. Without one, nothing is written and the card says
 * how to add one; the deterministic reasons are the product.
 */
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, rowsOf } from "@/db";
import { recommendations } from "@/db/schema";
import { completeJson } from "@/lib/ai";
import { resolveAiAccess, type AiAccess } from "@/lib/ai-access";
import { guardModelOutput } from "@/lib/ai-security";
import { chooseCompletionKey } from "@/lib/managed-ai-policy";
import type { RadarAiNote, RadarEvidence, RadarReason, RecommendationKind } from "@/lib/radar/types";
import { reportedFailure } from "@/lib/report-error";
import { buildRadarWhyPrompt, radarWhyInputs } from "@/lib/radar/why-prompt";
import { scrubPunctuation } from "@/lib/message-format";
import { loadRelationshipContexts, relationshipFactLines, type RelationshipContext } from "@/lib/relationship-context";

const noteSchema = z.object({ why: z.string(), opener: z.string() });

const WHY_MAX = 200;
const OPENER_MAX = 300;

/** The account's AI, if it can run a completion right now; null otherwise. Never throws. */
export async function openRadarAi(userId: string): Promise<AiAccess | null> {
  try {
    const access = await resolveAiAccess(userId);
    return chooseCompletionKey(access.facts()).ok ? access : null;
  } catch {
    return null;
  }
}

type NoteTarget = {
  id: string;
  kind: RecommendationKind;
  reasons: RadarReason[];
  evidence: RadarEvidence[];
  inputsHash: string;
  contactName: string;
  title: string | null;
  company: string | null;
  /** LinkedIn deep read: how you met and where you overlapped. */
  relationship?: string[];
};

async function writeNote(
  userId: string,
  target: NoteTarget,
  access: AiAccess,
  signal?: AbortSignal,
  operation: "radar.why" | "radar.why.ask" = "radar.why"
): Promise<RadarAiNote | null> {
  const inputs = radarWhyInputs(target);
  if (inputs.facts.length === 0) return null;
  const { system, user } = buildRadarWhyPrompt(inputs);
  const raw = await completeJson(userId, {
    system,
    user,
    operation,
    maxOutputTokens: 300,
    access,
    signal,
  });
  let parsed: z.infer<typeof noteSchema>;
  try {
    const result = noteSchema.safeParse(JSON.parse(raw));
    if (!result.success) return null;
    parsed = result.data;
  } catch {
    return null;
  }
  const why = guardModelOutput(parsed.why.trim(), { system }).text.slice(0, WHY_MAX).trim();
  // A line the user sends, so the house bans apply (`@/lib/message-format`).
  const opener = scrubPunctuation(guardModelOutput(parsed.opener.trim(), { system }).text).slice(0, OPENER_MAX).trim();
  if (!why && !opener) return null;

  const note: RadarAiNote = { why, opener, inputsHash: target.inputsHash, generatedAt: new Date().toISOString() };
  const db = await getDb();
  // Only onto the row as it was when the note was asked for: a run that changed its facts
  // in the meantime has already cleared the note, and this one would be about old facts.
  await db
    .update(recommendations)
    .set({ aiNote: note })
    .where(
      and(
        eq(recommendations.id, target.id),
        eq(recommendations.userId, userId),
        eq(recommendations.inputsHash, target.inputsHash)
      )
    );
  return note;
}

async function loadTargets(userId: string, where: ReturnType<typeof sql>, limit: number): Promise<NoteTarget[]> {
  const db = await getDb();
  const rows = rowsOf<{
    id: string;
    kind: RecommendationKind;
    reasons: RadarReason[];
    evidence: RadarEvidence[];
    inputs_hash: string;
    contact_id: string;
    full_name: string;
    preferred_name: string | null;
    title: string | null;
    company: string | null;
  }>(
    await db.execute(sql`
      SELECT r.id, r.kind, r.reasons, r.evidence, r.inputs_hash,
             c.id AS contact_id, c.full_name, c.preferred_name, c.title, c.company
        FROM recommendations r
        JOIN contacts c ON c.id = r.contact_id AND c.user_id = r.user_id
       WHERE r.user_id = ${userId} AND r.status = 'pending' AND ${where}
       ORDER BY r.score DESC, r.id
       LIMIT ${limit}
    `)
  );
  const deep = await loadRelationshipContexts(userId, rows.map((r) => r.contact_id)).catch(() => new Map<string, RelationshipContext>());
  return rows.map((r) => ({
    relationship: relationshipFactLines(deep.get(r.contact_id)),
    id: r.id,
    kind: r.kind,
    reasons: r.reasons ?? [],
    evidence: r.evidence ?? [],
    inputsHash: r.inputs_hash,
    contactName: (r.preferred_name ?? "").trim() || r.full_name,
    title: r.title,
    company: r.company,
  }));
}

/** One card's note on demand, from the page. */
export async function explainRecommendation(
  userId: string,
  recommendationId: string
): Promise<{ ok: true; note: RadarAiNote } | { ok: false; reason: "no_key" | "no_facts" | "not_found" | "ai_error"; message?: string; ref?: string | null }> {
  const [target] = await loadTargets(userId, sql`r.id = ${recommendationId}`, 1);
  if (!target) return { ok: false, reason: "not_found" };
  const access = await openRadarAi(userId);
  if (!access) return { ok: false, reason: "no_key" };
  try {
    const note = await writeNote(userId, target, access, AbortSignal.timeout(20_000), "radar.why.ask");
    return note ? { ok: true, note } : { ok: false, reason: "no_facts" };
  } catch (err) {
    const { error, ref } = reportedFailure(err, "Couldn’t write that just now — try again?", {
      where: "action.radar.explain-recommendation",
      userId,
    });
    return { ok: false, reason: "ai_error", message: error, ref };
  }
}
