/**
 * Web push: Orbit's alerts on a phone's lock screen or a desktop's notification centre, even
 * with the app closed (spec rule 5, "it reaches you").
 *
 * One subscription per browser or installed app (`push_subscriptions`), saved when the person
 * presses "Turn on" in Settings or in Radar's settings. A message goes to every subscription the
 * account has.
 * The push service answers 404 or 410 for a subscription that is gone for good (the person
 * revoked permission, uninstalled, cleared site data): that row is deleted. Any other failure
 * counts up, and a subscription that has failed `MAX_FAILURES` times in a row is dropped too.
 * A failure that looks like Orbit's own setup, such as a wrong key, is reported (`push.send`).
 *
 * Dormant until the VAPID keys are set (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
 * `VAPID_SUBJECT`): nothing is sent and nothing throws.
 *
 * What a message may say: no names, because a lock screen shows it to anyone nearby. The
 * caller passes the text; Radar's comes from `momentPushText`.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { reportError } from "@/lib/report-error";

export type PushPayload = { title: string; body: string; url: string; kind: string };
export type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };
/** What the push service answered (2xx on success), or 0 and why there was no answer. */
export type PushAnswer = { statusCode: number; reason?: string };
/** Send one message, which the push service drops if it cannot be delivered within `ttlSec`. */
export type PushTransport = (target: PushTarget, payload: string, ttlSec: number) => Promise<PushAnswer>;

/**
 * Failures in a row before a device is dropped. High on purpose: the morning job tries up to three
 * times a day, so this is ten mornings. At 5, a wrong key at setup would have deleted everyone's
 * devices on the second one.
 */
const MAX_FAILURES = 30;
/** A message older than this is not worth showing: the moment it was about may have passed. */
const TTL_SEC = 12 * 3600;
/** The morning message is sooner stale: at 4pm it is noise. */
const MORNING_TTL_SEC = 4 * 3600;
/** No answer, or a refusal of Orbit's keys: the setup's fault more likely than the device's. */
const SETUP_FAULTS = [0, 400, 401, 403];
/** A push service that stops answering must not hold up every device and person after it. */
const REQUEST_TIMEOUT_MS = 10_000;

function vapidPublicKey(): string | null {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null;
}

export function pushConfigured(): boolean {
  return Boolean(vapidPublicKey() && process.env.VAPID_PRIVATE_KEY?.trim() && process.env.VAPID_SUBJECT?.trim());
}

/**
 * The real transport. Loading it is a step of its own: a broken import throws from here instead of
 * looking like a push service that did not answer. The library rejects for anything but a 2xx, and
 * `sendPushToUser` reads that.
 */
export async function loadWebPush(timeout = REQUEST_TIMEOUT_MS): Promise<PushTransport> {
  // Loaded on send: the library stays off every cold start that sends nothing.
  const { sendNotification } = await import("web-push");
  return (target, payload, ttlSec) =>
    sendNotification(target, payload, {
      TTL: ttlSec,
      timeout,
      urgency: "normal",
      vapidDetails: {
        subject: process.env.VAPID_SUBJECT!.trim(),
        publicKey: vapidPublicKey()!,
        privateKey: process.env.VAPID_PRIVATE_KEY!.trim(),
      },
    });
}

/**
 * web-push throws a WebPushError carrying the push service's status for any non-2xx, and other
 * errors when there was no answer. Of those only the code or name is kept: the message can spell
 * out the address, the keys or the subject.
 */
function answerOf(err: unknown): PushAnswer {
  const { statusCode, code, name } = (err ?? {}) as { statusCode?: unknown; code?: unknown; name?: unknown };
  return typeof statusCode === "number" ? { statusCode } : { statusCode: 0, reason: String(code ?? name ?? "unknown") };
}

export type PushResult = { sent: number; failed: number; removed: number };

/**
 * Send one message to every subscription the account has, or only to the one at `onlyTo` when that
 * is the account's. With push not configured (and no transport injected) it sends nothing.
 *
 * Throws only when the account's subscriptions cannot be read or the library cannot be loaded,
 * before anything is sent. After that a failed database write is reported and the next device
 * still gets its push; the result counts what the push service answered, saved or not.
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
  transport?: PushTransport,
  onlyTo?: string
): Promise<PushResult> {
  const result: PushResult = { sent: 0, failed: 0, removed: 0 };
  if (!transport && !pushConfigured()) return result;
  const db = await getDb();
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), onlyTo === undefined ? undefined : eq(pushSubscriptions.endpoint, onlyTo)));
  if (subs.length === 0) return result;
  const send = transport ?? (await loadWebPush());
  const body = JSON.stringify(payload);
  const ttlSec = payload.kind === "morning" ? MORNING_TTL_SEC : TTL_SEC;
  let reported = false;
  const gone: string[] = [];
  const save = async (write: PromiseLike<unknown>) => {
    try {
      await write;
    } catch (err) {
      reportError(err, { where: "push.bookkeeping", userId });
    }
  };
  for (const sub of subs) {
    const target = { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } };
    const { statusCode, reason } = await send(target, body, ttlSec).catch(answerOf);
    if (!reported && SETUP_FAULTS.includes(statusCode)) {
      reported = true; // once: the next device has the same keys
      const extra = { status: statusCode || reason, host: new URL(sub.endpoint).host };
      reportError(new Error("A push was not accepted"), { where: "push.send", userId, extra });
    }
    if (statusCode >= 200 && statusCode < 300) {
      result.sent++;
      await save(db.update(pushSubscriptions).set({ failureCount: 0, lastSuccessAt: new Date() }).where(eq(pushSubscriptions.id, sub.id)));
    } else if (statusCode === 404 || statusCode === 410 || sub.failureCount + 1 >= MAX_FAILURES) {
      gone.push(sub.id);
    } else {
      result.failed++;
      await save(
        db
          .update(pushSubscriptions)
          .set({ failureCount: sql`${pushSubscriptions.failureCount} + 1` })
          .where(eq(pushSubscriptions.id, sub.id))
      );
    }
  }
  if (gone.length > 0) {
    await save(db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), inArray(pushSubscriptions.id, gone))));
    result.removed = gone.length;
  }
  return result;
}

/** A browser subscription as `PushSubscription.toJSON()` gives it. Anything else is refused. */
export function parsePushSubscription(raw: unknown): PushTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof r.endpoint !== "string" || r.endpoint.length > 1000) return null;
  let url: URL;
  try {
    url = new URL(r.endpoint);
  } catch {
    return null;
  }
  // Push services are HTTPS on the public internet; anything else would make the server a
  // request proxy for whoever controls the "endpoint".
  if (url.protocol !== "https:" || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(url.hostname)) return null;
  const p256dh = r.keys?.p256dh;
  const auth = r.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100) return null;
  if (!/^[A-Za-z0-9_-]+=*$/.test(p256dh) || !/^[A-Za-z0-9_-]+=*$/.test(auth)) return null;
  return { endpoint: r.endpoint, keys: { p256dh, auth } };
}

/** Save this browser's subscription for the account. An endpoint is one browser: re-saving moves it. */
export async function savePushSubscription(userId: string, target: PushTarget, userAgent: string | null): Promise<void> {
  const db = await getDb();
  const ua = userAgent?.slice(0, 300) ?? null;
  await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint: target.endpoint, p256dh: target.keys.p256dh, auth: target.keys.auth, userAgent: ua })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, p256dh: target.keys.p256dh, auth: target.keys.auth, userAgent: ua, failureCount: 0 },
    });
}

/**
 * Put back a subscription the browser still holds, without taking it from anyone: saving moves
 * an endpoint, so on a shared browser merely opening Settings would otherwise take the device.
 * True when it was missing or already this account's; false, and nothing changed, when it is
 * another account's. `failureCount` stays: only a delivered push clears it.
 */
export async function refreshPushSubscription(userId: string, target: PushTarget, userAgent: string | null): Promise<boolean> {
  const db = await getDb();
  const ua = userAgent?.slice(0, 300) ?? null;
  const rows = await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint: target.endpoint, p256dh: target.keys.p256dh, auth: target.keys.auth, userAgent: ua })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { p256dh: target.keys.p256dh, auth: target.keys.auth, userAgent: ua },
      setWhere: eq(pushSubscriptions.userId, userId),
    })
    .returning();
  return rows.length > 0;
}

/**
 * The "Send test" button: one message to the browser it was pressed in, so a person can see it
 * arrive. Another device answering would say nothing about this one.
 */
export function sendTestPush(userId: string, endpoint: string, transport?: PushTransport): Promise<PushResult> {
  return sendPushToUser(
    userId,
    { title: "Orbit can reach you here", body: "Morning messages will show up like this.", url: "/settings", kind: "test" },
    transport,
    endpoint
  );
}

export async function removePushSubscription(userId: string, endpoint: string): Promise<void> {
  const db = await getDb();
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}
