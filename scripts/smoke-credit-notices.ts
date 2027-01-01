/**
 * The credit emails at 80% and 100% of the monthly AI credits (`src/lib/credits/notices.ts`),
 * on PGlite, through the real email engine with a stub in Resend's place:
 *
 *  - 80% sends once; the next run sends nothing; 100% then sends once more.
 *  - Crossing both levels between runs sends only the 100% email.
 *  - At 100%, an account with pack credits hears it is on packs; one without hears AI paused.
 *  - Opted out, or on Free (in-app notice only): nothing.
 *  - A send Resend refuses is tried again by the next run, for as long as it is refused. One
 *    that may have gone out is given up after a day and marked as told.
 *  - Moving to the engine tells nobody twice: the old marks are read and still written, and a
 *    mark that could not be saved never costs a second email.
 *  - A blocked address, or a level that stopped being true before the send, gets nothing.
 *  - An account deleted during the run gets nothing and stays deleted. A suspended one isn't listed.
 *  - An account that breaks doesn't keep the ones after it from their email.
 *  - Unsubscribe links are signed, verified, turn the email off and are counted on it.
 *
 * Run: npx tsx scripts/smoke-credit-notices.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

const P = "smoke-cn-";
const LOW = `${P}low`;
const JUMP = `${P}jump`;
const PACKS = `${P}packs`;
const OPTED_OUT = `${P}optout`;
const FREE = `${P}free`;
const LIFETIME = `${P}lifetime`;
const REFUSED = `${P}refused`;
const MAX = `${P}max`;
const STAMPED = `${P}stamped`;
const BOUNCED = `${P}bounced`;
const FIXED = `${P}fixed`;
const MOVED = `${P}moved`;
const STUCK = `${P}stuck`;
const DOWN = `${P}down`;
const UNSURE = `${P}unsure`;
const AFTER = `${P}after`;
const GONE = `${P}gone`;
const SUSPENDED = `${P}suspended`;
const DAY = 86_400_000;

run(async () => {
  const { eq, inArray, sql } = await import("drizzle-orm");
  const { getDb } = await import("../src/db");
  const schema = await import("../src/db/schema");
  const notices = await import("../src/lib/credits/notices");
  const { createMailer } = await import("../src/lib/orbit-mail/send");
  const { getAppBaseUrl } = await import("../src/lib/app-url");
  const { blockAddress } = await import("../src/lib/orbit-mail/blocked");
  const { purgeUserData } = await import("../src/lib/user-data");

  check("below 80% is nothing", notices.noticeLevelFor(2_000_000, 500_000) === 0);
  check("80% used is the first level", notices.noticeLevelFor(2_000_000, 400_000) === 80);
  check("all used is 100", notices.noticeLevelFor(2_000_000, 0) === 100 && notices.noticeLevelFor(2_000_000, -5) === 100);

  const db = await getDb();
  const users = [LOW, JUMP, PACKS, OPTED_OUT, FREE, LIFETIME, REFUSED, MAX, STAMPED, BOUNCED, FIXED, MOVED, STUCK, DOWN, UNSURE, AFTER, GONE, SUSPENDED];
  const reset = async () => {
    await db.delete(schema.creditGrants).where(inArray(schema.creditGrants.userId, users));
    await db.delete(schema.orbitEmails).where(inArray(schema.orbitEmails.userId, users));
    await db.delete(schema.errorEvents).where(inArray(schema.errorEvents.userId, users));
    await db.delete(schema.userSettings).where(inArray(schema.userSettings.userId, users));
  };
  await reset();

  const now = new Date();
  const periodStart = new Date(now.getTime() - 5 * DAY);
  const periodEnd = new Date(now.getTime() + 25 * DAY);
  const pro = (userId: string, extra: Partial<typeof schema.userSettings.$inferInsert> = {}) => ({
    userId, email: `${userId}@example.test`, subscriptionPlan: "orbit" as const, subscriptionStatus: "active" as const,
    subscriptionPeriodEnd: periodEnd, ...extra,
  });
  await db.insert(schema.userSettings).values([
    pro(LOW), pro(JUMP), pro(PACKS), pro(OPTED_OUT, { creditEmailEnabled: 0 }), pro(REFUSED),
    { userId: FREE, email: `${FREE}@example.test` },
    { userId: LIFETIME, email: `${LIFETIME}@example.test`, lifetimePurchasedAt: periodStart },
    { ...pro(MAX), subscriptionPlan: "max" },
    pro(STAMPED, { creditNoticePeriodStart: periodStart, creditNoticeLevel: 80 }),
    pro(BOUNCED), pro(FIXED), pro(GONE), pro(SUSPENDED, { suspendedAt: periodStart }),
  ]);
  const allowance = (userId: string, usedCredits: number, granted = 200) => ({
    userId, kind: "allowance" as const, grantKey: `${P}allow-${userId}`, plan: "orbit" as const,
    microsGranted: granted * 10_000, microsRemaining: (granted - usedCredits) * 10_000, periodStart, periodEnd,
  });
  await db.insert(schema.creditGrants).values([
    allowance(LOW, 170),
    allowance(JUMP, 200),
    allowance(PACKS, 200),
    { userId: PACKS, kind: "pack", grantKey: `${P}pack`, microsGranted: 2_500_000, microsRemaining: 2_500_000, amountCents: 500, stripeRef: "cs_cn" },
    allowance(OPTED_OUT, 200),
    allowance(FREE, 180),
    allowance(LIFETIME, 180),
    allowance(REFUSED, 180),
    allowance(MAX, 450, 500),
    allowance(STAMPED, 170),
    allowance(BOUNCED, 180),
    allowance(FIXED, 180),
    allowance(GONE, 180),
    allowance(SUSPENDED, 180),
  ]);

  type Sent = import("../src/lib/orbit-mail/resend").MailMessage;
  const sent: Sent[] = [];
  let refuse = new Set<string>([`${REFUSED}@example.test`]);
  /** Addresses Resend never answers about, and what was handed to it for them. */
  const unanswered = new Set<string>([`${UNSURE}@example.test`]);
  const lost: Sent[] = [];
  const deliver = async (m: Sent) => {
    if (unanswered.has(m.to)) {
      lost.push(m);
      return { ok: false as const, error: "no answer from stub", refused: false };
    }
    if (refuse.has(m.to)) return { ok: false as const, error: "rejected by stub", refused: true };
    sent.push(m);
    return { ok: true as const, id: null };
  };
  const to = (userId: string) => sent.filter((m) => m.to === `${userId}@example.test`);
  const mailerAt = (at: Date) => createMailer({ deliver, now: () => at, gapMs: 0 });
  const mailer = mailerAt(now);
  const runOnce = () => notices.sendCreditNotices({ mailer, now });
  const settingsOf = async (userId: string) =>
    (await db.query.userSettings.findFirst({ where: eq(schema.userSettings.userId, userId) }))!;
  const mailRows = (userId: string) =>
    db.select().from(schema.orbitEmails).where(eq(schema.orbitEmails.userId, userId)).orderBy(schema.orbitEmails.createdAt);
  /** Runs work that is meant to report something, and hands back the lines instead of printing them. */
  const logged = async <T>(work: () => Promise<T>): Promise<[T, string]> => {
    const { inspect } = await import("node:util");
    const real = console.error;
    const lines: string[] = [];
    console.error = (...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 6 }))).join(" "));
    try {
      return [await work(), lines.join("\n")];
    } finally {
      console.error = real;
    }
  };
  const giveBackCredits = (userId: string) =>
    db.update(schema.creditGrants).set({ microsRemaining: 2_000_000 }).where(eq(schema.creditGrants.grantKey, `${P}allow-${userId}`));
  const useUp = (userId: string) =>
    db.update(schema.creditGrants).set({ microsRemaining: 0 }).where(eq(schema.creditGrants.grantKey, `${P}allow-${userId}`));

  console.log("\nBetween the list and the send");
  await blockAddress(`${BOUNCED}@example.test`, "bounced");
  const everyone = await notices.loadCreditNoticeCandidates(now);
  const listed = everyone.filter((c) => c.user_id === FIXED);
  await giveBackCredits(FIXED);
  await notices.sendCreditNotices({ mailer, now, candidates: listed });
  check("no longer true: nothing", listed.length === 1 && to(FIXED).length === 0 && (await mailRows(FIXED)).length === 0);
  const leaving = everyone.filter((c) => c.user_id === GONE);
  await purgeUserData(GONE, { keepSettings: false });
  const without = await notices.sendCreditNotices({ mailer, now, candidates: leaving });
  check("account deleted: nothing", leaving.length === 1 && without.skipped === 1 && to(GONE).length === 0 && (await mailRows(GONE)).length === 0, without);
  check("…and it stays deleted", (await settingsOf(GONE)) === undefined);
  check("a suspended account isn't listed", !everyone.some((c) => c.user_id === SUSPENDED));

  console.log("\nThe first run");
  const first = await runOnce();
  check("80% used: one email saying 80%", to(LOW).length === 1 && /80%/.test(to(LOW)[0].subject), to(LOW).map((m) => m.subject));
  check("…that gives the reset date, the options, and says nothing is charged",
    /reset/i.test(to(LOW)[0].text) && /\$5 pack/.test(to(LOW)[0].text) && /move to Orbit Max/.test(to(LOW)[0].text) &&
      /never charges you automatically/.test(to(LOW)[0].text), to(LOW)[0].text);
  check("straight past both levels: only the 100% email", to(JUMP).length === 1 && /used up/.test(to(JUMP)[0].subject) &&
    /paused/.test(to(JUMP)[0].text), to(JUMP).map((m) => m.subject));
  check("at 100% with pack credits: now on packs, with how many", to(PACKS).length === 1 &&
    /pack credits/.test(to(PACKS)[0].subject) && /250 left/.test(to(PACKS)[0].text), to(PACKS)[0]?.text);
  check("opted out: nothing", to(OPTED_OUT).length === 0);
  check("Free: 90% used, in-app only, never an email", to(FREE).length === 0);
  check("Lifetime (no packs to offer): in-app only, never an email", to(LIFETIME).length === 0);
  check("already told by the old code this cycle: nothing", to(STAMPED).length === 0);
  check("a bounced address gets nothing", to(BOUNCED).length === 0);
  const told = await settingsOf(LOW);
  check("the old marks are still written, so going back resends nothing",
    told.creditNoticeLevel === 80 && told.creditNoticePeriodStart?.getTime() === periodStart.getTime());
  check("the record says which level", (await mailRows(LOW)).map((r) => r.occasion).join() === `${periodStart.toISOString()}:80`);
  check("Max is never offered Max", to(MAX).length === 1 && !/move to Orbit Max/.test(to(MAX)[0].text));
  // The builder itself, per plan: a pack only where the plan can buy one, the plan above only on Pro.
  const built = (plan: "free" | "orbit" | "max" | "lifetime") =>
    notices.buildCreditEmail({ level: 100, plan, grantedCredits: 150, usedCredits: 150, packCredits: 0, resetsAt: new Date("2026-11-01T00:00:00Z") }, "https://example.test/u").text;
  check("Lifetime's email (built directly) offers no pack and no plan move, only its own key",
    !/pack/i.test(built("lifetime")) && !/move to Orbit/.test(built("lifetime")) && /you can switch to your own AI key/.test(built("lifetime")), built("lifetime"));
  check("Pro's email offers a pack and Max; Max's only the pack",
    /\$5 pack/.test(built("orbit")) && /move to Orbit Max/.test(built("orbit")) && /\$5 pack/.test(built("max")) && !/move to Orbit Max/.test(built("max")));
  check("every email carries its one-click unsubscribe link",
    sent.every((m) => m.turnOffUrl?.includes("/api/credits/email/unsubscribe?token=") && m.text.includes(m.turnOffUrl) &&
      m.html.includes("Turn it off")));
  check("…and the button, through a link that remembers its email",
    sent.every((m) => m.html.includes("See your credits") && m.text.includes("/api/mail/open?") && m.text.includes("to=%2Fsettings%23settings-plan")));
  // The footer's link, which the button's can't stand in for: that one goes through /api/mail/open.
  const ownSwitch = `${getAppBaseUrl()}/settings#settings-plan`;
  check("\u201cchoose what Orbit sends you\u201d opens the page with this email's switch",
    sent.every((m) => m.html.includes(`href="${ownSwitch}"`) && m.text.includes(`Choose what Orbit sends you: ${ownSwitch}`)),
    to(LOW)[0].text);
  check("the account holds the hash of the link it was sent", (await settingsOf(LOW)).creditEmailUnsubTokenHash !== null);
  check("a refused send is counted and logged", first.failed === 1 &&
    (await db.select().from(schema.errorEvents).where(eq(schema.errorEvents.userId, REFUSED))).length === 1, first);

  console.log("\nThe next run");
  const before = sent.length;
  refuse = new Set();
  const second = await runOnce();
  check("nothing already sent this cycle goes again", sent.length - before === 1 && second.sent === 1, second);
  check("…and the refused one went through this time", to(REFUSED).length === 1);

  console.log("\nCrossing the next level");
  await db.update(schema.creditGrants).set({ microsRemaining: 0 }).where(eq(schema.creditGrants.grantKey, `${P}allow-${LOW}`));
  await runOnce();
  check("80% → 100%: the second email goes, once", to(LOW).length === 2 && /used up/.test(to(LOW)[1].subject));
  await runOnce();
  check("…and not again", to(LOW).length === 2);

  console.log("\nA new cycle");
  const nextStart = periodEnd;
  const nextEnd = new Date(periodEnd.getTime() + 30 * DAY);
  await db.insert(schema.creditGrants).values({
    ...allowance(LOW, 180), grantKey: `${P}allow-${LOW}-2`, periodStart: nextStart, periodEnd: nextEnd,
  });
  const later = new Date(nextStart.getTime() + DAY);
  await notices.sendCreditNotices({ mailer: mailerAt(later), now: later });
  check("the next cycle's 80% is emailed afresh", to(LOW).length === 3 && /80%/.test(to(LOW)[2].subject));

  console.log("\nUnsubscribing");
  const token = notices.creditEmailUnsubscribeToken(LOW);
  check("the token names its account", notices.readCreditEmailUnsubscribeToken(token) === LOW);
  check("a forged token names nobody", notices.readCreditEmailUnsubscribeToken(token.replace(/.$/, "x")) === null &&
    notices.readCreditEmailUnsubscribeToken(`${Buffer.from(LOW).toString("base64url")}.bogus`) === null);
  const { NextRequest } = await import("next/server");
  const route = await import("../src/app/api/credits/email/unsubscribe/route");
  const post = (t: string) =>
    route.POST(new NextRequest(`https://example.test/api/credits/email/unsubscribe?token=${encodeURIComponent(t)}`, { method: "POST" }));
  const turnedOff = async () => (await mailRows(LOW)).map((r) => r.turnedOffAt?.getTime() ?? null);
  check("unsubscribing turns it off", (await post(token)).status === 200 && (await settingsOf(LOW)).creditEmailEnabled === 0);
  check("turning it off is counted on the email", (await mailRows(LOW)).some((r) => r.turnedOffAt));
  const counted = await turnedOff();
  check("…on the latest one only", counted.length === 3 && counted.filter((at) => at !== null).length === 1 && counted[2] !== null, counted);
  check("…a second click is fine, and counts nothing more",
    (await post(token)).status === 200 && (await turnedOff()).join() === counted.join(), await turnedOff());
  check("…and a bad token changes nothing", (await post("nope")).status === 404);
  await db.execute(sql`ALTER TABLE orbit_emails RENAME TO orbit_emails_away`);
  await db.update(schema.userSettings).set({ creditEmailEnabled: 1 }).where(eq(schema.userSettings.userId, LOW));
  const [uncounted, missed] = await logged(() => post(token));
  await db.execute(sql`ALTER TABLE orbit_emails_away RENAME TO orbit_emails`);
  check("it works even when it can't be counted", uncounted.status === 200 && (await settingsOf(LOW)).creditEmailEnabled === 0, uncounted.status);
  check("…and the miss is reported", /route\.credits\.unsubscribe/.test(missed), missed);

  // Made last, so the runs above never see them.
  console.log("\nThe level moved on before the send");
  await db.insert(schema.userSettings).values(pro(MOVED));
  await db.insert(schema.creditGrants).values(allowance(MOVED, 180));
  const at80 = (await notices.loadCreditNoticeCandidates(now)).filter((c) => c.user_id === MOVED);
  await useUp(MOVED);
  await notices.sendCreditNotices({ mailer, now, candidates: at80 });
  check("80% when listed, used up when sent: the 80% email stays unsent", at80.length === 1 && to(MOVED).length === 0);
  await runOnce();
  check("…and the next run sends the 100% one", to(MOVED).length === 1 && /used up/.test(to(MOVED)[0].subject));
  await db.update(schema.creditGrants).set({ microsRemaining: 200_000 }).where(eq(schema.creditGrants.grantKey, `${P}allow-${MOVED}`));
  await db.insert(schema.orbitEmails).values({
    userId: MOVED, mail: "credits", mailGroup: 3, occasion: `${periodStart.toISOString()}:80`, localDay: "2026-01-01", status: "sent",
  });
  await notices.sendCreditNotices({ mailer, now, candidates: at80 });
  check("an older level never replaces a newer mark", (await settingsOf(MOVED)).creditNoticeLevel === 100);

  console.log("\nA mark that can't be saved");
  await db.insert(schema.userSettings).values(pro(STUCK));
  await db.insert(schema.creditGrants).values(allowance(STUCK, 180));
  await db.execute(sql.raw(`ALTER TABLE user_settings ADD CONSTRAINT smoke_cn_stuck CHECK (user_id <> '${STUCK}' OR credit_notice_level = 0)`));
  const [stuck, report] = await logged(runOnce);
  check("the email still counts as sent, and the run goes on", stuck.sent === 1 && stuck.failed === 0 && to(STUCK).length === 1, stuck);
  check("the lost mark is reported, without the address", /job\.credits\.notices/.test(report) && !report.includes("@"), report);
  await logged(runOnce);
  check("…and is not sent again", to(STUCK).length === 1);
  await db.execute(sql`ALTER TABLE user_settings DROP CONSTRAINT smoke_cn_stuck`);
  await runOnce();
  check("the next run that can save the mark does, without a second email",
    (await settingsOf(STUCK)).creditNoticeLevel === 80 && to(STUCK).length === 1);

  console.log("\nOne account that breaks");
  await db.insert(schema.userSettings).values(pro(AFTER));
  await db.insert(schema.creditGrants).values(allowance(AFTER, 180));
  const [good] = (await notices.loadCreditNoticeCandidates(now)).filter((c) => c.user_id === AFTER);
  const [around, aroundLog] = await logged(() =>
    notices.sendCreditNotices({ mailer, now, candidates: [{ ...good, user_id: LOW, period_start: "not a date" }, good] })
  );
  check("the ones after it still get theirs", around.sent === 1 && around.failed === 1 && to(AFTER).length === 1, around);
  check("…and it is reported in fixed words", /job\.credits\.notices/.test(aroundLog) && /RangeError/.test(aroundLog) && !/Invalid time value/.test(aroundLog), aroundLog);

  console.log("\nResend refuses for more than a day");
  await db.insert(schema.userSettings).values([pro(DOWN), pro(UNSURE)]);
  await db.insert(schema.creditGrants).values([allowance(DOWN, 180), allowance(UNSURE, 180)]);
  const hoursOn = async (userId: string, hours: number) => {
    const at = new Date(now.getTime() + hours * 3_600_000);
    const candidates = (await notices.loadCreditNoticeCandidates(at)).filter((c) => c.user_id === userId);
    return notices.sendCreditNotices({ mailer: mailerAt(at), now: at, candidates });
  };
  const marks = async (userId: string) => {
    const s = await settingsOf(userId);
    return [s.creditNoticePeriodStart?.getTime() ?? null, s.creditNoticeLevel];
  };
  refuse = new Set([`${DOWN}@example.test`]);
  for (const hours of [0, 12, 25]) await hoursOn(DOWN, hours);
  check("the account is not marked as told", (await marks(DOWN)).join() === [null, 0].join(), await marks(DOWN));
  refuse = new Set();
  const through = await hoursOn(DOWN, 50);
  check("the next run that gets through sends the email", through.sent === 1 && to(DOWN).length === 1, through);
  check("…and writes the marks", (await marks(DOWN)).join() === [periodStart.getTime(), 80].join(), await marks(DOWN));
  await hoursOn(DOWN, 52);
  check("…once", to(DOWN).length === 1);

  console.log("\nAn email that may have gone out");
  await hoursOn(UNSURE, 0);
  check("it is not marked as told while it can still be tried", lost.length === 1 && (await marks(UNSURE))[1] === 0);
  unanswered.clear();
  await hoursOn(UNSURE, 25);
  check("a day later it is not sent again", lost.length === 1 && to(UNSURE).length === 0);
  check("…and the account is marked as told", (await marks(UNSURE)).join() === [periodStart.getTime(), 80].join(), await marks(UNSURE));

  await reset();
  if (failures > 0) throw new Error(`${failures} credit-notice check(s) failed`);
  console.log("\nAll credit-notice checks passed.");
});
