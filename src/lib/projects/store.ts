import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { userProjects, type UserProject } from "@/db/schema";
import { accountHasMail, anyHoldsMail, askMail } from "@/lib/assistants/mail-about";
import { markRadarDirty } from "@/lib/radar/triggers";
import { reportError } from "@/lib/report-error";
import { FTS_STOPWORDS, mentionsTerm } from "@/lib/search-tokens";

export type { UserProject };

/**
 * Loads all active projects for a user, sorted by lastActivityAt desc.
 */
export async function listActiveProjectsForUser(
  userId: string,
  options: { limit?: number } = {}
): Promise<UserProject[]> {
  const db = await getDb();
  return db.query.userProjects.findMany({
    where: and(eq(userProjects.userId, userId), eq(userProjects.status, "active")),
    orderBy: [desc(userProjects.lastActivityAt)],
    ...(options.limit ? { limit: options.limit } : {}),
  });
}

export type UpsertProjectInput = {
  title: string;
  summary?: string | null;
  topics: string[];
  status?: "active" | "dormant" | "completed";
  detectedFrom: "gmail" | "calendar" | "notes" | "manual";
  sourceRefs?: Array<{ type: string; id: string; snippet?: string }>;
  confidence?: number;
  lastActivityAt?: Date;
  /** Whether mail was in what this was written from: 1 yes, 0 no. */
  mailInInput: 0 | 1;
};

const MAX_TOPICS = 15;

/**
 * What to write over a project already on file. Its mark covers everything in the row, so where
 * the row may hold mail and the new words don't, they replace the old ones instead of joining them.
 */
function wordsOver(matched: UserProject, input: UpsertProjectInput, mayHoldMail: boolean): Partial<UserProject> {
  if (input.mailInInput === 0 && mayHoldMail) {
    // The owner's own text is not written over, so the row stays as it was marked.
    if (matched.detectedFrom === "manual") return {};
    return {
      title: input.title.trim(),
      summary: input.summary?.trim() || null,
      topics: input.topics.slice(0, MAX_TOPICS),
      sourceRefs: input.sourceRefs ?? [],
      detectedFrom: input.detectedFrom,
      confidence: input.confidence ?? 80,
      mailInInput: 0,
    };
  }
  return {
    summary: input.summary ?? matched.summary,
    topics: Array.from(new Set([...(matched.topics || []), ...(input.topics || [])])).slice(0, MAX_TOPICS),
    sourceRefs: [...(matched.sourceRefs || []), ...(input.sourceRefs || [])].slice(-10),
    mailInInput: input.mailInInput,
  };
}

/**
 * Upserts a project: matches by title similarity or exact title (case-insensitive) for the user.
 * If found, updates the lastActivityAt, merges topics, updates summary, and updates confidence;
 * `wordsOver` says when its text is replaced instead.
 * If not found, creates a new project.
 */
export async function upsertProjectForUser(
  userId: string,
  input: UpsertProjectInput,
  hasMail = askMail(userId)
): Promise<UserProject> {
  const db = await getDb();
  const titleNorm = input.title.trim().toLowerCase();

  // Find candidate matches for this user
  const existing = await db.query.userProjects.findMany({
    where: eq(userProjects.userId, userId),
  });

  const matched = existing.find(
    (p) => p.title.trim().toLowerCase() === titleNorm || titleSimilarity(p.title, input.title) > 0.8
  );

  const now = new Date();
  const activityAt = input.lastActivityAt ?? now;

  if (matched) {
    const mayHoldMail = input.mailInInput === 0 && (await anyHoldsMail([matched.mailInInput], hasMail));
    const [updated] = await db
      .update(userProjects)
      .set({
        status: input.status ?? matched.status,
        confidence: Math.max(matched.confidence, input.confidence ?? 80),
        ...wordsOver(matched, input, mayHoldMail),
        lastActivityAt: activityAt > matched.lastActivityAt ? activityAt : matched.lastActivityAt,
        updatedAt: now,
      })
      .where(and(eq(userProjects.id, matched.id), eq(userProjects.userId, userId)))
      .returning();

    await markRadarDirty(userId);
    return updated;
  }

  const [inserted] = await db
    .insert(userProjects)
    .values({
      userId,
      title: input.title.trim(),
      summary: input.summary?.trim() || null,
      topics: input.topics.slice(0, MAX_TOPICS),
      status: input.status ?? "active",
      detectedFrom: input.detectedFrom,
      sourceRefs: input.sourceRefs ?? [],
      confidence: input.confidence ?? 80,
      lastActivityAt: activityAt,
      mailInInput: input.mailInInput,
    })
    .returning();

  await markRadarDirty(userId);
  return inserted;
}

/** Projects from before there were marks, whatever their status. */
const unmarked = (userId: string) => and(eq(userProjects.userId, userId), isNull(userProjects.mailInInput));

/** Whether there is mail on the account, or null where no project is unmarked and nothing rests on it. */
async function mailBehindUnmarked(userId: string): Promise<boolean | null> {
  const db = await getDb();
  const found = await db.select({ id: userProjects.id }).from(userProjects).where(unmarked(userId)).limit(1);
  return found.length ? accountHasMail(userId) : null;
}

async function markUnmarked(userId: string, mark: 0 | 1): Promise<void> {
  const db = await getDb();
  await db.update(userProjects).set({ mailInInput: mark }).where(unmarked(userId));
}

/**
 * Marks every project that has no mark: 1 where there is mail on the account, 0 where there is none.
 * Gives the mark, or null where there was nothing to do.
 */
export async function settleProjectMarks(userId: string): Promise<0 | 1 | null> {
  const hasMail = await mailBehindUnmarked(userId);
  if (hasMail === null) return null;
  const mark = hasMail ? 1 : 0;
  await markUnmarked(userId, mark);
  return mark;
}

/**
 * For what deletes mail in bulk and leaves the projects, before it does: only the mail on the account
 * says that an unmarked one may hold some. A check that fails counts as mail, which at worst holds
 * back more than it had to. Nothing here may stop what the owner deletes.
 */
export async function markProjectsBeforeMailGoes(userId: string): Promise<void> {
  const report = (err: unknown) => reportError(err, { where: "markProjectsBeforeMailGoes", userId });
  const mayHoldMail = await mailBehindUnmarked(userId).catch((err) => (report(err), true));
  if (mayHoldMail) await markUnmarked(userId, 1).catch(report);
}

/**
 * Quick token Jaccard similarity between two title strings.
 */
function titleSimilarity(a: string, b: string): number {
  const setA = new Set(a.toLowerCase().split(/\s+/).filter((w) => w.length > 2));
  const setB = new Set(b.toLowerCase().split(/\s+/).filter((w) => w.length > 2));
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }
  const union = new Set([...setA, ...setB]).size;
  return union > 0 ? intersection / union : 0;
}

/**
 * Score overlap between a text block (e.g. contact bio, recent email, or news) and active user projects.
 */
export function scoreProjectMatch(
  projects: readonly UserProject[],
  text: string
): { bestProject: UserProject | null; score: number; matchedKeywords: string[] } {
  if (!projects.length || !text) {
    return { bestProject: null, score: 0, matchedKeywords: [] };
  }

  const norm = text.toLowerCase();
  let bestScore = 0;
  let bestProj: UserProject | null = null;
  let bestKeywords: string[] = [];

  for (const proj of projects) {
    let score = 0;
    const keywords: string[] = [];

    // Title word match
    const titleWords = proj.title.toLowerCase().split(/\s+/).filter((w) => w.length > 3 && !FTS_STOPWORDS.has(w));
    for (const tw of titleWords) {
      if (mentionsTerm(norm, tw)) {
        score += 8;
        keywords.push(tw);
      }
    }

    // Topics match
    for (const topic of proj.topics || []) {
      const topNorm = topic.toLowerCase().trim();
      if (topNorm.length > 2 && mentionsTerm(norm, topNorm)) {
        score += 12;
        keywords.push(topic);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestProj = proj;
      bestKeywords = keywords;
    }
  }

  return {
    bestProject: bestProj,
    score: Math.min(bestScore, 30),
    matchedKeywords: bestKeywords,
  };
}
