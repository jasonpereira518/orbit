/**
 * Sends the morning message: one push a day about what is due (`rules.ts` says when and what,
 * `load.ts` finds it), to the people `audience.ts` names.
 *
 * The day is claimed on `morning_message_last_day` before anything is loaded or sent, in one
 * statement, so two runs never both send. It is given back only while it is certain that nobody was
 * reached; the next hour's run then tries again. After that an error keeps the day: a crash may lose
 * a message, and does not repeat one. One case can: a push service that took the push but whose
 * answer was lost counts as not reached. The second message then replaces the first on screen.
 *
 * Driven hourly by `/api/reminders/morning`.
 */
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { morningAudience } from "@/lib/morning-message/audience";
import { loadMorningItems, recordMentions } from "@/lib/morning-message/load";
import { inMorningWindow, morningPushText, type MorningItem } from "@/lib/morning-message/rules";
import { pushConfigured, sendPushToUser, type PushTransport } from "@/lib/push";
import { isValidTimeZone, ymdInZone } from "@/lib/reminder-due-bucket";
import { reportError } from "@/lib/report-error";

const BATCH = 200;
/** Someone away longer than this is not buzzed about Orbit every morning. */
const ACTIVE_WITHIN_DAYS = 30;
const BUDGET_MS = 240_000;

type Audience = readonly string[] | "everyone";
/** Someone who is due a message now: it is morning where they are, and today is not decided yet. */
type DuePerson = { userId: string; tz: string; today: string };

/**
 * Counts of people. `people` is whose day this run claimed: `sent` were reached on at least one device,
 * `quiet` had nothing worth a message. `failed` is where something went wrong, so it can include
 * someone who was reached.
 */
export type MorningStats = { people: number; sent: number; quiet: number; failed: number; budgetExhausted: boolean };

async function readCandidates(audience: Audience, after: string, now: Date) {
  const db = await getDb();
  const activeSince = new Date(now.getTime() - ACTIVE_WITHIN_DAYS * 86_400_000).toISOString();
  const inAudience = audience === "everyone" ? sql`` : sql`AND s.user_id IN (${sql.join(audience.map((id) => sql`${id}`), sql`, `)})`;
  return rowsOf<{ user_id: string; tz: string; last_day: string | null }>(
    await db.execute(sql`
      SELECT s.user_id, s.radar_digest_tz AS tz, s.morning_message_last_day AS last_day
        FROM user_settings s
       WHERE s.user_id > ${after}
         ${inAudience}
         AND s.morning_message_enabled = 1
         AND s.suspended_at IS NULL
         AND s.last_active_at >= ${activeSince}::timestamptz
         AND s.radar_digest_tz IS NOT NULL
         AND EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = s.user_id)
       ORDER BY s.user_id
       LIMIT ${BATCH}
    `)
  );
}

async function* duePeople(audience: Audience, now: Date): AsyncGenerator<DuePerson> {
  if (audience.length === 0) return;
  let cursor = "";
  for (;;) {
    const batch = await readCandidates(audience, cursor, now);
    for (const { user_id: userId, tz, last_day: lastDay } of batch) {
      cursor = userId;
      if (!isValidTimeZone(tz) || !inMorningWindow(now, tz)) continue;
      const today = ymdInZone(now, tz);
      if (lastDay === null || lastDay < today) yield { userId, tz, today };
    }
    if (batch.length < BATCH) return;
  }
}

/** Whether a run now would have anyone to decide about. */
export async function hasMorningWork(now: Date): Promise<boolean> {
  if (!pushConfigured()) return false;
  for await (const _person of duePeople(morningAudience(), now)) return true;
  return false;
}

/**
 * Take the day, unless another run has it or the switch went off. "Earlier than today", not "another
 * day than today": after a flight west the day already sent for is tomorrow.
 */
async function claimDay({ userId, today }: DuePerson): Promise<{ prev: string | null } | undefined> {
  const db = await getDb();
  const [row] = rowsOf<{ prev: string | null }>(
    await db.execute(sql`
      UPDATE user_settings u
         SET morning_message_last_day = ${today}
        FROM (SELECT morning_message_last_day AS prev FROM user_settings WHERE user_id = ${userId}) p
       WHERE u.user_id = ${userId}
         AND u.morning_message_enabled = 1
         AND (u.morning_message_last_day IS NULL OR u.morning_message_last_day < ${today})
      RETURNING p.prev
    `)
  );
  return row;
}

async function giveDayBack({ userId, today }: DuePerson, prev: string | null): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    UPDATE user_settings SET morning_message_last_day = ${prev}
     WHERE user_id = ${userId} AND morning_message_last_day = ${today}
  `);
}

async function messagePerson(person: DuePerson, now: Date, stats: MorningStats, push?: PushTransport): Promise<void> {
  const { userId, tz, today } = person;
  const claim = await claimDay(person);
  if (!claim) return;
  stats.people++;

  let items: MorningItem[];
  let sent: number;
  try {
    items = await loadMorningItems(userId, tz, now);
    if (items.length === 0) {
      stats.quiet++;
      return;
    }
    ({ sent } = await sendPushToUser(userId, morningPushText(items, today), push));
  } catch (err) {
    // Nothing went out: `sendPushToUser` throws only before its first send.
    await giveDayBack(person, claim.prev).catch((stuck) =>
      reportError(stuck, { where: "job.reminders.morning.give-back", userId })
    );
    throw err;
  }
  if (sent === 0) {
    await giveDayBack(person, claim.prev);
    stats.failed++;
    return;
  }
  stats.sent++;
  // Outside the try: a push is out, so an error here must keep the day.
  await recordMentions(userId, items, today);
}

export async function sendMorningMessages(
  now: Date = new Date(),
  opts: { push?: PushTransport; audience?: Audience; budgetMs?: number } = {}
): Promise<MorningStats> {
  const stats: MorningStats = { people: 0, sent: 0, quiet: 0, failed: 0, budgetExhausted: false };
  const deadline = Date.now() + (opts.budgetMs ?? BUDGET_MS);
  for await (const person of duePeople(opts.audience ?? morningAudience(), now)) {
    if (Date.now() >= deadline) {
      stats.budgetExhausted = true;
      break;
    }
    try {
      await messagePerson(person, now, stats, opts.push);
    } catch (err) {
      stats.failed++;
      reportError(err, { where: "job.reminders.morning", userId: person.userId });
    }
  }
  return stats;
}
