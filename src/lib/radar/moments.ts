/**
 * Radar's same-day alerts (spec rule 5, PR 9b): when something on the Today strip won't keep,
 * Radar tells the person — a push to every device they turned it on for, and at most one
 * email that day.
 *
 * The rules, in the order they bind:
 *   - Only Today items (`bucket = 'today'`: due within 48 hours, fresh, or owed) ever alert.
 *   - At most `RADAR_ALERTS_PER_DAY` cards a local day, and never twice for the same card.
 *     Both are rate buckets, spent BEFORE anything is sent: a run that dies loses an alert
 *     rather than repeating one.
 *   - For someone with a push device, an alert stays spent once its push is tried, whatever the
 *     answer: a push nobody answered for may have arrived, and a device that fails too often is
 *     dropped. The email is an extra. For someone without one, it stays spent only if the email
 *     went or may have. Otherwise it is given back, for a later run to try. Someone nothing could
 *     reach right now is passed over.
 *   - Only in the person's waking hours (`RADAR_MOMENT_WINDOW`, their own time zone), so the
 *     5am pass that finds a moment does not buzz anyone's phone at 5am.
 *   - The email: at most one a local day, only with the person's switch on. The engine
 *     (`orbit-mail/send.ts`) claims it in `orbit_emails` before sending, gives way to any other
 *     email that brings people back that day (Monday's among them), and reads the cards again
 *     before writing it. `radar_moment_last_day` is marked once it has gone. A push never
 *     depends on the email going out.
 *   - While Monday's email still has a try to come, someone who has both emails on waits for
 *     the next run, push included.
 *   - Nothing names anyone where a lock screen could show it: the push says what kind of
 *     moment it is; the email subject only counts.
 *   - One person's error is reported and counted, and the run goes on to the next. Each hour's run
 *     goes through people in another order, so when time runs out it isn't always the same ones
 *     who go without.
 *
 * Driven by the hourly Radar route (`/api/radar/run`), after the pass. That route stands down
 * entirely while Radar is hidden or coming soon, so these do too.
 */
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { bucketCount, consumeBucket, giveBackToBucket, isRateLimitedError, releaseBucket, type BucketPolicy } from "@/lib/rate-limit";
import { sendPushToUser, type PushPayload, type PushTransport } from "@/lib/push";
import { mailConfigured } from "@/lib/orbit-mail/resend";
import { createMailer, type Mailer } from "@/lib/orbit-mail/send";
import { inDigestWindow, isoWeekOf, localClock, radarMomentUnsubscribeUrl } from "@/lib/radar/digest";
import { buildRadarMomentEmail } from "@/lib/radar/digest-email";
import { digestLineFor } from "@/lib/radar/email-text";
import { liveFindSql } from "@/lib/radar/opportunity-score";
import { reportError } from "@/lib/report-error";
import type { RadarReason, RecommendationKind } from "@/lib/radar/types";

/** Local hours [from, to) in which an alert may go out. */
export const RADAR_MOMENT_WINDOW = { fromHour: 8, toHour: 20 } as const;
export const RADAR_ALERTS_PER_DAY = 2;
export const RADAR_ALERT_DAY_SCOPE = "radar-alert-day";
export const RADAR_ALERT_CARD_SCOPE = "radar-alert-card";
const DAY_POLICY = { limit: RADAR_ALERTS_PER_DAY, windowSec: 2 * 86_400 };
const CARD_POLICY = { limit: 1, windowSec: 30 * 86_400 };
/** Today cards read per person; more than the daily cap, so already-alerted ones can be skipped. */
const TODAY_READ = 6;
const BATCH = 200;
export const RADAR_MOMENTS_BUDGET_MS = 60_000;

export type MomentCard = { id: string; kind: RecommendationKind; name: string; line: string; hasDraft: boolean };

/** What a push says: the kind of moment, never who. A lock screen shows it to anyone nearby. */
export function momentPushText(card: Pick<MomentCard, "id" | "kind">): PushPayload {
  const url = `/radar?focus=${encodeURIComponent(card.id)}`;
  const t = (title: string, body: string): PushPayload => ({ title, body, url, kind: "radar_moment" });
  switch (card.kind) {
    case "follow_up":
      return t("A reply you owe, today", "Someone is waiting on you. Open Radar to see who.");
    case "prep":
      return t("Someone you’re seeing soon", "A minute of prep before you meet. Open Radar.");
    case "heads_up":
      return t("News about someone you know", "A good moment to reach out. Open Radar.");
    case "opportunity":
      return t("An opening worth a look", "Someone you know could help. Open Radar.");
    case "introduce":
    case "ask":
    case "share":
      return t("A connection worth making", "Two people you know should meet. Open Radar.");
    default:
      return t("Someone worth a message today", "It won’t keep. Open Radar to see who.");
  }
}

/** Today's cards for one person (recommendations + urgent web opportunities), best first. */
async function loadTodayCards(userId: string, now: Date): Promise<MomentCard[]> {
  const db = await getDb();
  const live = liveFindSql("o", now);
  const [recRows, oppRows] = await Promise.all([
    db.execute(sql`
      SELECT r.id, r.kind, r.reasons, r.score,
             CASE WHEN r.ai_note ->> 'inputsHash' = r.inputs_hash THEN r.ai_note ->> 'why' END AS why,
             (r.draft ->> 'inputsHash' = r.inputs_hash) AS has_draft,
             c.full_name, c.preferred_name
        FROM recommendations r
        JOIN contacts c ON c.id = r.contact_id AND c.user_id = r.user_id
       WHERE r.user_id = ${userId} AND r.status = 'pending' AND r.bucket = 'today' AND r.expires_at > now()
       ORDER BY r.score DESC, r.id
       LIMIT ${TODAY_READ}
    `),
    db.execute(sql`
      SELECT o.id, o.title, o.why, ${live.score} AS score
        FROM radar_opportunities o
       WHERE o.user_id = ${userId}
         AND o.status IN ('found', 'pending')
         AND ${live.bucket} = 'today'
         AND coalesce(o.expires_at, o.starts_at) > now()
       ORDER BY 4 DESC, o.id
       LIMIT 2
    `),
  ]);
  const cards = rowsOf<{
    id: string;
    kind: RecommendationKind;
    reasons: RadarReason[] | null;
    score: number;
    why: string | null;
    has_draft: boolean | null;
    full_name: string;
    preferred_name: string | null;
  }>(recRows).map((r) => ({
    id: r.id,
    kind: r.kind,
    name: (r.preferred_name ?? "").trim() || r.full_name,
    // The same withholding as the Monday email: a card built from mail never quotes it.
    line: digestLineFor(r.why, r.reasons ?? []),
    hasDraft: r.has_draft === true,
    score: Number(r.score ?? 0),
  }));
  const oppKind: RecommendationKind = "opportunity";
  const opps = rowsOf<{ id: string; title: string; why: string | null; score: number }>(oppRows).map((o) => ({
    id: o.id,
    kind: oppKind,
    name: o.title,
    line: o.why || "Time-sensitive opportunity on Radar",
    hasDraft: false,
    score: Number(o.score ?? 0),
  }));
  return [...cards, ...opps]
    .sort((a, b) => b.score - a.score)
    .slice(0, TODAY_READ)
    .map(({ score: _score, ...rest }) => rest);
}

type Candidate = {
  user_id: string;
  email: string | null;
  tz: string;
  email_on: number;
  last_day: string | null;
  monday_on: number;
  last_week: string | null;
  has_push: boolean;
  /** Their place in this hour's order, and so where the next page starts. */
  place: string;
};

/** The next page of people with something on Today, in the order of the hour `now` is in. */
async function candidates(after: string, now: Date): Promise<Candidate[]> {
  const db = await getDb();
  const place = sql`md5(s.user_id || ${now.toISOString().slice(0, 13)}::text)`;
  return rowsOf<Candidate>(
    await db.execute(sql`
      SELECT s.user_id, s.email, coalesce(s.radar_digest_tz, 'UTC') AS tz,
             s.radar_moment_email_enabled AS email_on, s.radar_moment_last_day AS last_day,
             s.radar_digest_enabled AS monday_on, s.radar_digest_last_week AS last_week,
             EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = s.user_id) AS has_push,
             ${place} AS place
        FROM user_settings s
       WHERE s.radar_enabled_at IS NOT NULL
         AND s.radar_paused = 0
         AND s.suspended_at IS NULL
         AND ${place} > ${after}
         AND (
           EXISTS (
             SELECT 1 FROM recommendations r
              WHERE r.user_id = s.user_id AND r.status = 'pending' AND r.bucket = 'today' AND r.expires_at > now()
           )
           OR EXISTS (
             SELECT 1 FROM radar_opportunities o
              WHERE o.user_id = s.user_id AND o.status IN ('found', 'pending')
                AND ${liveFindSql("o", now).bucket} = 'today' AND coalesce(o.expires_at, o.starts_at) > now()
           )
         )
       ORDER BY place
       LIMIT ${BATCH}
    `)
  );
}

/**
 * Whether Monday's email still has a run to come that it could lose to this one. The digest runs
 * on the hour in UTC and this half past it, so in a zone that is not a whole number of hours from
 * UTC a same-day run comes before Monday's last try.
 */
function mondayStillToCome(person: Candidate, now: Date): boolean {
  if (person.email_on !== 1 || person.monday_on !== 1) return false;
  const hourMs = 3_600_000;
  const nextDigest = new Date((Math.floor(now.getTime() / hourMs) + 1) * hourMs);
  return inDigestWindow(nextDigest, person.tz) && person.last_week !== isoWeekOf(localClock(nextDigest, person.tz).ymd);
}

/**
 * Reports what went wrong for one person, in fixed words and the error's class: its own message
 * can quote a whole row, address and all.
 */
function reportFor(userId: string, what: string, err: unknown): void {
  const kind = err instanceof Error ? err.constructor.name : typeof err;
  reportError(new Error(`${what} (${kind}).`), { where: "job.radar.moments", userId });
}

/** Counts one alert, or says there was no room for it. It is counted either way. */
async function take(scope: string, key: string, policy: BucketPolicy): Promise<boolean> {
  try {
    await consumeBucket(scope, key, policy);
    return true;
  } catch (err) {
    if (isRateLimitedError(err)) return false;
    throw err;
  }
}

/**
 * Gives back alerts that reached nobody, so that a later run can send them. Only for cards this
 * run holds: no other run can have taken those, so none can be alerting about them. `days` is how
 * many of them the day counted. A failure is only reported, and the alerts stay spent.
 */
async function giveBack(userId: string, ymd: string, cards: readonly MomentCard[], days = cards.length): Promise<void> {
  try {
    for (const card of cards) await releaseBucket(RADAR_ALERT_CARD_SCOPE, `${userId}:${card.id}`);
    if (days > 0) await giveBackToBucket(RADAR_ALERT_DAY_SCOPE, `${userId}:${ymd}`, days);
  } catch (err) {
    reportFor(userId, "A same-day alert that reached nobody could not be given back", err);
  }
}

/**
 * The cards this run may alert about for one person: not alerted before, and within what is
 * left of today's allowance. Both buckets are spent for each card it returns, and for no other,
 * also when it throws.
 */
export async function claimMomentCards(userId: string, ymd: string, cards: readonly MomentCard[]): Promise<MomentCard[]> {
  const dayKey = `${userId}:${ymd}`;
  let room = RADAR_ALERTS_PER_DAY - (await bucketCount(RADAR_ALERT_DAY_SCOPE, dayKey, DAY_POLICY));
  const picked: MomentCard[] = [];
  try {
    for (const card of cards) {
      if (room <= 0) break;
      const cardKey = `${userId}:${card.id}`;
      if ((await bucketCount(RADAR_ALERT_CARD_SCOPE, cardKey, CARD_POLICY)) > 0) continue;
      // Another run got here first, so this card is not ours to send, or to give back.
      if (!(await take(RADAR_ALERT_CARD_SCOPE, cardKey, CARD_POLICY))) continue;
      const fits = await take(RADAR_ALERT_DAY_SCOPE, dayKey, DAY_POLICY).catch(async (err) => {
        // Whether the day counted it is unknown, and taking off too much would let a third one out.
        await giveBack(userId, ymd, [card], 0);
        throw err;
      });
      if (!fits) {
        // Another run has used up the day in the meantime.
        await giveBack(userId, ymd, [card]);
        break;
      }
      picked.push(card);
      room--;
    }
  } catch (err) {
    await giveBack(userId, ymd, picked);
    throw err;
  }
  return picked;
}

/** Marks the day's email as gone, never over a later day's mark. A failure is only reported, as for Monday's. */
async function markDaySent(userId: string, ymd: string): Promise<void> {
  try {
    const db = await getDb();
    await db.execute(sql`
      UPDATE user_settings SET radar_moment_last_day = ${ymd}
       WHERE user_id = ${userId} AND (radar_moment_last_day IS NULL OR radar_moment_last_day < ${ymd})
    `);
  } catch (err) {
    reportFor(userId, "A same-day email's mark could not be saved", err);
  }
}

export type RadarMomentStats = {
  /** People whose alerts were spent, and how many were. */
  people: number;
  alerted: number;
  pushed: number;
  emailed: number;
  /** Emails that didn't go, and people whose alerts broke off with an error. */
  failed: number;
  budgetExhausted: boolean;
};

/** One person's part of a run. */
async function alertPerson(
  person: Candidate,
  now: Date,
  { mailer, push }: { mailer: Mailer | null; push?: PushTransport },
  stats: RadarMomentStats
): Promise<void> {
  const userId = person.user_id;
  const clock = localClock(now, person.tz);
  if (clock.hour < RADAR_MOMENT_WINDOW.fromHour || clock.hour >= RADAR_MOMENT_WINDOW.toHour) return;
  const canEmail = mailer !== null && Boolean(person.email?.trim()) && person.email_on === 1 && person.last_day !== clock.ymd;
  if (!person.has_push && !canEmail) return;
  // Only one of the two emails goes in a day, and Monday's comes first. The push waits too: it
  // would spend its card, and the email that goes when Monday's doesn't would be without it.
  if (mailer && mondayStillToCome(person, now)) return;

  const cards = await claimMomentCards(userId, clock.ymd, await loadTodayCards(userId, now));
  if (cards.length === 0) return;
  // With a device, trying is enough, also when this breaks off halfway.
  let spent = person.has_push;
  try {
    if (person.has_push) {
      for (const card of cards) stats.pushed += (await sendPushToUser(userId, momentPushText(card), push)).sent;
    }
    if (!canEmail) return;
    const outcome = await mailer.send({
      mail: "radar_same_day",
      userId,
      occasion: clock.ymd,
      timeZone: person.tz,
      build: async (link) => {
        const alerted = new Set(cards.map((c) => c.id));
        const waiting = (await loadTodayCards(userId, now)).filter((c) => alerted.has(c.id));
        if (waiting.length === 0) return null;
        return buildRadarMomentEmail(waiting, { link, turnOffUrl: radarMomentUnsubscribeUrl(userId) });
      },
    });
    if (outcome.status === "sent") stats.emailed++;
    else if (outcome.status === "failed") stats.failed++;
    // Skipped, whatever the reason, means these cards were in no email.
    if (outcome.status === "sent" || (outcome.status === "failed" && outcome.maybeSent)) spent = true;
    if (outcome.status === "sent" || (outcome.status === "skipped" && outcome.why === "already_sent")) {
      await markDaySent(userId, clock.ymd);
    }
  } finally {
    if (spent) {
      stats.people++;
      stats.alerted += cards.length;
    } else await giveBack(userId, clock.ymd, cards);
  }
}

export async function sendRadarMoments(
  now: Date = new Date(),
  opts: { mailer?: Mailer; push?: PushTransport; budgetMs?: number } = {}
): Promise<RadarMomentStats> {
  const stats: RadarMomentStats = { people: 0, alerted: 0, pushed: 0, emailed: 0, failed: 0, budgetExhausted: false };
  // Without Resend the pushes still go.
  const mailer = opts.mailer ?? (mailConfigured() ? createMailer() : null);
  const deadline = Date.now() + (opts.budgetMs ?? RADAR_MOMENTS_BUDGET_MS);
  let cursor = "";
  for (;;) {
    const batch = await candidates(cursor, now);
    for (const person of batch) {
      cursor = person.place;
      if (Date.now() >= deadline) {
        stats.budgetExhausted = true;
        return stats;
      }
      try {
        await alertPerson(person, now, { mailer, push: opts.push }, stats);
      } catch (err) {
        stats.failed++;
        reportFor(person.user_id, "Same-day alerts broke off for one person", err);
      }
    }
    if (batch.length < BATCH) break;
  }
  return stats;
}
