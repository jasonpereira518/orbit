import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { takeRef, takeThrown } from "@/lib/error-ref";
import {
  ReauthRequiredError,
  UserFacingError,
  aiProviderError,
  asActionResult,
  classifyAiError,
  friendlyError,
  isUserFacingError,
  splitWords,
  storedWords,
} from "@/lib/errors";
import { installBrowser } from "@/lib/test-support/external-store-harness";
import { cleanCause } from "@/lib/user-errors/clean";
import { setErrorSaver, type ErrorToSave } from "@/lib/user-errors/hook";

describe("asActionResult", () => {
  it("wraps a returned value", async () => {
    assert.deepEqual(await asActionResult(async () => 42), { ok: true, value: 42 });
  });

  it("turns a UserFacingError into data, keeping the message", async () => {
    const result = await asActionResult(async () => {
      throw new UserFacingError("Give it a title first");
    });
    assert.deepEqual(result, { ok: false, error: "Give it a title first" });
  });

  it("turns a PaywallError (matched by name) into data", async () => {
    const paywall = Object.assign(new Error("Upgrade to add more"), { name: "PaywallError" });
    const result = await asActionResult(async () => {
      throw paywall;
    });
    assert.deepEqual(result, { ok: false, error: "Upgrade to add more" });
  });

  it("rethrows anything else untouched", async () => {
    const boom = new Error("db exploded");
    await assert.rejects(
      asActionResult(async () => {
        throw boom;
      }),
      (err) => err === boom
    );
  });
});

describe("isUserFacingError", () => {
  it("matches by name so a second module instance still counts", () => {
    const foreign = Object.assign(new Error("x"), { name: "UserFacingError" });
    assert.equal(isUserFacingError(foreign), true);
    assert.equal(isUserFacingError(new Error("x")), false);
    assert.equal(isUserFacingError("x"), false);
  });
});

describe("friendlyError", () => {
  it("shows a UserFacingError verbatim", () => {
    assert.equal(friendlyError(new UserFacingError("Connect Gmail first"), "fallback"), "Connect Gmail first");
  });

  it("never leaks a raw error message", () => {
    const text = friendlyError(new Error("ECONNRESET at 10.0.0.1:5432"), "Something went wrong");
    assert.equal(text.includes("10.0.0.1"), false);
  });
});

describe("codes stay out of the words", () => {
  let env: ReturnType<typeof installBrowser>;
  beforeEach(() => {
    env = installBrowser();
  });
  afterEach(() => env.restore());

  const digested = Object.assign(
    new Error("An error occurred in the Server Components render. The specific message is omitted in production builds"),
    { digest: "517068523" },
  );

  it("keeps a digest beside the words, not in them", () => {
    assert.equal(friendlyError(digested, "Couldn’t save that"), "Couldn’t save that");
    assert.equal(takeRef("Couldn’t save that"), "517068523");
  });

  it("does not lend one error’s code to the next one with the same words", () => {
    friendlyError(digested, "Couldn’t save that");
    friendlyError(new Error("boom"), "Couldn’t save that");
    assert.equal(takeRef("Couldn’t save that"), null);
  });

  it("holds a UserFacingError’s code under its own message", () => {
    friendlyError(new UserFacingError("Try later", { ref: "a1b2c3d4" }), "x");
    assert.equal(takeRef("Try later"), "a1b2c3d4");
  });

  it("holds what was thrown for an admin, whatever it was", () => {
    const said = (err: unknown) => takeThrown(friendlyError(err, "Couldn’t save that"));
    assert.equal(said(new TypeError("x is undefined")), "TypeError: x is undefined");
    assert.equal(said("boom"), "boom");
    assert.equal(said({ message: "boom" }), "boom");
    assert.equal(said(new Error("")), "Error");
    for (const nothing of [null, undefined, {}, ""]) assert.equal(said(nothing), null);
    assert.equal(said(new Error("a".repeat(2_000)))?.length, 500);
  });

  it("keeps the code out of it", () => {
    const words = friendlyError(new UserFacingError("Try later (ref a1b2c3d4)"), "x");
    assert.equal(takeThrown(words), "UserFacingError: Try later");
  });

  it("does not lend what one error threw to the next one with the same words", () => {
    friendlyError(new Error("boom"), "Couldn’t save that");
    friendlyError(null, "Couldn’t save that");
    assert.equal(takeThrown("Couldn’t save that"), null);
  });

  it("strips the code from words stored with one", () => {
    assert.equal(storedWords("Couldn’t read that file (ref a1b2c3d4)"), "Couldn’t read that file");
    assert.equal(storedWords(null), null);
  });

  it("splits a title from its detail at the first connector", () => {
    assert.deepEqual(splitWords("Couldn’t save that — try again?"), { title: "Couldn’t save that", detail: "Try again?" });
    assert.deepEqual(splitWords("Up to 3 files"), { title: "Up to 3 files", detail: null });
    assert.deepEqual(splitWords("A — b — c"), { title: "A", detail: "B — c" });
  });

  it("keeps the cause of a UserFacingError", () => {
    const cause = new Error("401");
    assert.equal(new UserFacingError("Reconnect Google", { cause }).cause, cause);
  });

  it("returns the code with an action’s failure", async () => {
    assert.deepEqual(
      await asActionResult(async () => {
        throw new UserFacingError("Try later", { ref: "a1b2c3d4" });
      }),
      { ok: false, error: "Try later", ref: "a1b2c3d4" },
    );
  });
});

describe("an action a service refused", () => {
  let saved: ErrorToSave[];
  beforeEach(() => {
    saved = [];
    setErrorSaver((e) => saved.push(e));
  });
  afterEach(() => setErrorSaver(null));

  const failWith = (err: unknown, ...rest: [where?: string, userId?: string | null]) =>
    asActionResult(async () => {
      throw err;
    }, ...rest);

  it("is saved as something the person can fix, and answers with its code", async () => {
    const cause = new Error("Notion 401 unauthorized");
    const result = await failWith(new UserFacingError("Reconnect Notion", { cause }), "notion.pickable", "user_1");
    assert.equal(result.ok, false);
    const { ref } = result as { ref?: string | null };
    assert.match(ref ?? "", /^[0-9a-f]{8}$/);
    assert.deepEqual(result, { ok: false, error: "Reconnect Notion", ref });
    assert.deepEqual(saved, [
      { err: cause, code: ref, place: "action.notion.pickable", userId: "user_1", words: "Reconnect Notion", fixable: true },
    ]);
  });

  it("is saved without a place or an account when the caller gave none", async () => {
    await failWith(new UserFacingError("Reconnect Notion", { cause: new Error("Notion 401") }));
    assert.deepEqual(saved.map(({ place, userId }) => ({ place, userId })), [{ place: "action", userId: null }]);
  });

  it("is not a check Orbit made, a limit, a plan, or a fault that was already reported", async () => {
    const named = (name: string) => Object.assign(new Error("Not now"), { name, cause: new Error("why") });
    assert.deepEqual(await failWith(new UserFacingError("Not now"), "x"), { ok: false, error: "Not now" });
    assert.deepEqual(await failWith(named("RateLimitedError"), "x"), { ok: false, error: "Not now" });
    assert.deepEqual(await failWith(named("PaywallError"), "x"), { ok: false, error: "Not now" });
    assert.deepEqual(await failWith(new UserFacingError("Not now", { cause: new Error("why"), ref: "a1b2c3d4" }), "x"), {
      ok: false,
      error: "Not now",
      ref: "a1b2c3d4",
    });
    assert.deepEqual(saved, []);
  });
});

describe("what an AI provider refused with", () => {
  const NOTE = "Ada Lovelace is leaving her job";
  /** As each provider's own library throws it. */
  const gemini = (status: number, error: object) =>
    Object.assign(new Error(JSON.stringify({ error: { code: status, message: NOTE, ...error } })), { name: "ApiError", status });
  const REFUSALS: [provider: string, err: unknown, kind: string, cause: string][] = [
    [
      "OpenAI",
      Object.assign(new Error(`429 You exceeded your current quota: "${NOTE}"`), {
        status: 429,
        code: "insufficient_quota",
        type: "insufficient_quota",
        error: { message: NOTE },
      }),
      "quota",
      "OpenAI 429 insufficient_quota",
    ],
    [
      "Anthropic",
      Object.assign(new Error(`401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key ${NOTE}"}}`), {
        status: 401,
        type: "authentication_error",
      }),
      "auth",
      "Anthropic 401 authentication_error",
    ],
    [
      "Gemini",
      gemini(400, { message: `API key not valid. ${NOTE}`, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] }),
      "auth",
      "Gemini 400 INVALID_ARGUMENT API_KEY_INVALID",
    ],
    ["Gemini", gemini(404, { message: `model not found: ${NOTE}`, status: "NOT_FOUND" }), "model_unavailable", "Gemini 404 NOT_FOUND"],
    ["OpenRouter", Object.assign(new Error(`402 ${NOTE}`), { status: 402, code: 402 }), "quota", "OpenRouter 402"],
    ["OpenAI", Object.assign(new Error(NOTE), { name: "TimeoutError" }), "timeout", "OpenAI TimeoutError"],
    ["OpenAI", NOTE, "other", "OpenAI"],
  ];

  it("is its name, the status and its short code, never its sentence", () => {
    for (const [provider, err, kind, cause] of REFUSALS) {
      const reworded = aiProviderError(err, provider);
      assert.equal((reworded.cause as Error).message, cause);
      assert.equal(classifyAiError(reworded), kind, "the kind is read from the words, as before");
      const everything = `${reworded.stack} ${(reworded.cause as Error).stack} ${cleanCause(reworded)}`;
      assert.ok(!everything.includes("Lovelace"), everything);
    }
  });

  it("takes no code out of what a person wrote", () => {
    const quoting = gemini(400, { message: 'bad request: {"status":"SECRET_PROJECT","reason":"ADA_LOVELACE"}', status: "INVALID_ARGUMENT" });
    assert.equal((aiProviderError(quoting, "Gemini").cause as Error).message, "Gemini 400 INVALID_ARGUMENT");
    const sentence = Object.assign(new Error("400"), { status: 400, code: NOTE, type: "x".repeat(80) });
    assert.equal((aiProviderError(sentence, "OpenAI").cause as Error).message, "OpenAI 400");
  });
});

describe("ReauthRequiredError", () => {
  it("can say what refused the sign-in", () => {
    const cause = new Error("Token refresh rejected: 400 invalid_grant");
    assert.equal(new ReauthRequiredError("Gmail session expired", { cause }).cause, cause);
    assert.equal("cause" in new ReauthRequiredError("Gmail session expired"), false);
  });
});
