/**
 * The one door every email from Orbit goes through (`createMailer().send`).
 *
 * It asks, in this order: is this email switched on, is the account in use, does its address
 * work, has the person turned it off, has it been sent already, is it still true. Then it
 * sends, and records what became of it.
 *
 * Two promises shape it. An email that may have gone out never gets a second copy: it keeps
 * its row, and with it the key Resend knows it by. And `send` never throws, because its callers
 * go through many accounts and one failure must not cost the rest their email.
 *
 * What it logs and returns about a failure on Orbit's side is fixed words and a kind of error,
 * because an error's own message can hold a contact's name or an address. What Resend says is
 * kept, with the addresses taken out here: `recordErrorEvent` misses unusual ones, and a
 * caller may log what it is told.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { isAdminUser } from "@/lib/admin-ids";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { localClock } from "@/lib/local-clock";
import { addressBlocked } from "@/lib/orbit-mail/blocked";
import { MAILS, type MailId } from "@/lib/orbit-mail/catalogue";
import { mailLink } from "@/lib/orbit-mail/links";
import { getMailModes } from "@/lib/orbit-mail/modes";
import { claimMail, dropClaim, markFailed, markSent } from "@/lib/orbit-mail/record";
import { mailReplyTo, mailSender, resendDeliver, withoutAddresses, type MailDeliver, type MailResult } from "@/lib/orbit-mail/resend";
import { resolveTimeZone } from "@/lib/reminder-due-bucket";
import { isHeldByStealth } from "@/lib/site-access";

export type BuiltMail = { subject: string; html: string; text: string; turnOffUrl: string | null };
/** A page of Orbit's behind a link that remembers which email it was in. */
export type MailLink = (path: string) => string;

export type MailSkip =
  | "switched_off"
  | "operators_only"
  | "suspended"
  | "held"
  | "no_address"
  | "blocked"
  | "turned_off"
  /** Sent, or given up on: either way nobody should try again. */
  | "already_sent"
  /** Another run has it. */
  | "in_hand"
  /**
   * Group 1 only: another email from it has today, by the person's own clock. It was sent, or may
   * have gone out, or another run has it, or had it and died. One that Resend refused, or that had
   * nothing left to say, gives the day back.
   */
  | "day_taken"
  | "not_true";

export type MailOutcome =
  | { status: "sent" }
  | { status: "skipped"; why: MailSkip }
  /** maybeSent: this try, or an earlier one for the same email, may have gone out all the same. */
  | { status: "failed"; error: string; maybeSent: boolean };

export type MailJob = {
  mail: MailId;
  userId: string;
  /** What this one is for: the same person never gets the same email twice for one occasion. */
  occasion: string;
  /** The person's zone, for "one a day". The zone Radar saved, or UTC, when left out. */
  timeZone?: string;
  /** Reads fresh data and writes the email, or returns null when there is nothing left to say. */
  build: (link: MailLink) => Promise<BuiltMail | null>;
};

export type Mailer = {
  /**
   * Never throws. Call it for one email at a time: each is claimed and written before it waits in
   * line for Resend, so many at once would wait with their claims already running. A claim older
   * than ten minutes looks like a run that died, and what was written may no longer be true.
   */
  send(job: MailJob): Promise<MailOutcome>;
};

/** from: whose side it failed on. */
export type MailReport = (failure: {
  mail: MailId;
  userId: string;
  error: string;
  from: "resend" | "orbit";
}) => Promise<void>;

/** Between deliveries, to stay under Resend's default of two requests a second. */
const SEND_GAP_MS = 550;

const logFailure: MailReport = ({ mail, userId, error, from }) =>
  recordErrorEvent({
    source: from === "resend" ? ERROR_SOURCES.resendRejected : ERROR_SOURCES.mailFailed,
    kind: `mail.${mail}`,
    userId,
    message: error,
  });

/** What went wrong in fixed words, with the error's class and never its message. */
function describe(what: string, err: unknown): string {
  return `${what} (${err instanceof Error ? err.constructor.name : typeof err}).`;
}

const skip = (why: MailSkip): MailOutcome => ({ status: "skipped", why });

async function loadAccount(userId: string) {
  const db = await getDb();
  const [account] = await db
    .select({
      email: userSettings.email,
      suspendedAt: userSettings.suspendedAt,
      createdAt: userSettings.createdAt,
      stealthClearedAt: userSettings.stealthClearedAt,
      radarDigestTz: userSettings.radarDigestTz,
      creditEmailEnabled: userSettings.creditEmailEnabled,
      radarDigestEnabled: userSettings.radarDigestEnabled,
      radarMomentEmailEnabled: userSettings.radarMomentEmailEnabled,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return account;
}

/** Runs work one piece at a time in the order asked for, `gapMs` between one ending and the next starting. */
function oneAtATime(gapMs: number) {
  let last: Promise<unknown> = Promise.resolve();
  let endedAt = Number.NEGATIVE_INFINITY;
  return <T>(work: () => Promise<T>): Promise<T> => {
    const turn = last.then(async () => {
      const wait = endedAt + gapMs - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        return await work();
      } finally {
        endedAt = performance.now();
      }
    });
    last = turn.catch(() => {});
    return turn;
  };
}

/** One mailer for one run: it keeps the pace, and logs the same failure once. */
export function createMailer(
  opts: {
    deliver?: MailDeliver;
    report?: MailReport;
    now?: () => Date;
    gapMs?: number;
    isOperator?: (userId: string) => boolean;
    isHeld?: typeof isHeldByStealth;
  } = {}
): Mailer {
  const deliver = opts.deliver ?? resendDeliver;
  const report = opts.report ?? logFailure;
  const clock = opts.now ?? (() => new Date());
  const isOperator = opts.isOperator ?? isAdminUser;
  const isHeld = opts.isHeld ?? isHeldByStealth;
  const inTurn = oneAtATime(opts.gapMs ?? SEND_GAP_MS);
  const reported = new Set<string>();

  async function reportOnce(job: MailJob, from: "resend" | "orbit", error: string): Promise<void> {
    // When Resend is down every send fails, each perhaps in its own words, so that is one line
    // for the run. What fails on Orbit's side can differ from one person to the next.
    const line = from === "resend" ? from : error;
    if (!reported.has(line)) {
      reported.add(line);
      try {
        await report({ mail: job.mail, userId: job.userId, error, from });
      } catch {
        // The log must never become the failure.
      }
    }
  }

  async function fail(job: MailJob, from: "resend" | "orbit", error: string, maybeSent: boolean): Promise<MailOutcome> {
    await reportOnce(job, from, error);
    return { status: "failed", error, maybeSent };
  }

  /** Writes to the record. What became of the email is already decided, so a failure is only reported. */
  async function save(job: MailJob, write: Promise<void>): Promise<void> {
    try {
      await write;
    } catch (err) {
      await reportOnce(job, "orbit", describe("What became of an email could not be saved", err));
    }
  }

  async function attempt(job: MailJob): Promise<MailOutcome> {
    const mode = (await getMailModes())[job.mail];
    if (mode === "off") return skip("switched_off");
    if (mode === "operators" && !isOperator(job.userId)) return skip("operators_only");

    const account = await loadAccount(job.userId);
    if (!account) return skip("no_address");
    if (account.suspendedAt) return skip("suspended");
    if (await isHeld(job.userId, account)) return skip("held");
    const to = account.email?.trim();
    if (!to) return skip("no_address");
    if (await addressBlocked(to)) return skip("blocked");
    const { offSwitch } = MAILS[job.mail];
    if (offSwitch && !account[offSwitch]) return skip("turned_off");

    const now = clock();
    const localDay = localClock(now, resolveTimeZone(job.timeZone ?? account.radarDigestTz)).ymd;
    const claim = await claimMail({ userId: job.userId, mail: job.mail, occasion: job.occasion, localDay, now });
    if (typeof claim === "string") return skip(claim);

    /** This try sent nothing. The email is forgotten, unless an earlier try may have gone out. */
    const letGo = () => save(job, claim.maybeSent ? markFailed(claim.id, false) : dropClaim(claim.id));

    let built: BuiltMail | null;
    try {
      built = await job.build((path) => mailLink(claim.id, path));
    } catch (err) {
      await letGo();
      return fail(job, "orbit", describe("An email could not be built", err), claim.maybeSent);
    }
    if (!built) {
      await letGo();
      return skip("not_true");
    }

    const message = {
      // Without a sender `resendDeliver` refuses, so the empty one never leaves.
      from: mailSender() ?? "",
      replyTo: mailReplyTo(),
      to,
      subject: built.subject,
      html: built.html,
      text: built.text,
      turnOffUrl: built.turnOffUrl,
      key: `orbit-mail/${claim.id}/${claim.refusals}`,
    };
    const result = await inTurn(() => deliver(message)).catch(
      // It may have thrown after Resend accepted, so this is no answer and not a no.
      (err): MailResult => ({ ok: false, error: describe("Sending an email threw", err), refused: false })
    );
    if (result.ok) {
      await save(job, markSent(claim.id, result.id, clock()));
      return { status: "sent" };
    }
    const nothingWent = result.refused && !claim.maybeSent;
    await save(job, markFailed(claim.id, nothingWent));
    return fail(job, "resend", withoutAddresses(result.error, to), !nothingWent);
  }

  return {
    async send(job) {
      try {
        return await attempt(job);
      } catch (err) {
        // Only the steps before Resend can throw, so nothing went out.
        return fail(job, "orbit", describe("An email could not be checked or claimed", err), false);
      }
    },
  };
}
