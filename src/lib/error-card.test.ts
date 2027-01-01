import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  AI_ACCESS_MESSAGES,
  MANAGED_LIMIT_MESSAGES,
  MANAGED_PROVIDER_FAILURE_MESSAGE,
} from "@/lib/ai-access-copy";
import { createErrorCard, isCard, ownLines, type Problem } from "@/lib/error-card";
import {
  AI_KEY_REJECTED_MESSAGE,
  DATABASE_OUTAGE_MESSAGE,
  MISSING_AI_API_KEY_MESSAGE,
  OFFLINE_MESSAGE,
  TIMEOUT_MESSAGE,
  UserFacingError,
  aiFixFor,
  friendlyError,
} from "@/lib/errors";
import type { TellResult } from "@/lib/tell-jason";
import { installBrowser } from "@/lib/test-support/external-store-harness";

let env: ReturnType<typeof installBrowser>;
beforeEach(() => {
  env = installBrowser();
});
afterEach(() => env.restore());

const retry = async () => {};
const button = (problem: Problem) => createErrorCard(problem).view().button;

/** A `tellJason` that records what it was given and answers as told. */
function recorder(result: TellResult = { sent: true }) {
  const sent: { words: string; ref?: string | null }[] = [];
  const send = async (problem: { words: string; ref?: string | null }) => {
    sent.push(problem);
    return result;
  };
  return { sent, send };
}

/** A retry that rejects with `err`, counting its calls. */
function failing(err: unknown) {
  const calls = { count: 0 };
  const run = async () => {
    calls.count++;
    throw err;
  };
  return { calls, run };
}

describe("aiFixFor", () => {
  it("sends running out of credits to the plan", () => {
    for (const plan of ["free", "orbit", "max"] as const) {
      assert.equal(aiFixFor(MANAGED_LIMIT_MESSAGES[plan]), "plan");
    }
  });

  it("sends every other AI problem the person can fix to AI settings", () => {
    const planWords: string[] = [MANAGED_LIMIT_MESSAGES.free, MANAGED_LIMIT_MESSAGES.orbit, MANAGED_LIMIT_MESSAGES.max];
    const elsewhere = [...planWords, MANAGED_PROVIDER_FAILURE_MESSAGE];
    for (const words of AI_ACCESS_MESSAGES.filter((m) => !elsewhere.includes(m))) {
      assert.equal(aiFixFor(words), "ai-settings", words);
    }
    assert.equal(aiFixFor(MISSING_AI_API_KEY_MESSAGE), "ai-settings");
    assert.equal(aiFixFor(AI_KEY_REJECTED_MESSAGE), "ai-settings");
    assert.equal(aiFixFor("Gemini didn’t accept your API key — check it in Settings"), "ai-settings");
    assert.equal(aiFixFor("Anthropic says your account is out of credit — top up with them, then try again"), "ai-settings");
    assert.equal(aiFixFor("That OpenRouter model isn’t available — pick another in Settings"), "ai-settings");
  });

  it("offers no fix when it is Orbit’s own AI that didn’t answer", () => {
    assert.equal(aiFixFor(MANAGED_PROVIDER_FAILURE_MESSAGE), null);
    assert.equal(button({ words: MANAGED_PROVIDER_FAILURE_MESSAGE })?.kind, "tell");
    assert.equal(button({ words: MANAGED_PROVIDER_FAILURE_MESSAGE, retry })?.kind, "retry");
  });

  it("leaves alone what waiting fixes, and anything not word for word", () => {
    assert.equal(aiFixFor("OpenAI hit its rate limit — give it a moment and try again"), null);
    assert.equal(aiFixFor("OpenAI timed out — try again, or ask something shorter"), null);
    assert.equal(aiFixFor("Couldn’t create that API key"), null);
    assert.equal(aiFixFor(`${MISSING_AI_API_KEY_MESSAGE} now`), null);
  });
});

describe("which button", () => {
  it("offers Tell Jason when there is nothing else to do", () => {
    assert.deepEqual(button({ words: "Couldn’t open that" }), { kind: "tell", label: "Tell Jason" });
    assert.equal(button({ words: "Couldn’t open that", report: false }), null);
    assert.equal(button({ words: TIMEOUT_MESSAGE })?.kind, "tell");
  });

  it("offers Try again when it may work next time", () => {
    assert.deepEqual(button({ words: "Couldn’t open that", retry }), { kind: "retry", label: "Try again" });
    assert.equal(button({ words: TIMEOUT_MESSAGE, retry })?.kind, "retry");
  });

  it("offers nothing that couldn’t be sent", () => {
    assert.equal(button({ words: OFFLINE_MESSAGE, retry }), null);
    assert.equal(button({ words: DATABASE_OUTAGE_MESSAGE }), null);
  });

  it("offers the fix when the person can fix it", () => {
    assert.deepEqual(button({ words: MISSING_AI_API_KEY_MESSAGE }), {
      kind: "fix",
      label: "Open AI settings",
      href: "/settings#settings-ai",
    });
    assert.equal(button({ words: "OpenAI didn’t accept your API key — check it in Settings" })?.label, "Open AI settings");
    assert.equal(
      button({ words: "OpenAI says your account is out of credit — top up with them, then try again" })?.label,
      "Open AI settings"
    );
    assert.deepEqual(button({ words: MANAGED_LIMIT_MESSAGES.free }), {
      kind: "fix",
      label: "See plans and credits",
      href: "/settings#settings-plan",
    });
    // Orbit's own API keys, not AI.
    assert.equal(button({ words: "Couldn’t create that API key" })?.kind, "tell");
  });

  it("offers the same with a code as without one", () => {
    const failures: Problem[] = [
      { words: AI_KEY_REJECTED_MESSAGE },
      { words: "OpenAI says your account is out of credit — top up with them, then try again" },
      { words: "That Gemini model isn’t available — pick another in Settings", retry },
      { words: "Notion signed Orbit out — reconnect it" },
      { words: "Notion signed Orbit out — reconnect it", fix: { label: "Reconnect Notion", onPress: () => {} } },
      { words: "Couldn’t read that photo — try a clearer, better-lit shot", retry },
      { words: "That file is gone or can’t be opened", report: false },
    ];
    for (const failure of failures) {
      const { button: without } = createErrorCard({ ...failure, ref: null }).view();
      assert.deepEqual(createErrorCard({ ...failure, ref: "a1b2c3d4" }).view().button, without, failure.words);
    }
    for (const { words } of failures.slice(0, 3)) assert.equal(button({ words, ref: "a1b2c3d4" })?.label, "Open AI settings");
  });

  it("puts the caller’s own button first, and hands it the press", async () => {
    const events: unknown[] = [];
    const card = createErrorCard({
      words: OFFLINE_MESSAGE,
      retry,
      fix: { label: "Reconnect Gmail", onPress: (event) => events.push(event) },
    });
    assert.deepEqual(card.view().button, { kind: "fix", label: "Reconnect Gmail" });
    await card.press("click");
    assert.deepEqual(events, ["click"]);
  });

  it("hands a throwing fix to the browser instead of rejecting", async () => {
    const boom = new Error("boom");
    const card = createErrorCard({
      words: "Couldn’t open that",
      fix: {
        label: "Reconnect Gmail",
        onPress: () => {
          throw boom;
        },
      },
    });
    const host = globalThis as { reportError?: (err: unknown) => void };
    const { reportError } = host;
    const logged = console.error;
    const reported: unknown[] = [];
    const printed: unknown[] = [];
    console.error = (err: unknown) => void printed.push(err);
    try {
      host.reportError = (err) => void reported.push(err);
      await card.press();
      delete host.reportError;
      await card.press();
    } finally {
      host.reportError = reportError;
      console.error = logged;
    }
    assert.deepEqual(reported, [boom]);
    assert.deepEqual(printed, [boom]);
  });
});

describe("the two lines", () => {
  it("splits the words, or keeps the caller’s own second line", () => {
    const split = createErrorCard({ words: "Couldn’t save that — try again?" }).view();
    assert.equal(split.phase, "shown");
    assert.equal(split.title, "Couldn’t save that");
    assert.equal(split.detail, "It may work if you try again");
    const own = createErrorCard({ words: "Couldn’t send — Gmail said no", detail: "Your draft is kept" }).view();
    assert.equal(own.title, "Couldn’t send — Gmail said no");
    assert.equal(own.detail, "Your draft is kept");
  });

  it("drops a second line that only says try again, beside a Try again button", () => {
    assert.equal(createErrorCard({ words: "Couldn’t save that — try again?", retry }).view().detail, null);
    assert.equal(createErrorCard({ words: TIMEOUT_MESSAGE, retry }).view().detail, null);
    assert.equal(createErrorCard({ words: DATABASE_OUTAGE_MESSAGE, retry }).view().detail, "Try again in a little while");
  });

  it("turns a bare try again into a sentence when the button says something else", async () => {
    const may = "It may work if you try again";
    for (const bare of ["Try again?", "Try again", "Please try again", "Try that again?"]) {
      const words = `Couldn’t save that — ${bare}`;
      assert.equal(createErrorCard({ words }).view().detail, may, bare);
      assert.equal(createErrorCard({ words, report: false }).view().detail, may, bare);
      assert.equal(createErrorCard({ words, fix: { label: "Choose another file", onPress: () => {} } }).view().detail, may, bare);
      assert.equal(createErrorCard({ words: "Couldn’t save that", detail: bare }).view().detail, may, bare);
    }
    assert.equal(ownLines({ words: "Couldn’t save that — try again?" }).detail, may);
    // One that says when is news of its own.
    assert.equal(createErrorCard({ words: "Couldn’t save that — try again in a moment" }).view().detail, "Try again in a moment");
    // Only what is shown changes: Jason gets the words as the caller wrote them.
    const { sent, send } = recorder();
    await createErrorCard({ words: "Couldn’t save that — try again?" }, send).press();
    assert.deepEqual(sent, [{ words: "Couldn’t save that — try again?", ref: null }]);
  });

  it("takes a stored code off the words and sends it beside them", async () => {
    const { sent, send } = recorder();
    const old = createErrorCard({ words: "Couldn’t read that file (ref a1b2c3d4)" }, send);
    assert.equal(old.view().title, "Couldn’t read that file");
    await old.press();
    assert.deepEqual(sent, [{ words: "Couldn’t read that file", ref: "a1b2c3d4" }]);
  });

  it("cleans a code off the caller’s second line too", async () => {
    const { sent, send } = recorder();
    const card = createErrorCard({ words: "Couldn’t send", detail: "Gmail said no (ref a1b2c3d4)" }, send);
    assert.equal(card.view().detail, "Gmail said no");
    assert.equal(card.problem.detail, "Gmail said no");
    await card.press();
    assert.deepEqual(sent, [{ words: "Couldn’t send — Gmail said no", ref: "a1b2c3d4" }]);
    assert.equal(createErrorCard({ words: "Couldn’t send", detail: "(ref a1b2c3d4)" }).view().detail, null);
  });

  it("says what it is about through `problem`, cleaned", async () => {
    const card = createErrorCard({
      words: "Couldn’t save that (ref aaaa1111)",
      retry: failing(new UserFacingError("That contact is gone (ref bbbb2222)")).run,
    });
    assert.equal(card.problem.words, "Couldn’t save that");
    assert.equal(card.problem.ref, "aaaa1111");
    await card.press();
    assert.equal(card.problem.words, "That contact is gone");
    assert.equal(card.problem.ref, "bbbb2222");
  });

  it("prefers the code the caller gave", async () => {
    const { sent, send } = recorder();
    await createErrorCard({ words: "Couldn’t read that file (ref a1b2c3d4)", ref: "ffff0000" }, send).press();
    assert.deepEqual(sent, [{ words: "Couldn’t read that file", ref: "ffff0000" }]);
  });
});

describe("Try again", () => {
  it("is done when it works, and ignores later presses", async () => {
    let calls = 0;
    const card = createErrorCard({
      words: "Couldn’t save that",
      retry: async () => {
        calls++;
      },
    });
    const phases: string[] = [];
    card.subscribe(() => phases.push(card.view().phase));
    await card.press();
    await card.press();
    assert.deepEqual(phases, ["trying", "done"]);
    assert.equal(card.view().button, null);
    assert.equal(calls, 1);
  });

  it("says Still couldn’t when it fails again", async () => {
    const card = createErrorCard({ words: "Couldn’t save that — try again?", retry: failing(new Error("boom")).run });
    await card.press();
    assert.deepEqual(card.view(), {
      phase: "still",
      title: "Still couldn’t save that",
      detail: "Jason can look into it",
      button: { kind: "tell", label: "Tell Jason" },
    });
  });

  it("words the second failure to fit the first", async () => {
    const titleAfter = async (words: string) => {
      const card = createErrorCard({ words, retry: failing(new Error("boom")).run });
      await card.press();
      return card.view().title;
    };
    assert.equal(await titleAfter("That note didn’t save"), "That note still didn’t save");
    assert.equal(await titleAfter("Gmail wouldn’t send it"), "That still didn’t work");
  });

  it("knows the same failure when its code is still on the words", async () => {
    const { sent, send } = recorder();
    const card = createErrorCard(
      { words: "Couldn’t save that", retry: failing(new UserFacingError("Couldn’t save that (ref bbbbbbbb)")).run },
      send
    );
    await card.press();
    assert.equal(card.view().phase, "still");
    assert.equal(card.view().title, "Still couldn’t save that");
    await card.press();
    assert.deepEqual(sent, [{ words: "Couldn’t save that", ref: "bbbbbbbb" }]);
  });

  it("counts a timeout as the same failure", async () => {
    const card = createErrorCard({
      words: "Couldn’t save that",
      retry: failing(Object.assign(new Error("x"), { name: "TimeoutError" })).run,
    });
    await card.press();
    assert.equal(card.view().phase, "still");
    assert.equal(card.view().title, "Still couldn’t save that");
  });

  it("offers no Tell Jason the second time when the caller ruled it out", async () => {
    const card = createErrorCard({ words: "Couldn’t save that", report: false, retry: failing(new Error("boom")).run });
    await card.press();
    assert.equal(card.view().phase, "still");
    assert.equal(card.view().detail, null);
    assert.equal(card.view().button, null);
  });

  it("shows the offline words when the connection dropped", async () => {
    const card = createErrorCard({ words: "Couldn’t save that", retry: failing(new TypeError("Failed to fetch")).run });
    await card.press();
    assert.deepEqual(card.view(), {
      phase: "shown",
      title: "Couldn’t reach Orbit",
      detail: "Check your connection and try again",
      button: null,
    });
  });

  it("shows a new failure’s own words and fix", async () => {
    const card = createErrorCard({
      words: "Couldn’t summarize that",
      detail: "Your note is kept",
      retry: failing(new Error(MISSING_AI_API_KEY_MESSAGE)).run,
    });
    await card.press();
    assert.equal(card.view().title, MISSING_AI_API_KEY_MESSAGE);
    assert.equal(card.view().detail, null);
    assert.equal(card.view().button?.kind, "fix");
  });

  it("sends the new failure’s code, or the first one when it has none", async () => {
    const codeSent = async (err: unknown) => {
      const { sent, send } = recorder();
      const card = createErrorCard({ words: "Couldn’t save that", ref: "aaaa1111", retry: failing(err).run }, send);
      await card.press();
      await card.press();
      return sent[0]?.ref;
    };
    assert.equal(await codeSent(new UserFacingError("Couldn’t save that", { ref: "bbbb2222" })), "bbbb2222");
    assert.equal(await codeSent(new Error("boom")), "aaaa1111");
    // A different failure can’t borrow the first one’s code.
    assert.equal(await codeSent(new UserFacingError("That contact is gone")), null);
  });

  it("never rejects, even when retry throws before returning a promise", async () => {
    const card = createErrorCard({
      words: "Couldn’t save that",
      retry: () => {
        throw new Error("boom");
      },
    });
    await card.press();
    assert.equal(card.view().phase, "still");
  });

  it("retries once however often it is pressed", async () => {
    let calls = 0;
    const card = createErrorCard({
      words: "Couldn’t save that",
      retry: async () => {
        calls++;
      },
    });
    await Promise.all([card.press(), card.press()]);
    assert.equal(calls, 1);
  });
});

describe("Tell Jason", () => {
  it("says Jason knows once sent", async () => {
    const { sent, send } = recorder();
    const card = createErrorCard({ words: "Couldn’t open that" }, send);
    const phases: string[] = [];
    card.subscribe(() => phases.push(card.view().phase));
    await card.press();
    await card.press();
    assert.deepEqual(phases, ["sending", "sent"]);
    assert.deepEqual(card.view(), {
      phase: "sent",
      title: "Jason knows",
      detail: "He’ll see this message and the page you were on",
      button: null,
    });
    assert.equal(sent.length, 1);
  });

  it("says there is nothing to explain only when a code went with it", async () => {
    const { send } = recorder();
    const card = createErrorCard({ words: "Couldn’t open that", ref: "a1b2c3d4" }, send);
    await card.press();
    assert.equal(card.view().detail, "He’ll see what went wrong, so there’s nothing to explain");
  });

  it("isn’t offered while offline, whatever the words", async () => {
    const up = createErrorCard({ words: "Couldn’t open that" }, recorder({ sent: false, message: null }).send);
    env.restore();
    env = installBrowser({ online: false });
    assert.equal(button({ words: "Couldn’t open that" }), null);
    const retried = createErrorCard({ words: "Couldn’t save that", retry: failing(new UserFacingError("Couldn’t save that")).run });
    assert.deepEqual(retried.view().button, { kind: "retry", label: "Try again" });
    await retried.press();
    assert.equal(retried.view().button, null);
    assert.equal(retried.view().detail, null);
    // One that was up already keeps its button, and says it didn't send.
    await up.press();
    assert.equal(up.view().title, "That didn’t send");
    assert.deepEqual(up.view().button, { kind: "tell", label: "Tell Jason" });
  });

  it("keeps the button when it didn’t send", async () => {
    const { sent, send } = recorder({ sent: false, message: null });
    const card = createErrorCard({ words: "Couldn’t open that" }, send);
    await card.press();
    assert.deepEqual(card.view(), {
      phase: "unsent",
      title: "That didn’t send",
      detail: "Try again in a moment",
      button: { kind: "tell", label: "Tell Jason" },
    });
    await card.press();
    assert.deepEqual(sent.map((p) => p.words), ["Couldn’t open that", "Couldn’t open that"]);
  });

  it("still has what went wrong when the report didn’t send", async () => {
    const { send } = recorder({ sent: false, message: null });
    const split = createErrorCard({ words: "Couldn’t open that — it was moved" }, send);
    const given = createErrorCard({ words: "Couldn’t send", detail: "Your draft is kept" }, send);
    await Promise.all([split.press(), given.press()]);
    assert.deepEqual(ownLines(split.problem), { title: "Couldn’t open that", detail: "It was moved" });
    assert.deepEqual(ownLines(given.problem), { title: "Couldn’t send", detail: "Your draft is kept" });
  });

  it("shows the limiter’s words when it gave some", async () => {
    const card = createErrorCard({ words: "Couldn’t open that" }, recorder({ sent: false, message: "Try again in 40 minutes" }).send);
    await card.press();
    assert.equal(card.view().detail, "Try again in 40 minutes");
  });

  it("sends the words the person read", async () => {
    const { sent, send } = recorder();
    await createErrorCard({ words: "Couldn’t open that — try again?" }, send).press();
    await createErrorCard({ words: "Couldn’t send", detail: "Your draft is kept", ref: "a1b2c3d4" }, send).press();
    assert.deepEqual(sent, [
      { words: "Couldn’t open that — try again?", ref: null },
      { words: "Couldn’t send — Your draft is kept", ref: "a1b2c3d4" },
    ]);
  });

  it("sends once however often it is pressed", async () => {
    const { sent, send } = recorder();
    const card = createErrorCard({ words: "Couldn’t open that" }, send);
    await Promise.all([card.press(), card.press()]);
    assert.equal(sent.length, 1);
  });
});

describe("what was thrown", () => {
  const boom = () => new TypeError("x is undefined");

  it("comes with the words, for an admin", () => {
    const card = createErrorCard({ words: friendlyError(boom(), "Couldn’t open that") });
    assert.equal(card.problem.thrown, "TypeError: x is undefined");
    assert.equal(createErrorCard({ words: "Couldn’t open that" }).problem.thrown, null);
  });

  it("is nothing for an error that says so, whatever is held for its words", () => {
    const words = friendlyError(boom(), "Couldn’t open that");
    assert.equal(createErrorCard({ words, thrown: null }).problem.thrown, null);
    assert.equal(createErrorCard({ words }).problem.thrown, "TypeError: x is undefined");
  });

  it("is the second failure’s once it fails again", async () => {
    const { run } = failing(new RangeError("too deep"));
    const words = friendlyError(boom(), "Couldn’t save that");
    const card = createErrorCard({ words, ref: "a1b2c3d4", retry: run });
    await card.press();
    assert.equal(card.view().phase, "still");
    assert.equal(card.problem.thrown, "RangeError: too deep");
    assert.equal(card.problem.ref, "a1b2c3d4");
  });

  it("is also the second failure’s when that says something else", async () => {
    const { run } = failing(new UserFacingError("That file is too big"));
    const card = createErrorCard({ words: friendlyError(boom(), "Couldn’t save that"), retry: run });
    await card.press();
    assert.equal(card.problem.words, "That file is too big");
    assert.equal(card.problem.thrown, "UserFacingError: That file is too big");
  });

  it("is never sent to Jason", async () => {
    const { sent, send } = recorder();
    await createErrorCard({ words: friendlyError(boom(), "Couldn’t open that") }, send).press();
    assert.deepEqual(sent, [{ words: "Couldn’t open that", ref: null }]);
  });
});

describe("a failure kept with a capture", () => {
  it("is a card when it has a code or a fix of its own, and words alone otherwise", () => {
    assert.equal(isCard("Couldn’t read that file", "a1b2c3d4"), true);
    assert.equal(isCard("OpenAI says your account is out of credit — top up with them, then try again", null), true);
    assert.equal(isCard(MISSING_AI_API_KEY_MESSAGE, null), true);
    assert.equal(isCard("That file has no text in it", null), false);
  });
});

describe("the view", () => {
  it("is the same object until something changes", async () => {
    const card = createErrorCard({ words: "Couldn’t open that" }, recorder().send);
    const first = card.view();
    assert.equal(card.view(), first);
    await card.press();
    assert.notEqual(card.view(), first);
    assert.equal(card.view(), card.view());
  });

  it("stops telling a listener that left", async () => {
    const card = createErrorCard({ words: "Couldn’t open that" }, recorder().send);
    let calls = 0;
    card.subscribe(() => calls++)();
    await card.press();
    assert.equal(calls, 0);
  });
});
