import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { deliverWith, mailConfigured, mailSender, resendDeliver, type MailMessage, type ResendSend } from "./resend";

const message: MailMessage = {
  from: "Orbit <orbit@o.test>",
  replyTo: null,
  to: "maya@x.test",
  subject: "Subject",
  html: "<p>Hello</p>",
  text: "Hello",
  turnOffUrl: "https://o.test/off",
  key: "orbit-mail/row-1/0",
};

type Answer = { data: { id: string } | null; error: { name?: string; message?: string; statusCode?: number | null } | null };
type Call = [payload: Record<string, unknown>, options: { idempotencyKey?: string; signal?: AbortSignal }];

const accepted = (id: string): Answer => ({ data: { id }, error: null });
const refusal = (name: string | undefined, statusCode: number | null = 422): Answer => ({
  data: null,
  error: { ...(name ? { name } : {}), message: `${name} happened`, statusCode },
});

/** Stands in for the SDK's `emails.send`: each call takes the next answer from the queue. */
function fakeSend(...answers: (Answer | Error)[]) {
  const calls: Call[] = [];
  const send = (async (...call: Call) => {
    calls.push(call);
    const answer = answers.shift();
    if (!answer) throw new Error("the queue of answers is empty");
    if (answer instanceof Error) throw answer;
    return { ...answer, headers: null };
  }) as unknown as ResendSend;
  return { calls, deliver: deliverWith(send, 0) };
}

async function refused(answer: Answer | Error): Promise<boolean> {
  const result = await fakeSend(answer).deliver(message);
  assert.equal(result.ok, false);
  return !result.ok && result.refused;
}

const SETTINGS = ["RESEND_API_KEY", "RESEND_FROM_EMAIL"] as const;
const saved = SETTINGS.map((name) => process.env[name]);
const restore = () =>
  SETTINGS.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  });
beforeEach(() => SETTINGS.forEach((name) => delete process.env[name]));
afterEach(restore);

test("sends the whole message and gives back Resend's id", async () => {
  const { calls, deliver } = fakeSend(accepted("re_1"));
  assert.deepEqual(await deliver(message), { ok: true, id: "re_1" });
  const [payload] = calls[0];
  assert.deepEqual(
    [payload.from, payload.to, payload.subject, payload.html, payload.text],
    [message.from, message.to, message.subject, message.html, message.text]
  );
});

test("waits once when Resend is busy", async () => {
  const { calls, deliver } = fakeSend(refusal("rate_limit_exceeded", 429), accepted("re_1"));
  assert.deepEqual(await deliver(message), { ok: true, id: "re_1" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1].idempotencyKey, message.key);
});

test("gives up when Resend is still busy", async () => {
  const { calls, deliver } = fakeSend(refusal("rate_limit_exceeded", 429), refusal("rate_limit_exceeded", 429));
  assert.deepEqual(await deliver(message), { ok: false, error: "rate_limit_exceeded happened", refused: true });
  assert.equal(calls.length, 2);
});

test("a second try whose answer is lost is not a refusal", async () => {
  const { deliver } = fakeSend(refusal("rate_limit_exceeded", 429), new Error("socket hang up"));
  assert.deepEqual(await deliver(message), { ok: false, error: "socket hang up", refused: false });
});

test("counts an earlier accepted try as sent", async () => {
  const { deliver } = fakeSend(refusal("invalid_idempotent_request", 409));
  assert.deepEqual(await deliver(message), { ok: true, id: null });
});

test("says when nobody can tell", async () => {
  assert.equal(await refused(refusal("application_error", null)), false);
  assert.equal(await refused(refusal("internal_server_error", 500)), false);
  assert.equal(await refused(refusal("concurrent_idempotent_requests", 409)), false);
  assert.equal(await refused(new Error("fetch failed")), false);
});

test("an answer from a server in trouble is not a refusal, whatever it is called", async () => {
  assert.equal(await refused(refusal("service_unavailable", 503)), false);
  assert.equal(await refused(refusal("validation_error", 500)), false);
  assert.equal(await refused(refusal(undefined, 403)), false);
});

test("an error with nothing in it still says something", async () => {
  const result = await fakeSend({ data: null, error: {} }).deliver(message);
  assert.ok(!result.ok && result.error.length > 0 && !result.refused);
});

test("takes every address out of what it passes on", async () => {
  // The last two hold characters that mean something in a pattern, and a space.
  const odd = ["josé@x.test", "maya@münchen.de", "maya@localhost", "o'brien@x.test", "a+b(c.*[d$@x.test", '"maya p."@x.test'];
  for (const to of [...odd, "maya@x.test"]) {
    for (const quoted of [to, to.toUpperCase()]) {
      const said = `Invalid \`to\` field: ${quoted} is not a valid address, nor is Noa <noa@y.test>.`;
      const expected = "Invalid `to` field: [address] is not a valid address, nor is Noa [address]";
      const answer: Answer = { data: null, error: { name: "validation_error", message: said, statusCode: 422 } };
      assert.deepEqual(await fakeSend(answer).deliver({ ...message, to }), { ok: false, error: expected, refused: true });
      assert.deepEqual(await fakeSend(new Error(said)).deliver({ ...message, to }), { ok: false, error: expected, refused: false });
    }
  }
});

test("leaves the rest of what Resend said as it was", async () => {
  const said = "The x.test domain is not verified.\n Please verify it on https://resend.com/domains";
  const result = await fakeSend({ data: null, error: { name: "validation_error", message: said, statusCode: 403 } }).deliver(message);
  assert.ok(!result.ok && result.error === said);
});

test("says when Resend refused", async () => {
  assert.equal(await refused(refusal("validation_error", 403)), true);
  assert.equal(await refused(refusal("daily_quota_exceeded", 429)), true);
  assert.equal(await refused(refusal("missing_required_field", 422)), true);
});

test("adds one-click headers only with a link", async () => {
  const { calls, deliver } = fakeSend(accepted("re_1"), accepted("re_2"));
  await deliver(message);
  await deliver({ ...message, turnOffUrl: null });
  assert.deepEqual(calls[0][0].headers, {
    "List-Unsubscribe": "<https://o.test/off>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
  assert.equal(calls[1][0].headers, undefined);
});

test("adds a reply address only when there is one", async () => {
  const { calls, deliver } = fakeSend(accepted("re_1"), accepted("re_2"));
  await deliver(message);
  await deliver({ ...message, replyTo: "hello@o.test" });
  assert.ok(!("replyTo" in calls[0][0]));
  assert.equal(calls[1][0].replyTo, "hello@o.test");
});

test("passes the key, and a signal so one request can't hang the run", async () => {
  const { calls, deliver } = fakeSend(accepted("re_1"));
  await deliver(message);
  assert.equal(calls[0][1].idempotencyKey, message.key);
  assert.ok(calls[0][1].signal instanceof AbortSignal);
});

test("the sender is named Orbit unless the setting has a name", () => {
  assert.equal(mailSender(), null);
  process.env.RESEND_FROM_EMAIL = " orbit@o.test ";
  assert.equal(mailSender(), "Orbit <orbit@o.test>");
  process.env.RESEND_FROM_EMAIL = "Orbit Mail <orbit@o.test>";
  assert.equal(mailSender(), "Orbit Mail <orbit@o.test>");
});

test("without a key or a sender nothing is configured, and nothing is sent", async () => {
  const unset = async () => {
    assert.equal(mailConfigured(), false);
    const result = await resendDeliver(message);
    assert.ok(!result.ok && result.refused);
  };
  await unset();
  process.env.RESEND_FROM_EMAIL = "orbit@o.test";
  await unset();
  delete process.env.RESEND_FROM_EMAIL;
  process.env.RESEND_API_KEY = "re_not_a_key";
  await unset();
  process.env.RESEND_FROM_EMAIL = "orbit@o.test";
  assert.equal(mailConfigured(), true);
});
