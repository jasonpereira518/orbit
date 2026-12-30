/**
 * The public-form and account Server Actions check their arguments' shape before anything runs
 * (batch 3 of the action input-validation plan). Several of these take no sign-in at all (the
 * contact form, the waitlist join, its name step, its share counter, the feature poll), so a
 * malformed post must be refused BEFORE the per-IP limiter: junk must not spend a rate token.
 *
 * For each action: a well-formed call still behaves as before (the positive control, so a
 * refusal below means the input was judged, not that the action refuses everything), and
 * malformed ones (an extra key, a wrong type, an oversized value, a value outside a closed set)
 * are refused, change no rows (the rate-limit buckets included), make no outbound request, and
 * are not reported as a fault.
 *
 * What "refused" looks like follows each action's own convention:
 *   - the public forms, the poll and the feedback actions return `{ ok: false, message }`;
 *   - `deleteMyAccount` (asActionResult) and `saveAboutYou` return `{ ok: false, error }`;
 *   - the onboarding actions throw a `UserFacingError`;
 *   - the share counter answers nothing either way, as it always has.
 *
 * Runs as `demo-user` (no Clerk keys), the same way `smoke-action-malformed-input.ts` does.
 *
 * Run: npx tsx scripts/smoke-action-input-public-account.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "../src/db";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { setBotCheckForTests } from "../src/lib/bot-check";
import { ensureUserSettings } from "../src/lib/user-settings";
import { submitContactMessage } from "../src/actions/contact";
import { joinInterestList, recordWaitlistShare, saveInterestListName } from "../src/actions/interest-list";
import { setPollStars } from "../src/actions/waitlist-poll";
import { sendFeedbackMessage, submitFeedback } from "../src/actions/feedback";
import { deleteMyAccount } from "../src/actions/account";
import { saveAboutYou } from "../src/actions/about-you";
import { completeOnboarding, resetOnboarding } from "../src/actions/onboarding";

// `after()` only works inside a request; run its callback inline. The real module objects (not
// ESM namespaces): the app reads these properties at call time.
const req = createRequire(__filename);
(req("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  void Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {});
};
(req("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
(req("next/headers") as { headers: () => Promise<Headers> }).headers = async () =>
  new Headers({ "user-agent": "smoke", "x-forwarded-for": "203.0.113.7" });
const cookieJar = new Map<string, string>();
(req("next/headers") as { cookies: () => Promise<unknown> }).cookies = async () => ({
  get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  set: (name: string, value: string) => void cookieJar.set(name, value),
});
// BotID answers "human" here; the bot path is not what this smoke is about.
setBotCheckForTests(async () => false);

// Every outbound request is recorded and refused: a refusal must make none.
let outbound = 0;
globalThis.fetch = (async () => {
  outbound++;
  throw new Error("smoke: no network");
}) as typeof fetch;

const USER = "demo-user";
const LONG = "x".repeat(20_001);
let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A fault report is a console.error line; collect them per call. Input refusals are warnings.
const realError = console.error;
let faults: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = () => {};

/** Everything these actions could change, the rate-limit buckets included, as one string. */
async function state() {
  const db = await getDb();
  const q = async (query: ReturnType<typeof sql>) => rowsOf<Record<string, unknown>>(await db.execute(query));
  const [buckets, signups, votes, reports, messages, settings, goals] = await Promise.all([
    q(sql`SELECT bucket, count FROM rate_limit_buckets ORDER BY bucket`),
    q(sql`SELECT id, first_name, last_name FROM interest_list_signups ORDER BY id`),
    q(sql`SELECT voter_key, stars FROM waitlist_poll_votes ORDER BY voter_key`),
    q(sql`SELECT id FROM feedback WHERE user_id = ${USER} ORDER BY id`),
    q(sql`SELECT count(*)::int AS n FROM feedback_messages`),
    q(sql`SELECT * FROM user_settings WHERE user_id = ${USER}`),
    q(sql`SELECT id FROM user_goals WHERE user_id = ${USER} ORDER BY id`),
  ]);
  return JSON.stringify({ buckets, signups, votes, reports, messages, settings, goals });
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}

const CONVENTION = {
  message: {
    test: (o: Outcome) => {
      const v = o.value as { ok?: boolean; message?: string } | undefined;
      return o.threw === undefined && v?.ok === false && v.message === INVALID_INPUT_MESSAGE;
    },
    says: `returns { ok: false, message: "${INVALID_INPUT_MESSAGE}" }`,
  },
  error: {
    test: (o: Outcome) => {
      const v = o.value as { ok?: boolean; error?: string } | undefined;
      return o.threw === undefined && v?.ok === false && v.error === INVALID_INPUT_MESSAGE;
    },
    says: `returns { ok: false, error: "${INVALID_INPUT_MESSAGE}" }`,
  },
  throws: {
    test: (o: Outcome) => o.threw instanceof Error && o.threw.message === INVALID_INPUT_MESSAGE,
    says: `throws "${INVALID_INPUT_MESSAGE}"`,
  },
  silent: {
    test: (o: Outcome) => o.threw === undefined && o.value === undefined,
    says: "answers nothing",
  },
} as const;

/** One malformed call: refused per the action's convention, no writes, no fetch, no fault. */
async function malformed(label: string, convention: keyof typeof CONVENTION, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  const sentBefore = outbound;
  const outcome = await attempt(call);
  const after = await state();
  const { test, says } = CONVENTION[convention];
  check(`${label}: ${says}`, test(outcome), {
    threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw,
    value: outcome.value,
  });
  check(`${label}: no row changed (rate buckets included)`, before === after);
  check(`${label}: no outbound request`, outbound === sentBefore, { requests: outbound - sentBefore });
  check(`${label}: not reported as a fault`, faults.length === 0, faults);
}

/** A well-formed call: whatever the action answers, it is not the generic input refusal. */
async function wellFormed(label: string, call: () => Promise<unknown>, ok: (value: unknown) => boolean) {
  faults = [];
  const outcome = await attempt(call);
  check(`${label}: well-formed input gets past the schema`, outcome.threw === undefined && ok(outcome.value), {
    threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw,
    value: outcome.value,
  });
}

const notGeneric = (v: unknown) => {
  const r = v as { message?: string; error?: string } | undefined;
  return r?.message !== INVALID_INPUT_MESSAGE && r?.error !== INVALID_INPUT_MESSAGE;
};

async function main() {
  await ensureUserSettings(USER);

  console.log("\nsubmitContactMessage (public)");
  const contact = {
    name: "Ada Lovelace",
    email: "ada@example.com",
    topic: "idea" as const,
    message: "A long enough message for the contact form to accept.",
    website: "",
    elapsedMs: 10_000,
  };
  // No inbox configured in a smoke, so a good submission stops at "isn't wired up": past the
  // schema, before the limiter. A too-short message still gets its field error.
  await wellFormed("submitContactMessage", () => submitContactMessage(contact), (v) => {
    const r = v as { ok: boolean; message?: string };
    return r.ok === false && /wired up/.test(r.message ?? "");
  });
  await wellFormed("submitContactMessage(short message)", () => submitContactMessage({ ...contact, message: "hi" }), (v) =>
    Boolean((v as { fieldErrors?: Record<string, string> }).fieldErrors?.message)
  );
  await malformed("submitContactMessage(extra key)", "message", () =>
    submitContactMessage({ ...contact, userId: "someone-else" } as never)
  );
  await malformed("submitContactMessage(elapsedMs: string)", "message", () =>
    submitContactMessage({ ...contact, elapsedMs: "10000" } as never)
  );
  await malformed("submitContactMessage(message: oversized)", "message", () =>
    submitContactMessage({ ...contact, message: LONG })
  );
  await malformed("submitContactMessage(topic: unknown)", "message", () =>
    submitContactMessage({ ...contact, topic: "billing" } as never)
  );
  await malformed("submitContactMessage(not an object)", "message", () => submitContactMessage("hello" as never));

  console.log("\njoinInterestList / saveInterestListName / recordWaitlistShare (public)");
  const join = { email: "smoke-join@example.com", website: "", elapsedMs: 5_000, sessionId: null };
  let shareToken = "";
  await wellFormed("joinInterestList", () => joinInterestList(join), (v) => {
    const r = v as { ok: boolean; ticket?: { shareToken: string } };
    shareToken = r.ticket?.shareToken ?? "";
    return r.ok === true && shareToken.length > 0;
  });
  await malformed("joinInterestList(extra key)", "message", () =>
    joinInterestList({ ...join, referrerUserId: "u1" } as never)
  );
  await malformed("joinInterestList(email: number)", "message", () => joinInterestList({ ...join, email: 7 } as never));
  await malformed("joinInterestList(email: oversized)", "message", () => joinInterestList({ ...join, email: LONG }));
  await malformed("joinInterestList(ref: null)", "message", () => joinInterestList({ ...join, ref: null } as never));

  const name = { shareToken, firstName: "Ada", lastName: "Lovelace" };
  await wellFormed("saveInterestListName", () => saveInterestListName(name), (v) => (v as { ok: boolean }).ok === true);
  await malformed("saveInterestListName(extra key)", "message", () =>
    saveInterestListName({ ...name, email: "x@example.com" } as never)
  );
  await malformed("saveInterestListName(firstName: oversized)", "message", () =>
    saveInterestListName({ ...name, firstName: LONG })
  );
  await malformed("saveInterestListName(lastName: missing)", "message", () =>
    saveInterestListName({ shareToken, firstName: "Ada" } as never)
  );

  await wellFormed("recordWaitlistShare", () => recordWaitlistShare({ shareToken, channel: "copy" }), (v) => v === undefined);
  await malformed("recordWaitlistShare(channel: unknown)", "silent", () =>
    recordWaitlistShare({ shareToken, channel: "carrier-pigeon" })
  );
  await malformed("recordWaitlistShare(extra key)", "silent", () =>
    recordWaitlistShare({ shareToken, channel: "copy", signupId: "x" } as never)
  );
  await malformed("recordWaitlistShare(shareToken: number)", "silent", () =>
    recordWaitlistShare({ shareToken: 42, channel: "copy" } as never)
  );

  console.log("\nsetPollStars (public)");
  await wellFormed("setPollStars", () => setPollStars({ allocation: { events: 1 }, me: null }), (v) =>
    (v as { ok: boolean }).ok === true
  );
  await malformed("setPollStars(extra key)", "message", () =>
    setPollStars({ allocation: { events: 1 }, me: null, budget: 99 } as never)
  );
  await malformed("setPollStars(stars: fraction)", "message", () => setPollStars({ allocation: { events: 1.5 } as never }));
  await malformed("setPollStars(stars: string)", "message", () => setPollStars({ allocation: { events: "3" } as never }));
  await malformed("setPollStars(allocation: list)", "message", () => setPollStars({ allocation: [1, 2] as never }));
  await malformed("setPollStars(me: oversized)", "message", () => setPollStars({ allocation: {}, me: LONG }));

  console.log("\nsubmitFeedback / sendFeedbackMessage");
  const report = { text: "The constellation flickers on resize.", subject: "Flicker", area: undefined, screenshots: [] };
  let reportId = "";
  await wellFormed("submitFeedback", () => submitFeedback(report), (v) => {
    const r = v as { ok: boolean; id?: string };
    reportId = r.id ?? "";
    return r.ok === true && reportId.length > 0;
  });
  await wellFormed("submitFeedback(empty note)", () => submitFeedback({ ...report, text: " " }), (v) => {
    const r = v as { ok: boolean; message?: string };
    return r.ok === false && r.message === "Add a note before sending.";
  });
  await malformed("submitFeedback(extra key)", "message", () => submitFeedback({ ...report, plan: "pro" } as never));
  await malformed("submitFeedback(text: oversized)", "message", () => submitFeedback({ ...report, text: LONG }));
  await malformed("submitFeedback(theme: unknown)", "message", () => submitFeedback({ ...report, theme: "sepia" } as never));
  await malformed("submitFeedback(screenshot extra key)", "message", () =>
    submitFeedback({ ...report, screenshots: [{ dataUrl: "data:image/png;base64,AA", url: "x" }] } as never)
  );

  await wellFormed("sendFeedbackMessage", () => sendFeedbackMessage(reportId, "Still happening."), notGeneric);
  await malformed("sendFeedbackMessage(body: number)", "message", () => sendFeedbackMessage(reportId, 42 as never));
  await malformed("sendFeedbackMessage(body: oversized)", "message", () => sendFeedbackMessage(reportId, LONG));
  await malformed("sendFeedbackMessage(screenshot wrong type)", "message", () =>
    sendFeedbackMessage(reportId, "hi", [{ dataUrl: 7 }])
  );
  if (reportId) {
    const db = await getDb();
    await db.execute(sql`DELETE FROM feedback WHERE id = ${reportId}`);
  }

  console.log("\ndeleteMyAccount (malformed only)");
  // The right shape with the wrong words still gets the action's own message: past the schema.
  await wellFormed("deleteMyAccount(wrong words)", () => deleteMyAccount({ confirmation: "no thanks" }), (v) => {
    const r = v as { ok: boolean; error?: string };
    return r.ok === false && /to confirm/.test(r.error ?? "");
  });
  await malformed("deleteMyAccount(extra key)", "error", () =>
    deleteMyAccount({ confirmation: "delete my account", userId: "someone-else" } as never)
  );
  await malformed("deleteMyAccount(confirmation: number)", "error", () => deleteMyAccount({ confirmation: 1 } as never));
  await malformed("deleteMyAccount(confirmation: oversized)", "error", () => deleteMyAccount({ confirmation: LONG }));
  {
    const db = await getDb();
    const [row] = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM user_settings WHERE user_id = ${USER}`)
    );
    check("deleteMyAccount: the account still exists", row?.n === 1, row);
  }

  console.log("\nsaveAboutYou");
  const about = {
    aim: null,
    timeline: null,
    field: null,
    companies: [],
    schools: [],
    majors: [],
    headline: null,
    goalSentence: null,
    selfIntro: null,
    edited: { headline: false, majors: false, selfIntro: false },
    prefill: null,
  };
  await wellFormed("saveAboutYou", () => saveAboutYou(about), (v) => (v as { ok: boolean }).ok === true);
  await malformed("saveAboutYou(extra key)", "error", () => saveAboutYou({ ...about, plan: "pro" } as never));
  await malformed("saveAboutYou(aim: unknown)", "error", () => saveAboutYou({ ...about, aim: "world-domination" } as never));
  await malformed("saveAboutYou(companies: oversized list)", "error", () =>
    saveAboutYou({ ...about, companies: Array.from({ length: 51 }, () => "Acme") })
  );
  await malformed("saveAboutYou(prefill extra key)", "error", () =>
    saveAboutYou({
      ...about,
      prefill: { headline: null, role: null, location: null, summary: null, schools: [], majors: [], verified: true },
    } as never)
  );

  console.log("\ncompleteOnboarding / resetOnboarding");
  await wellFormed("resetOnboarding", () => resetOnboarding({ path: "quick" }), (v) => (v as { ok: boolean }).ok === true);
  {
    const db = await getDb();
    const [row] = rowsOf<{ path: string | null }>(
      await db.execute(sql`SELECT onboarding_path AS path FROM user_settings WHERE user_id = ${USER}`)
    );
    check("resetOnboarding: a known path is stored", row?.path === "quick", row);
  }
  await malformed("resetOnboarding(path: unknown)", "throws", () => resetOnboarding({ path: "<script>" } as never));
  await malformed("resetOnboarding(extra key)", "throws", () => resetOnboarding({ path: "tour", step: "done" } as never));
  await wellFormed("completeOnboarding", () => completeOnboarding({ finished: false }), (v) => (v as { ok: boolean }).ok === true);
  await malformed("completeOnboarding(finished: string)", "throws", () => completeOnboarding({ finished: "yes" } as never));
  await malformed("completeOnboarding(extra key)", "throws", () =>
    completeOnboarding({ finished: true, plan: "pro" } as never)
  );

  console.error = realError;
  setBotCheckForTests(null);
  if (failures) {
    console.log(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll public-form and account action input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});
