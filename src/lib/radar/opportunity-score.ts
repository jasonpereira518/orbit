import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { RadarOpportunityKind, RadarPlayType, RecommendationBucket } from "@/lib/radar/types";

const DAY_MS = 86_400_000;

/** Points for a find with a day of its own: the first step it falls within, else `later`. */
const BY_DAY = {
  event: { day: "starts_at", steps: [[3, 62], [7, 52], [21, 40]], later: 32 },
  program: { day: "expires_at", steps: [[7, 60], [14, 48]], later: 34 },
} as const;
const ON_TOPIC = 8;
const TODAY_FROM = 52;
const SOON_FROM = 34;

function pointsFor(kind: keyof typeof BY_DAY, day: Date | null | undefined, now: Date): number {
  const { steps, later } = BY_DAY[kind];
  if (!day) return later;
  const daysOut = Math.round((day.getTime() - now.getTime()) / DAY_MS);
  return steps.find(([within]) => daysOut <= within)?.[1] ?? later;
}

/**
 * Deterministic scoring on the same 0-100 scale as contact recommendations so external
 * opportunities rank cleanly inside the unified feed, Morning Briefing, and Digest.
 *
 * What this returns is stored when the find is made. An event only gets closer, so readers rank
 * and bucket by `liveFindSql` instead.
 */
export function scoreOpportunityFind(opts: {
  kind: RadarOpportunityKind;
  startsAt?: Date | null;
  expiresAt?: Date | null;
  introducerTier?: "inner" | "mid" | "outer" | null;
  hasProjectsOrSteering?: boolean;
  now: Date;
}): { score: number; baseScore: number; bucket: RecommendationBucket; playType: RadarPlayType; inputsHash: string } {
  let base: number;
  let playType: RadarPlayType;
  if (opts.kind === "event") {
    playType = "event_rsvp";
    base = pointsFor("event", opts.startsAt, opts.now);
  } else if (opts.kind === "person") {
    playType = "warm_intro";
    base = 38 + (opts.introducerTier === "inner" ? 20 : opts.introducerTier === "mid" ? 12 : 4);
  } else if (opts.kind === "program") {
    playType = "program_apply";
    base = pointsFor("program", opts.expiresAt, opts.now);
  } else {
    playType = "referral_ask";
    base = 42;
  }
  const score = base + (opts.hasProjectsOrSteering ? ON_TOPIC : 0);
  const bucket: RecommendationBucket = score >= TODAY_FROM ? "today" : score >= SOON_FROM ? "soon" : "later";
  const inputsHash = createHash("sha256")
    .update(JSON.stringify({ kind: opts.kind, startsAt: opts.startsAt?.toISOString() ?? null, expiresAt: opts.expiresAt?.toISOString() ?? null, tier: opts.introducerTier ?? null }))
    .digest("hex")
    .slice(0, 16);
  return { score, baseScore: score, bucket, playType, inputsHash };
}

/**
 * A find's score and bucket as they stand at `now`: the points for how close its day is now, plus
 * the on-topic points it was found with (what the stored score holds beyond the day's points at
 * `created_at`). A find with no day of its own keeps its stored score. `t` is
 * `radar_opportunities` as the query names it.
 */
export function liveFindSql(t: string, now: Date): { score: SQL<number>; bucket: SQL<RecommendationBucket> } {
  const col = (name: string) => sql`${sql.identifier(t)}.${sql.identifier(name)}`;
  const pointsAt = (at: SQL) => {
    const kinds = Object.entries(BY_DAY).map(([kind, { day, steps, later }]) => {
      const daysOut = sql`round(extract(epoch from ${col(day)} - ${at}) / 86400)`;
      const cases = steps.map(([within, points]) => sql`when ${daysOut} <= ${within}::int then ${points}::int`);
      return sql`when ${kind} then case ${sql.join(cases, sql` `)} else ${later}::int end`;
    });
    return sql`case ${col("kind")} ${sql.join(kinds, sql` `)} end`;
  };
  const onTopic = sql`case when ${col("base_score")} - ${pointsAt(col("created_at"))} >= ${ON_TOPIC}::int then ${ON_TOPIC}::int else 0 end`;
  const score = sql<number>`coalesce(${pointsAt(sql`${now.toISOString()}::timestamptz`)} + ${onTopic}, ${col("score")})`;
  return {
    score,
    bucket: sql<RecommendationBucket>`case when ${score} >= ${TODAY_FROM}::int then 'today' when ${score} >= ${SOON_FROM}::int then 'soon' else 'later' end`,
  };
}
