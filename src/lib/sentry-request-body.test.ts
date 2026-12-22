/**
 * What the server tells Sentry about a request must not include its body: a body here is a
 * photo of someone's notes, the notes themselves, or an API key saved in Settings.
 *
 * Runs the real `sentry.server.config.ts` against a loopback Sentry and reads what arrives.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { after, it } from "node:test";
import { gunzipSync } from "node:zlib";

const closers: Array<() => void> = [];
after(() => closers.forEach((close) => close()));

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it("a reported error names the request but carries none of its body", async () => {
  const envelopes: string[] = [];
  const sentryHost = await listen((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      envelopes.push((req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString("utf8"));
      res.end("{}");
    });
  });
  process.env.SENTRY_DSN = `http://public@${sentryHost}/1`;
  await import("../../sentry.server.config");
  const loaded = await import("@sentry/nextjs");
  const Sentry = "captureException" in loaded ? loaded : (loaded as unknown as { default: typeof loaded }).default;

  const app = await listen((req, res) => {
    // As Next reads it: `data` listeners, then the handler goes on in the same async context.
    void new Promise<void>((resolve) => {
      req.on("data", () => {});
      req.on("end", () => resolve());
    }).then(() => {
      Sentry.captureException(new Error("a capture went wrong"));
      res.end();
    });
  });
  // Made up here rather than written out: Sentry also sends the source lines around the error.
  const note = randomUUID();
  await fetch(`http://${app}/api/capture/jobs`, { method: "POST", body: note });
  await Sentry.flush(5_000);

  const event = envelopes
    .flatMap((envelope) => envelope.split("\n"))
    .filter((line) => line.includes('"exception"'))
    .map((line) => JSON.parse(line) as { request?: { url?: string; data?: unknown } })[0];
  // Without this the test would also pass if Sentry had stopped seeing requests at all.
  assert.match(event?.request?.url ?? "", /\/api\/capture\/jobs$/);
  assert.equal(event.request!.data, undefined);
  assert.ok(!envelopes.join("\n").includes(note), "nor anywhere else in what was sent");
});
