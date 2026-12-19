/**
 * Radar's rhythm (docs/superpowers/specs/2026-11-10-radar-analyst-design.md): a weekly plan
 * that stays put, and a small Today strip for things that expire.
 *
 *   - The first run of a person's local week builds the plan ("weekly"). The scheduled one
 *     lands Monday about 5am local; an account with no plan yet this week gets one on any run.
 *   - Every later run that week is a light "daily" pass. It never reshuffles the plan. It adds
 *     moments to the Today strip (capped per plan) and retires cards whose person has no
 *     reason left.
 *
 * Pure: the run reads, these decide, `writeRunResult` writes.
 */
import { isoWeekOf, localClock } from "@/lib/radar/digest";
import { rankPicks, type RadarPick } from "@/lib/radar/score";
import { leadReason, recommendationKey, type RecommendationBucket, type RecommendationKind } from "@/lib/radar/types";

export type RadarRunMode = "weekly" | "daily" | "reactive";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A run never schedules the next one sooner than this, so a 02:00 page view skips 05:00. */
const MIN_GAP_MS = 6 * HOUR_MS;

/** The next 5:00 AM in `tz`, at least `MIN_GAP_MS` away. */
export function nextLocal5am(now: Date, tz: string = "UTC"): Date {
  const { hour, ymd } = localClock(now, tz);
  const [y, m, d] = ymd.split("-").map(Number);
  const targetDay = new Date(Date.UTC(y, m - 1, d + (hour < 4 ? 0 : 1)));
  const ymdTarget = targetDay.toISOString().slice(0, 10);
  const guess = new Date(`${ymdTarget}T05:00:00Z`);
  const check = localClock(guess, tz);
  let hourDiff = 5 - check.hour;
  if (hourDiff > 12) hourDiff -= 24;
  if (hourDiff < -12) hourDiff += 24;
  let target = new Date(guess.getTime() + hourDiff * HOUR_MS);
  while (target.getTime() - now.getTime() < MIN_GAP_MS) {
    target = new Date(target.getTime() + DAY_MS);
  }
  return target;
}

/** Weekly unless a weekly build already ran in this person's current local week. */
export function radarRunMode(lastWeeklyAt: Date | null, now: Date, tz: string): RadarRunMode {
  if (!lastWeeklyAt) return "weekly";
  return isoWeekOf(localClock(lastWeeklyAt, tz).ymd) === isoWeekOf(localClock(now, tz).ymd) ? "daily" : "weekly";
}

/** The next scheduled run: tomorrow at 5am local, or next Monday's when the daily pass is off. */
export function nextRadarRunAt(now: Date, tz: string, dailyEnabled: boolean): Date {
  let next = nextLocal5am(now, tz);
  if (dailyEnabled) return next;
  for (let i = 0; i < 7 && localClock(next, tz).weekday !== 1; i++) next = nextLocal5am(new Date(next.getTime() + HOUR_MS), tz);
  return next;
}

/** Due within two days: a meeting or event, a due date. */
const DATED_MOMENTS: ReadonlySet<string> = new Set(["upcoming_meeting", "event_upcoming", "event_leverage", "email_prep", "opportunity_due"]);
/** Fresh for two days after Orbit learns it: news about them that goes stale. */
const FRESH_MOMENTS: ReadonlySet<string> = new Set(["job_change", "job_change_left", "warm_path", "social_post", "public_mention", "email_followup", "email_job", "email_process", "email_news", "email_event"]);
/** A moment for as long as it lasts: someone is waiting on the person. */
const OWED_MOMENTS: ReadonlySet<string> = new Set(["inbound_unanswered", "open_thread", "opportunity_overdue"]);
const MOMENT_WINDOW_MS = 2 * DAY_MS;

/**
 * Whether a card belongs on the Today strip: its lead reason expires soon. Read from the
 * lead's own evidence date (evidence is lead-first), so it never needs the run's signals.
 */
export function isMoment(pick: Pick<RadarPick, "reasons" | "evidence">, now: Date): boolean {
  const lead = leadReason(pick.reasons);
  if (!lead) return false;
  if (OWED_MOMENTS.has(lead.code)) return true;
  const evidence = pick.evidence.find((e) => e.code === lead.code) ?? pick.evidence[0];
  const at = evidence?.at ? new Date(evidence.at).getTime() : NaN;
  if (Number.isNaN(at)) return false;
  if (DATED_MOMENTS.has(lead.code)) return at - now.getTime() <= MOMENT_WINDOW_MS && at >= now.getTime() - DAY_MS;
  if (FRESH_MOMENTS.has(lead.code)) return now.getTime() - at <= MOMENT_WINDOW_MS;
  return false;
}

const bucketOf = (pick: Pick<RadarPick, "reasons" | "evidence">, now: Date): RecommendationBucket => (isMoment(pick, now) ? "today" : "soon");

type Limits = { planSize: number; todayMax: number };

/**
 * The week's list: the plan (best `planSize`, at most half of any one kind), plus moments that
 * did not make the plan, up to the Today strip's room. Moments in the plan count against it.
 */
export function composeWeek<T extends RadarPick>(ranked: readonly T[], limits: Limits, now: Date): T[] {
  const tagged = ranked.map((p) => ({ ...p, bucket: bucketOf(p, now) }));
  const plan = rankPicks(tagged, { pending: limits.planSize, perKind: Math.max(1, Math.floor(limits.planSize / 2)) });
  const inPlan = new Set(plan.map((p) => p.contactId));
  const room = Math.max(0, limits.todayMax - plan.filter((p) => p.bucket === "today").length);
  const extra = rankPicks(
    tagged.filter((p) => p.bucket === "today" && !inPlan.has(p.contactId)),
    { pending: room, perKind: room }
  );
  return [...plan, ...extra];
}

export type LiveCard = { contactId: string; kind: RecommendationKind; bucket: RecommendationBucket | null; status: string; inputsHash: string; pinnedUntil?: Date | null };

/**
 * Radar v2 reactive cadence: cards the user has already seen or started acting on stay pinned
 * until `pinnedUntil` (as long as their underlying facts still exist in `ranked`), while newly
 * unlocked opportunities, Connect plays, and moments fill remaining plan slots immediately—no
 * Monday-only freeze blocking mid-week goal updates or fresh captures.
 */
export function composeReactive<T extends RadarPick & { inputsHash: string; pinnedUntil?: Date | null }>(
  ranked: readonly T[],
  live: readonly LiveCard[],
  limits: Limits,
  now: Date
): T[] {
  const rankedByKey = new Map(ranked.map((p) => [recommendationKey(p.contactId, p.kind), p]));
  const pinnedKeys = new Set<string>();
  const pinned: T[] = [];

  for (const card of live) {
    if (card.status !== "pending") continue;
    const isPinned = card.pinnedUntil != null && card.pinnedUntil > now;
    if (!isPinned) continue;
    const key = recommendationKey(card.contactId, card.kind);
    const current = rankedByKey.get(key);
    if (!current) continue;
    pinnedKeys.add(key);
    pinned.push({
      ...current,
      bucket: isMoment(current, now) ? "today" : (card.bucket ?? bucketOf(current, now)),
      pinnedUntil: card.pinnedUntil,
    });
  }

  const perKindCap = Math.max(2, Math.ceil(limits.planSize / 2));
  const tagged = ranked
    .filter((p) => !pinnedKeys.has(recommendationKey(p.contactId, p.kind)))
    .map((p) => ({ ...p, bucket: bucketOf(p, now) }));

  const remainingRoom = Math.max(0, limits.planSize - pinned.length);
  const additions = rankPicks(tagged, { pending: remainingRoom, perKind: perKindCap });
  const combined = [...pinned, ...additions];
  const inCombined = new Set(combined.map((p) => recommendationKey(p.contactId, p.kind)));

  const todayCount = combined.filter((p) => p.bucket === "today").length;
  const todayRoom = Math.max(0, limits.todayMax - todayCount);
  const extraToday = rankPicks(
    tagged.filter((p) => p.bucket === "today" && !inCombined.has(recommendationKey(p.contactId, p.kind))),
    { pending: todayRoom, perKind: todayRoom }
  );

  return [...combined, ...extraToday];
}

export type SlateLiveCard = {
  contactId: string;
  kind: RecommendationKind;
  status: string;
  firstSeenAt?: Date | null;
  createdAt?: Date | null;
};

const HYSTERESIS_MAX_BONUS = 6;
const HYSTERESIS_DECAY_DAYS = 4;

/**
 * Decaying anti-thrash bonus for cards already shown to the user: starts at +6 and decays
 * linearly to 0 over 4 days so stable cards aren't bumped by minor score noise, while
 * genuinely stronger events easily displace stale ones.
 */
export function hysteresisBonus(card: Pick<SlateLiveCard, "firstSeenAt" | "createdAt">, now: Date): number {
  const anchor = card.firstSeenAt ?? card.createdAt;
  if (!anchor) return HYSTERESIS_MAX_BONUS;
  const ageDays = Math.max(0, (now.getTime() - anchor.getTime()) / DAY_MS);
  if (ageDays >= HYSTERESIS_DECAY_DAYS) return 0;
  return Math.round(HYSTERESIS_MAX_BONUS * (1 - ageDays / HYSTERESIS_DECAY_DAYS));
}

/**
 * Continuous event-driven slate curation (Radar v3): scores every eligible pick once, adds a
 * decaying hysteresis bonus to already-live pending cards, preserves bucket boundaries and
 * Today strip caps, and lets urgent/high-value updates replace lower-scoring cards immediately.
 */
export function composeSlate<T extends RadarPick>(
  ranked: readonly T[],
  live: readonly SlateLiveCard[],
  limits: Limits,
  now: Date
): T[] {
  const liveByKey = new Map(
    live.filter((c) => c.status === "pending").map((c) => [recommendationKey(c.contactId, c.kind), c])
  );
  const adjusted = ranked.map((p) => {
    const existing = liveByKey.get(recommendationKey(p.contactId, p.kind));
    const bonus = existing ? hysteresisBonus(existing, now) : 0;
    const effective = Math.min(100, p.score + bonus);
    return {
      pick: { ...p, bucket: bucketOf(p, now) },
      effective,
    };
  });
  adjusted.sort(
    (a, b) => b.effective - a.effective || a.pick.contactId.localeCompare(b.pick.contactId)
  );
  const perKindCap = Math.max(2, Math.ceil(limits.planSize / 2));
  const sortedPicks = adjusted.map((x) => x.pick);
  const plan = rankPicks(sortedPicks, { pending: limits.planSize, perKind: perKindCap });
  const inPlan = new Set(plan.map((p) => recommendationKey(p.contactId, p.kind)));
  const todayRoom = Math.max(0, limits.todayMax - plan.filter((p) => p.bucket === "today").length);
  const extra = rankPicks(
    sortedPicks.filter((p) => p.bucket === "today" && !inPlan.has(recommendationKey(p.contactId, p.kind))),
    { pending: todayRoom, perKind: todayRoom }
  );
  return [...plan, ...extra];
}

export type DayResult<T> = {
  /**
   * Today cards to write: new ones for people with no live card, and fresh news for people who
   * already have one. News on a card of the same kind refreshes that row in place (same id); news
   * of another kind is a new row, and the person's old pending card is retired (`supersede`).
   */
  insert: T[];
  /** People whose pending card is retired because `insert` carries a card of another kind for them. */
  supersede: string[];
  /** Live cards (`contactId:kind`) whose reason is now a moment: they move to Today. */
  promote: string[];
  /** People who still have a reason. A pending card for anyone else is retired. */
  keepContacts: Set<string>;
};

/**
 * One daily pass over a live plan. The plan's rows are left as they are; only the Today strip
 * changes, and only a person with no reason left loses their card. The one exception is news:
 * a job move, a post or a mail spotted in the last two days for someone already on the list
 * updates their card and puts it on Today, as a new card (unseen, created now), so the
 * dashboard's "What changed" shows it instead of waiting for next Monday's plan.
 */
export function composeDay<T extends RadarPick & { inputsHash: string }>(ranked: readonly T[], live: readonly LiveCard[], limits: Pick<Limits, "todayMax">, now: Date): DayResult<T> {
  const liveByKey = new Map(live.map((c) => [recommendationKey(c.contactId, c.kind), c]));
  const liveByContact = new Map<string, LiveCard[]>();
  for (const c of live) liveByContact.set(c.contactId, [...(liveByContact.get(c.contactId) ?? []), c]);
  const liveContacts = new Set(liveByContact.keys());
  const keepContacts = new Set(ranked.map((p) => p.contactId));
  const moments = ranked.filter((p) => isMoment(p, now)).map((p) => ({ ...p, bucket: "today" as const }));

  const promote = moments
    .map((p) => recommendationKey(p.contactId, p.kind))
    .filter((key) => {
      const card = liveByKey.get(key);
      return card !== undefined && card.status === "pending" && card.bucket !== "today";
    });
  const onToday = live.filter((c) => c.bucket === "today" && c.status === "pending" && keepContacts.has(c.contactId)).length + promote.length;
  const room = Math.max(0, limits.todayMax - onToday);
  // News for someone who already has a card: fresh outside signal, only on a card that is still
  // pending (a snooze or an autopilot action is the person's own call), and only when the card's
  // facts actually differ, so the next day's pass finds nothing left to do.
  const news = moments.filter((p) => {
    const lead = leadReason(p.reasons);
    const cards = liveByContact.get(p.contactId);
    if (!lead || !FRESH_MOMENTS.has(lead.code) || !cards || cards.some((c) => c.status !== "pending")) return false;
    const same = cards.find((c) => c.kind === p.kind);
    return !same || same.inputsHash !== p.inputsHash;
  });
  // A card already on Today takes its news in place; one that is not needs room on the strip.
  const onTodayKey = (p: T) => liveByKey.get(recommendationKey(p.contactId, p.kind))?.bucket === "today";
  const fresh = [
    ...rankPicks(
      [...moments.filter((p) => !liveContacts.has(p.contactId)), ...news.filter((p) => !onTodayKey(p))],
      { pending: room, perKind: room }
    ),
    ...news.filter(onTodayKey),
  ];
  const supersede = [
    ...new Set(fresh.filter((p) => liveContacts.has(p.contactId) && !liveByKey.has(recommendationKey(p.contactId, p.kind))).map((p) => p.contactId)),
  ];
  return { insert: fresh, supersede, promote, keepContacts };
}
