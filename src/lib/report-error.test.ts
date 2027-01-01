import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { AI_ACCESS_MESSAGES, MANAGED_LIMIT_MESSAGES, MANAGED_PROVIDER_FAILURE_MESSAGE } from "@/lib/ai-access-copy";
import {
  AI_KEY_REJECTED_MESSAGE,
  MISSING_AI_API_KEY_MESSAGE,
  OFFLINE_MESSAGE,
  ReauthRequiredError,
  UserFacingError,
  aiProviderError,
} from "@/lib/errors";
import {
  GoneError,
  firstFault,
  markDatabaseOutage,
  reportAndContinue,
  reportError,
  reportUnlessQuiet,
  reportedFailure,
  theirRefusal,
} from "@/lib/report-error";
import { cleanCause } from "@/lib/user-errors/clean";
import { setErrorSaver, type ErrorToSave } from "@/lib/user-errors/hook";

// Sentry stays off: nothing here sets SENTRY_DSN.
delete process.env.SENTRY_DSN;

let warn: ReturnType<typeof mock.method>;
let error: ReturnType<typeof mock.method>;

beforeEach(() => {
  warn = mock.method(console, "warn", () => {});
  error = mock.method(console, "error", () => {});
});

afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
});

const firstArg = (spy: ReturnType<typeof mock.method>, n = 0) => String(spy.mock.calls[n]?.arguments[0]);

describe("reportError", () => {
  it("logs one greppable line and returns the 8-hex reference", () => {
    const ref = reportError(new Error("boom"), { where: "test.line" });
    assert.match(ref, /^[0-9a-f]{8}$/);
    assert.equal(error.mock.callCount(), 1);
    assert.equal(firstArg(error), `[orbit:test.line] ref=${ref}`);
  });

  it("appends the user id when given", () => {
    const ref = reportError(new Error("boom"), { where: "test.user", userId: "user_1" });
    assert.equal(firstArg(error), `[orbit:test.user] ref=${ref} user=user_1`);
  });

  it("uses console.warn for warnings", () => {
    reportError(new Error("x"), { where: "test.warnlevel", level: "warning" });
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(error.mock.callCount(), 0);
  });

  it("throttles warnings to one per minute per where, but not errors", () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const ctx = { where: "test.throttle", level: "warning" } as const;
    reportError(new Error("1"), ctx);
    reportError(new Error("2"), ctx);
    assert.equal(warn.mock.callCount(), 1);
    reportError(new Error("other"), { ...ctx, where: "test.throttle.other" });
    assert.equal(warn.mock.callCount(), 2);
    mock.timers.tick(59_000);
    reportError(new Error("3"), ctx);
    assert.equal(warn.mock.callCount(), 2);
    mock.timers.tick(2_000);
    reportError(new Error("4"), ctx);
    assert.equal(warn.mock.callCount(), 3);
    reportError(new Error("e1"), { where: "test.throttle" });
    reportError(new Error("e2"), { where: "test.throttle" });
    assert.equal(error.mock.callCount(), 2);
  });

  it("scrubs secret-looking keys from extra and truncates long strings", () => {
    reportError(new Error("x"), {
      where: "test.scrub",
      extra: { apiKey: "sk-1", accessToken: "t", password: "p", authorization: "a", cookie: "c", provider: "stripe", big: "z".repeat(600) },
    });
    const extra = error.mock.calls[0].arguments[2] as Record<string, unknown>;
    assert.deepEqual(Object.keys(extra).sort(), ["big", "provider"]);
    assert.equal(extra.provider, "stripe");
    assert.equal((extra.big as string).length, 501);
  });

  it("never throws, even if console throws", () => {
    mock.method(console, "error", () => {
      throw new Error("console is broken");
    });
    let ref = "";
    assert.doesNotThrow(() => {
      ref = reportError(new Error("x"), { where: "test.console-throws" });
    });
    assert.match(ref, /^[0-9a-f]{8}$/);
  });
});

describe("reportAndContinue", () => {
  it("reports at warning level and resolves to the fallback", async () => {
    const value = await Promise.reject(new Error("db down")).catch(reportAndContinue({ where: "test.continue" }, 0));
    assert.equal(value, 0);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(firstArg(warn), /^\[orbit:test\.continue\] ref=[0-9a-f]{8}$/);
  });

  it("says nothing of someone signed out, of what is gone, or of a refusal in Orbit's own words", async () => {
    const signedOut = Object.assign(new Error("Unauthorized"), { name: "UnauthorizedError" });
    const limited = Object.assign(new Error("Try again in 40 minutes"), { name: "RateLimitedError" });
    const planned = Object.assign(new Error("Events are part of the Orbit plan"), { name: "PaywallError" });
    for (const err of [signedOut, new GoneError("Campaign not found"), new UserFacingError("Reconnect Gmail"), limited, planned]) {
      assert.equal(await Promise.reject(err).catch(reportAndContinue({ where: "test.continue.quiet" }, null)), null);
    }
    assert.equal(warn.mock.callCount() + error.mock.callCount(), 0);
  });
});

describe("reportedFailure", () => {
  it("keeps a UserFacingError's text and does not report it", () => {
    const out = reportedFailure(new UserFacingError("Give it a title first"), "Something went wrong", { where: "test.uf" });
    assert.deepEqual(out, { error: "Give it a title first", ref: null });
    assert.equal(error.mock.callCount() + warn.mock.callCount(), 0);
  });

  it("does not report a quiet failure (offline)", () => {
    const out = reportedFailure(new Error(OFFLINE_MESSAGE), "Something went wrong", { where: "test.quiet" });
    assert.equal(out.ref, null);
    assert.equal(error.mock.callCount() + warn.mock.callCount(), 0);
  });

  it("reports an unknown fault and returns the reference beside the message", () => {
    const out = reportedFailure(new Error("kaboom"), "Could not save", { where: "test.fault" });
    assert.equal(out.error, "Could not save");
    assert.match(out.ref ?? "", /^[0-9a-f]{8}$/);
    assert.equal(error.mock.callCount(), 1);
    assert.match(firstArg(error), /^\[orbit:test\.fault\] ref=[0-9a-f]{8}$/);
  });
});

describe("reportUnlessQuiet", () => {
  it("stays quiet for user-facing and quiet failures", () => {
    assert.equal(reportUnlessQuiet(new UserFacingError("nope"), { where: "test.uq1" }), null);
    assert.equal(reportUnlessQuiet(new Error(OFFLINE_MESSAGE), { where: "test.uq2" }), null);
    assert.equal(error.mock.callCount() + warn.mock.callCount(), 0);
  });

  it("reports an AI provider that broke, whatever its message reads like", () => {
    const err = aiProviderError(Object.assign(new Error("500 Unauthorized upstream"), { status: 500 }), "Gemini");
    assert.match(reportUnlessQuiet(err, { where: "test.uq4" }) ?? "", /^[0-9a-f]{8}$/);
    const refused = aiProviderError(Object.assign(new Error("401 invalid key"), { status: 401 }), "Gemini");
    assert.equal(reportUnlessQuiet(refused, { where: "test.uq5" }), null);
  });

  it("reports a fault as a warning and returns the ref", () => {
    const ref = reportUnlessQuiet(new Error("kaboom"), { where: "test.uq3" });
    assert.match(ref ?? "", /^[0-9a-f]{8}$/);
    assert.equal(warn.mock.callCount(), 1);
  });
});

describe("firstFault", () => {
  it("passes over the refusals met before it", () => {
    const refused = aiProviderError(Object.assign(new Error("401 invalid key"), { status: 401 }), "Gemini");
    const broke = new Error("kaboom");
    assert.equal(firstFault([new UserFacingError("nope"), new GoneError("Guest not found"), refused, broke, new Error("later")]), broke);
    assert.equal(firstFault([new UserFacingError("nope"), refused]), undefined);
    assert.equal(firstFault([]), undefined);
  });
});

describe("what is saved for the admin", () => {
  let saved: ErrorToSave[];
  beforeEach(() => {
    saved = [];
    setErrorSaver((e) => saved.push(e));
  });
  afterEach(() => setErrorSaver(null));

  it("is a fault, with the code, the words, the place and the account", () => {
    const err = new Error("kaboom");
    const out = reportedFailure(err, "Couldn’t save that", { where: "test.saved", userId: "user_1" });
    assert.deepEqual(saved, [
      { err, code: out.ref, place: "test.saved", userId: "user_1", words: "Couldn’t save that", fixable: false, seen: undefined },
    ]);
    assert.equal(saved[0].err, err, "the error itself: cleaning it is the saver's work");
  });

  it("is what a caller says it answered with", () => {
    const ref = reportError(new Error("kaboom"), { where: "test.saved.words", words: "Couldn’t open that", fixable: true });
    assert.deepEqual(
      saved.map(({ code, userId, words, fixable }) => ({ code, userId, words, fixable })),
      [{ code: ref, userId: null, words: "Couldn’t open that", fixable: true }]
    );
  });

  it("is seen from the start when the caller knows that the words are read", () => {
    const where = "test.saved.seen";
    reportError(new Error("kaboom"), { where, words: "Couldn’t open that", seen: true });
    reportedFailure(new Error("kaboom"), "Couldn’t save that", { where, seen: true });
    reportedFailure(new UserFacingError("Reconnect Notion", { cause: new Error("Notion 403") }), "Couldn’t save that", { where, seen: true });
    assert.deepEqual(saved.map((e) => [e.words, e.seen]), [["Couldn’t open that", true], ["Couldn’t save that", true], ["Reconnect Notion", true]]);
  });

  it("is every warning a person was shown, not one a minute", () => {
    const slow = () => Object.assign(new Error("aborted"), { name: "TimeoutError" });
    const first = reportedFailure(slow(), "Couldn’t load that", { where: "test.saved.warning" });
    const second = reportedFailure(slow(), "Couldn’t load that", { where: "test.saved.warning" });
    assert.equal(warn.mock.callCount(), 1);
    assert.deepEqual(saved.map((e) => e.code), [first.ref, second.ref]);
    assert.equal(saved[1].words, second.error);
  });

  it("is nothing that no person was shown", async () => {
    reportError(new Error("x"), { where: "test.unsaved" });
    await Promise.reject(new Error("x")).catch(reportAndContinue({ where: "test.unsaved.continue" }, null));
    reportedFailure(new Error("x"), "Couldn’t read those notes", { where: "job.capture.parse", userId: "user_1" });
    assert.deepEqual(saved, []);
  });

  it("is nothing the person sorts out themselves", () => {
    const limited = Object.assign(new Error("Give it a minute"), { name: "RateLimitedError" });
    for (const err of [new UserFacingError("Give it a title first"), limited, new Error(OFFLINE_MESSAGE)]) {
      reportedFailure(err, "Couldn’t save that", { where: "test.unsaved.quiet" });
    }
    assert.deepEqual(saved, []);
  });

  it("is nothing while the database refuses queries", () => {
    const refused = Object.assign(new Error("Server error (HTTP status 402): quota"), { name: "NeonDbError" });
    const failed = new Error("Failed query: select 1", { cause: refused });
    const out = reportedFailure(failed, "Couldn’t save that", { where: "test.unsaved.refused" });
    assert.match(out.ref ?? "", /^[0-9a-f]{8}$/);
    reportError(markDatabaseOutage(failed), { where: "test.unsaved.refused", words: "Orbit is down" });
    assert.deepEqual(saved, []);
  });

  it("changes nothing about the answer when it goes wrong, or when nothing saves", () => {
    for (const saver of [() => { throw new Error("saver broke"); }, null]) {
      setErrorSaver(saver);
      error.mock.resetCalls();
      const out = reportedFailure(new Error("kaboom"), "Couldn’t save that", { where: "test.saved.broken" });
      assert.equal(out.error, "Couldn’t save that");
      assert.equal(firstArg(error), `[orbit:test.saved.broken] ref=${out.ref}`);
      assert.equal(error.mock.callCount(), 1);
    }
  });
});

describe("what a person can fix themselves", () => {
  let saved: ErrorToSave[];
  beforeEach(() => {
    saved = [];
    setErrorSaver((e) => saved.push(e));
  });
  afterEach(() => setErrorSaver(null));

  const FALLBACK = "Couldn’t do that";
  const NOTE = "Ada Lovelace is leaving her job";
  const failure = (err: unknown, where = "test.refused") => reportedFailure(err, FALLBACK, { where, userId: "user_1" });
  const quietly = () => assert.equal(error.mock.callCount() + warn.mock.callCount(), 0, "it is no fault of Orbit");

  it("is saved with what refused, and comes back with a code", () => {
    const cause = new Error("Notion 403 restricted_resource");
    const out = failure(new UserFacingError("Reconnect Notion", { cause }));
    assert.equal(out.error, "Reconnect Notion");
    assert.match(out.ref ?? "", /^[0-9a-f]{8}$/);
    assert.deepEqual(saved, [
      { err: cause, code: out.ref, place: "test.refused", userId: "user_1", words: "Reconnect Notion", fixable: true, seen: undefined },
    ]);
    quietly();
  });

  it("is not a check Orbit made itself, nor saved again when its cause was reported", () => {
    assert.deepEqual(failure(new UserFacingError("That doc is too long")), { error: "That doc is too long", ref: null });
    const reported = new UserFacingError("Try later", { cause: new Error("why"), ref: "a1b2c3d4" });
    assert.deepEqual(failure(reported), { error: "Try later", ref: "a1b2c3d4" });
    assert.deepEqual(saved, []);
  });

  it("is an AI provider that refused the key, the balance or the model", () => {
    const refusals: [raw: Error, words: string, cause: string][] = [
      [
        Object.assign(new Error(`401 Incorrect API key provided for "${NOTE}"`), { status: 401, code: "invalid_api_key" }),
        "OpenAI didn’t accept your API key — check it in Settings",
        "OpenAI 401 invalid_api_key",
      ],
      [
        Object.assign(new Error(`429 You exceeded your current quota: ${NOTE}`), { status: 429, code: "insufficient_quota" }),
        "OpenAI says your account is out of credit — top up with them, then try again",
        "OpenAI 429 insufficient_quota",
      ],
      [
        Object.assign(new Error(`404 The model does not exist: ${NOTE}`), { status: 404, code: "model_not_found" }),
        "That OpenAI model isn’t available — pick another in Settings",
        "OpenAI 404 model_not_found",
      ],
    ];
    for (const [raw, words, cause] of refusals) {
      saved = [];
      const out = failure(aiProviderError(raw, "OpenAI"));
      assert.equal(out.error, words);
      assert.match(out.ref ?? "", /^[0-9a-f]{8}$/);
      assert.deepEqual(saved.map((e) => [e.code, e.words, e.fixable]), [[out.ref, words, true]]);
      assert.equal(cleanCause(saved[0].err), `Error: ${cause}`);
    }
    quietly();
  });

  it("is saved without the provider’s sentence when nobody reworded it", () => {
    const raw = Object.assign(new Error(`400 API key not valid, asked about: ${NOTE}`), { status: 400, code: "bad_key" });
    assert.equal(failure(raw).error, AI_KEY_REJECTED_MESSAGE);
    assert.equal(cleanCause(saved[0].err), "Error: AI provider 400 bad_key");
    quietly();
  });

  it("is a sign-in that ended", () => {
    const err = new ReauthRequiredError("Gmail session expired", { cause: new Error("Token refresh rejected: 400 invalid_grant") });
    const out = failure(err);
    assert.equal(out.error, FALLBACK);
    assert.deepEqual(saved, [{ err, code: out.ref, place: "test.refused", userId: "user_1", words: FALLBACK, fixable: true, seen: undefined }]);
    assert.equal(
      cleanCause(saved[0].err),
      "ReauthRequiredError: Gmail session expired ← Error: Token refresh rejected: 400 invalid_grant"
    );
    quietly();
  });

  it("is not what waiting, a connection, a key of their own or their plan would fix", () => {
    const limited = Object.assign(new Error("Give it a minute"), { name: "RateLimitedError" });
    const unsaved = [
      limited,
      new Error(MISSING_AI_API_KEY_MESSAGE),
      new Error(OFFLINE_MESSAGE),
      aiProviderError(Object.assign(new Error("429 rate limit"), { status: 429 }), "OpenAI"),
      ...Object.values(MANAGED_LIMIT_MESSAGES).map((words) => new Error(words)),
      ...AI_ACCESS_MESSAGES.filter((words) => words !== MANAGED_PROVIDER_FAILURE_MESSAGE).map((words) => new Error(words)),
    ];
    for (const err of unsaved) assert.equal(failure(err).ref, null, err.message);
    assert.deepEqual(saved, []);
    quietly();
  });

  it("is not a limit of their plan, whose words are shown as they are", () => {
    const words = "You’ve reached the 500-contact limit on Free — upgrade to add more";
    const limit = Object.assign(new Error(words), { name: "PaywallError" });
    assert.deepEqual(failure(limit), { error: words, ref: null });
    assert.equal(reportUnlessQuiet(limit, { where: "test.refused" }), null);
    assert.deepEqual(saved, []);
    quietly();
  });

  it("is not being signed out, held or suspended", () => {
    const shut: [name: string, message: string][] = [
      ["UnauthorizedError", "Unauthorized"],
      ["AccountHeldError", "This account is waiting for an invitation"],
      ["AccountSuspendedError", "Account suspended"],
      ["ExtensionUnauthorizedError", "This Orbit account is suspended."],
    ];
    for (const [name, message] of shut) {
      assert.deepEqual(failure(Object.assign(new Error(message), { name })), { error: FALLBACK, ref: null }, name);
    }
    assert.deepEqual(saved, []);
    quietly();
  });

  it("is not a thing that is gone", () => {
    const gone: [name: string, message: string][] = [
      ["GoneError", "Reminder not found"],
      ["ContactNotFoundError", "Contact not found"],
      ["SurfaceHiddenError", "That page is not available"],
    ];
    for (const [name, message] of gone) {
      const err = Object.assign(new Error(message), { name });
      assert.deepEqual(failure(err), { error: FALLBACK, ref: null }, name);
      assert.equal(reportUnlessQuiet(err, { where: "test.gone", words: FALLBACK }), null, name);
    }
    assert.deepEqual(saved, []);
    quietly();
  });

  it("is not Orbit’s own AI: that is a fault", () => {
    const missing = aiProviderError(Object.assign(new Error("404 model not found"), { status: 404 }), "Anthropic");
    for (const err of [new Error(MANAGED_PROVIDER_FAILURE_MESSAGE), Object.assign(missing, { onOrbitsKey: true })]) {
      saved = [];
      warn.mock.resetCalls();
      const out = failure(err, `test.ours.${saved.length}.${err.message.length}`);
      assert.equal(out.error, err.message);
      assert.deepEqual(saved.map((e) => [e.code, e.fixable]), [[out.ref, false]]);
      assert.equal(warn.mock.callCount(), 1);
    }
  });

  it("is not an AI provider that broke, whatever its message reads like", () => {
    const broke: [raw: Error, words: string][] = [
      [Object.assign(new Error("503 The model is overloaded"), { status: 503 }), "That Gemini model isn’t available — pick another in Settings"],
      [Object.assign(new Error("500 Unauthorized upstream"), { status: 500 }), "Gemini didn’t accept your API key — check it in Settings"],
    ];
    for (const [raw, words] of broke) {
      saved = [];
      warn.mock.resetCalls();
      const err = aiProviderError(raw, "Gemini");
      const out = failure(err, `test.broke.${raw.message}`);
      assert.equal(out.error, words, "what the person reads stays");
      assert.equal(theirRefusal(err, words), null);
      assert.deepEqual(saved.map((e) => [e.code, e.fixable]), [[out.ref, false]]);
      assert.equal(warn.mock.callCount(), 1);
    }
  });

  it("changes nothing while a background job runs", () => {
    const refused = new UserFacingError("Reconnect Notion", { cause: new Error("Notion 401") });
    assert.deepEqual(failure(refused, "job.capture.parse"), { error: "Reconnect Notion", ref: null });
    const key = aiProviderError(Object.assign(new Error("401 invalid x-api-key"), { status: 401 }), "Anthropic");
    assert.equal(failure(key, "job.capture.parse").ref, null);
    assert.deepEqual(saved, []);
    quietly();
  });

  it("answers the same when saving goes wrong", () => {
    setErrorSaver(() => {
      throw new Error("saver broke");
    });
    const out = failure(new UserFacingError("Reconnect Notion", { cause: new Error("Notion 401") }));
    assert.equal(out.error, "Reconnect Notion");
  });

  it("can be told from a fault by whoever keeps the words", () => {
    const cause = new Error("Notion 401");
    assert.equal(theirRefusal(new UserFacingError("Reconnect Notion", { cause }), "Reconnect Notion"), cause);
    assert.equal(theirRefusal(new UserFacingError("Too long"), "Too long"), null);
    assert.equal(theirRefusal(new Error("kaboom"), FALLBACK), null);
  });
});
