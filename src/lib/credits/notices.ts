import { eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { userSettings } from "@/db/schema";
import { getAppBaseUrl } from "@/lib/app-url";
import { hashIdToken, signIdToken, verifyIdToken, type SignedIdTokenSpec } from "@/lib/signed-id-token";
import { getCreditBalance } from "@/lib/credits/ledger";
import { MICROS_PER_CREDIT } from "@/lib/credits/grants";
import { entitlementsFromSettings } from "@/lib/entitlements";
import { mailLink } from "@/lib/orbit-mail/links";
import { createMailer, type BuiltMail, type MailLink, type Mailer } from "@/lib/orbit-mail/send";
import { renderMail, type MailTheme } from "@/lib/orbit-mail/template";
import { PLAN_CONFIG, PLAN_LABELS, type Plan, type PlanConfig } from "@/lib/plans/plan-config";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { nextPlanFor } from "@/lib/ai-access-copy";
import { reportError } from "@/lib/report-error";
import { CREDIT_PACK_CREDITS, CREDIT_PACK_PRICE_CENTS } from "@/lib/stripe-config";

/**
 * The emails at 80% and 100% of an account's monthly AI credits (pricing v2). The in-app
 * notices (`plan.credits_near` / `credits_on_packs` / `credits_out` in account-alerts.ts) say
 * the same thing to someone who is looking; these reach someone who is not.
 *
 *  - Driven by the `credit-notices` schedule (`/api/credits/notices`, src/lib/schedules.ts): it
 *    looks at allowance grants, never at the AI call path, so no request waits on an email.
 *  - At most once per level per allowance cycle. The engine (`orbit-mail/send.ts`) claims each
 *    one in `orbit_emails` before sending, so overlapping runs cannot double-send, and a send
 *    Resend refuses is tried again by the next run. The cycle and level are then marked on
 *    `user_settings` as well: that is what takes an account off the list, and what the code
 *    before the engine reads, so neither side of a deploy or a rollback tells anyone twice.
 *  - Crossing both levels between two runs sends only the 100% email.
 *  - One-click unsubscribe (RFC 8058) through `/api/credits/email/unsubscribe`, with a token
 *    that is an HMAC of the account id, bound to the account by its stored hash; the Settings
 *    switch turns it back on.
 */

export type NoticeLevel = 80 | 100;

/** The level an allowance has reached, or 0 below 80% used. */
export function noticeLevelFor(grantedMicros: number, remainingMicros: number): 0 | NoticeLevel {
  if (grantedMicros <= 0) return 0;
  const used = grantedMicros - remainingMicros;
  if (used >= grantedMicros) return 100;
  if (used * 5 >= grantedMicros * 4) return 80;
  return 0;
}

// ---- Unsubscribe -------------------------------------------------------------------------

/**
 * Hash-bound, like Radar's digest (audit L-05): every send stores the SHA-256 of the token it
 * is about to put in the email (`user_settings.credit_email_unsub_token_hash`), and a token
 * unsubscribes only while that hash is on the account. Deleting the account or its settings row
 * therefore revokes every link already sent.
 *
 * Links mailed before this change were signed with the raw secret and never recorded; they
 * still verify (`legacy`) and still work, without the hash check, because they are already in
 * inboxes and an unsubscribe link must never stop working.
 */
const UNSUBSCRIBE_TOKEN: SignedIdTokenSpec = {
  label: "orbit:credit-email-unsubscribe:v1",
  devFallback: "orbit-dev-credit-email",
};

export function creditEmailUnsubscribeToken(userId: string): string {
  return signIdToken(UNSUBSCRIBE_TOKEN, userId);
}

/** The account a token was issued for, or null when this app did not sign it. */
export function readCreditEmailUnsubscribeToken(token: string | null | undefined): string | null {
  return verifyIdToken(UNSUBSCRIBE_TOKEN, token)?.id ?? null;
}

export function creditEmailUnsubscribeUrl(token: string): string {
  return `${getAppBaseUrl()}/api/credits/email/unsubscribe?token=${encodeURIComponent(token)}`;
}

/** Turn the emails off for the account a token names. Idempotent; false for a bad token. */
export async function unsubscribeCreditEmail(token: string | null | undefined): Promise<boolean> {
  const verified = verifyIdToken(UNSUBSCRIBE_TOKEN, token);
  if (!verified || !token) return false;
  const db = await getDb();
  const bound = verified.legacy
    ? sql``
    : sql` AND credit_email_unsub_token_hash = ${hashIdToken(token)}`;
  const rows = rowsOf<{ user_id: string }>(
    await db.execute(sql`
      UPDATE user_settings SET credit_email_enabled = 0 WHERE user_id = ${verified.id}${bound} RETURNING user_id
    `)
  );
  return rows.length > 0;
}

// ---- The message -------------------------------------------------------------------------

export type CreditNotice = {
  level: NoticeLevel;
  plan: Plan;
  grantedCredits: number;
  usedCredits: number;
  /** Pack credits this plan can spend right now (0 when frozen or none). */
  packCredits: number;
  resetsAt: Date;
};

function day(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

/** The email, in the app's own voice: what happened, when it resets, and the choices. */
export function buildCreditEmail(
  notice: CreditNotice,
  unsubscribeUrl: string,
  /** The effective plan table (`getEffectivePlanConfig()`), so packs and the plan above follow an admin's plan rules. */
  config: Record<Plan, PlanConfig> = PLAN_CONFIG,
  /** `link` is the button's; a preview has no email to remember, so it gets the plain address. */
  { link = (path) => mailLink(null, path), theme }: { link?: MailLink; theme?: MailTheme } = {}
): BuiltMail {
  const plan = PLAN_LABELS[notice.plan];
  // A paid plan is pitched the one above it; Free hears about credits in-app, not here.
  const next = notice.plan === "free" ? null : nextPlanFor(notice.plan, config);
  const pack = `$${(CREDIT_PACK_PRICE_CENTS / 100).toFixed(0)} pack of ${CREDIT_PACK_CREDITS} credits`;
  const resets = day(notice.resetsAt);
  const options = [
    // Packs only where the plan can buy one; Lifetime is left with its own key.
    ...(config[notice.plan].features.creditPacks ? [`add a ${pack}`] : []),
    ...(next ? [`move to ${PLAN_LABELS[next]}, which includes ${config[next].monthlyCredits} credits a month`] : []),
    "switch to your own AI key, which never uses credits",
  ];
  const choices = options.length > 1 ? `${options.slice(0, -1).join(", ")}, or ${options.at(-1)}` : options[0];

  let subject: string;
  let lines: string[];
  if (notice.level === 80) {
    subject = "You’ve used 80% of this month’s AI credits";
    lines = [
      `You’ve used ${notice.usedCredits} of the ${notice.grantedCredits} AI credits included with ${plan} this month. They reset on ${resets}.`,
      `If you run out before then, included AI pauses until they reset — Orbit never charges you automatically. To keep going, you can ${choices}.`,
    ];
  } else if (notice.packCredits > 0) {
    subject = "Your monthly AI credits are used up — now using your pack credits";
    lines = [
      `You’ve used all ${notice.grantedCredits} AI credits included with ${plan} this month, so Orbit is now using your pack credits. You have ${notice.packCredits} left.`,
      `Your monthly credits come back on ${resets}. Nothing is charged automatically.`,
    ];
  } else {
    subject = "Your AI credits for this month are used up";
    lines = [
      `You’ve used all ${notice.grantedCredits} AI credits included with ${plan} this month, so included AI is paused until ${resets}, when they come back. Everything else in Orbit keeps working.`,
      `To keep using AI now, you can ${choices}. Nothing is charged automatically.`,
    ];
  }

  return renderMail(
    {
      subject,
      headline: subject,
      blocks: lines.map((text) => ({ kind: "text" as const, text })),
      button: { label: "See your credits", path: "/settings#settings-plan" },
      why: "You get this email when your Orbit AI credits run low.",
      turnOffUrl: unsubscribeUrl,
      // This email's switch is on the plan page, on the credits card, not under Notifications.
      choosePath: "/settings#settings-plan",
    },
    { header: "short", link, theme }
  );
}

// ---- Sending -----------------------------------------------------------------------------

export type Candidate = {
  user_id: string;
  period_start: Date | string;
  granted: number;
  remaining: number;
  last_period: Date | string | null;
  last_level: number;
};

/**
 * Accounts at 80% or more of their allowance that want email and have not yet been told about
 * their current level. One that every run skips (on Free or Lifetime, or with a blocked address)
 * is never marked as told, so it stays listed until its period ends or its credits come back.
 */
export async function loadCreditNoticeCandidates(now: Date, limit = 150): Promise<Candidate[]> {
  const db = await getDb();
  return rowsOf<Candidate>(
    await db.execute(sql`
      SELECT s.user_id, g.period_start, g.micros_granted AS granted, g.micros_remaining AS remaining,
             s.credit_notice_period_start AS last_period, s.credit_notice_level AS last_level
        FROM credit_grants g
        JOIN user_settings s ON s.user_id = g.user_id
       WHERE g.kind = 'allowance' AND g.status = 'active'
         AND g.period_start <= ${now} AND g.period_end > ${now}
         AND g.micros_granted > 0
         AND (g.micros_granted - g.micros_remaining) * 5 >= g.micros_granted * 4
         AND s.credit_email_enabled = 1
         AND s.suspended_at IS NULL
         AND coalesce(trim(s.email), '') <> ''
         -- Not yet told about this level this cycle (the per-account check below stays as the guard),
         -- so an empty result means the run has nothing to do. Mirrors noticeLevelFor.
         AND (s.credit_notice_period_start IS DISTINCT FROM g.period_start
              OR s.credit_notice_level < CASE WHEN g.micros_remaining <= 0 THEN 100 ELSE 80 END)
       ORDER BY g.period_start
       LIMIT ${limit}
    `)
  );
}

export type CreditNoticeStats = { candidates: number; sent: number; skipped: number; failed: number };

/**
 * Marks this cycle's level as told, never moving an account back to a lower one. A failure is
 * only reported: the email has gone and its row in `orbit_emails` already stops a second one,
 * so the account is merely listed again until the mark is saved.
 */
async function markTold(userId: string, periodStart: Date, level: NoticeLevel): Promise<void> {
  try {
    const db = await getDb();
    await db.execute(sql`
      UPDATE user_settings
         SET credit_notice_period_start = ${periodStart}, credit_notice_level = ${level}
       WHERE user_id = ${userId}
         AND (credit_notice_period_start IS DISTINCT FROM ${periodStart} OR credit_notice_level < ${level})
    `);
  } catch (err) {
    reportFor(userId, "A credit notice mark could not be saved", err, { level });
  }
}

/** In fixed words and the error's class: its own message can quote a whole row, address and all. */
function reportFor(userId: string, what: string, err: unknown, extra?: Record<string, unknown>): void {
  const kind = err instanceof Error ? err.constructor.name : typeof err;
  reportError(new Error(`${what} (${kind}).`), { where: "job.credits.notices", userId, extra });
}

/**
 * The email for one account at `level`, written from its balance as it is now, or null when the
 * allowance is no longer at exactly that level (or is another cycle's). Whoever has gone from 80
 * to 100 since the list was read gets the 100% email from the next run.
 */
async function writeCreditNotice(
  { userId, plan, periodStart, level }: { userId: string; plan: Plan; periodStart: Date; level: NoticeLevel },
  link: MailLink,
  now: Date
): Promise<BuiltMail | null> {
  const [balance, planConfig] = await Promise.all([
    getCreditBalance(userId, plan, null, now, { ensure: false }),
    getEffectivePlanConfig(),
  ]);
  const { allowance } = balance;
  if (!allowance || new Date(allowance.periodStart).getTime() !== periodStart.getTime()) return null;
  if (noticeLevelFor(allowance.granted, allowance.remaining) !== level) return null;

  // Saved before the email leaves, so its link works the moment it arrives.
  const token = creditEmailUnsubscribeToken(userId);
  const db = await getDb();
  await db.execute(sql`
    UPDATE user_settings SET credit_email_unsub_token_hash = ${hashIdToken(token)} WHERE user_id = ${userId}
  `);
  return buildCreditEmail(
    {
      level,
      plan,
      grantedCredits: Math.round(allowance.granted / MICROS_PER_CREDIT),
      usedCredits: Math.round((allowance.granted - allowance.remaining) / MICROS_PER_CREDIT),
      packCredits: balance.packsFrozen ? 0 : Math.floor(balance.packRemaining / MICROS_PER_CREDIT),
      resetsAt: new Date(allowance.periodEnd),
    },
    creditEmailUnsubscribeUrl(token),
    planConfig,
    { link }
  );
}

/** One account's part of a run, and how it ended. */
async function noticeAccount(c: Candidate, mailer: Mailer, now: Date): Promise<"sent" | "skipped" | "failed"> {
  const periodStart = new Date(c.period_start);
  const level = noticeLevelFor(Number(c.granted), Number(c.remaining));
  const sameCycle = c.last_period !== null && new Date(c.last_period).getTime() === periodStart.getTime();
  if (level === 0 || (sameCycle && Number(c.last_level) >= level)) return "skipped";
  const db = await getDb();
  // Only read: `getEntitlements` would make a new row for an account deleted since the list was.
  const settings = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, c.user_id) });
  if (!settings) return "skipped";
  // Only Pro and Max hear about credits by email. Free (in-app only, by design) and Lifetime
  // (no packs to offer) see the in-app notice.
  const ent = entitlementsFromSettings(c.user_id, settings, await getEffectivePlanConfig());
  if (!ent.canUseHostedAi || !ent.canBuyCreditPacks || ent.plan === "free") return "skipped";
  const outcome = await mailer.send({
    mail: "credits",
    userId: c.user_id,
    occasion: `${periodStart.toISOString()}:${level}`,
    build: (link) => writeCreditNotice({ userId: c.user_id, plan: ent.plan, periodStart, level }, link, now),
  });
  // "Already sent" also covers one that may have gone out and is too old to try again, and
  // marking that one too takes the account off the list. A refused one never answers it.
  if (outcome.status === "sent" || (outcome.status === "skipped" && outcome.why === "already_sent")) {
    await markTold(c.user_id, periodStart, level);
  }
  return outcome.status;
}

/**
 * One run: every account whose current allowance has crossed a level it has not been emailed
 * for this cycle. One account's error is reported and counted, and the run goes on. `mailer`
 * and `now` are injectable for the smoke.
 */
export async function sendCreditNotices(
  opts: { mailer?: Mailer; now?: Date; limit?: number; candidates?: Candidate[] } = {}
): Promise<CreditNoticeStats> {
  const now = opts.now ?? new Date();
  // One for the whole run: it keeps the pace and logs a failure once.
  const mailer = opts.mailer ?? createMailer(opts.now ? { now: () => now } : {});
  const candidates = opts.candidates ?? (await loadCreditNoticeCandidates(now, opts.limit));

  const stats: CreditNoticeStats = { candidates: candidates.length, sent: 0, skipped: 0, failed: 0 };
  for (const c of candidates) {
    try {
      stats[await noticeAccount(c, mailer, now)]++;
    } catch (err) {
      stats.failed++;
      reportFor(c.user_id, "A credit notice broke off for one account", err);
    }
  }
  return stats;
}
