"use server";

/**
 * Push on this device, and the morning message's switch. Each action reads the account from the
 * session and refuses one the morning message is not for (`mayUseMorningMessage`).
 */
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { z } from "zod";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { parseInput } from "@/lib/action";
import { requireUserId } from "@/lib/auth";
import { mayUseMorningMessage } from "@/lib/morning-message/audience";
import {
  parsePushSubscription,
  refreshPushSubscription,
  removePushSubscription,
  savePushSubscription,
  sendTestPush as sendTestPushToDevices,
  type PushTarget,
} from "@/lib/push";
import { pushSubscriptionSchema } from "@/lib/radar/action-input";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { revalidatePathIfRequestScoped } from "@/lib/reminder-paths";
import { ensureUserSettings } from "@/lib/user-settings";

export type PushActionResult = { ok: true; message?: string } | { ok: false; message: string };

const NOT_YET: PushActionResult = { ok: false, message: "This isn’t available on your account yet" };
const UNUSABLE = "This browser gave Orbit a subscription it can’t use — try again?";

/** The signed-in account, or null when it may not use this. */
async function allowedUser(): Promise<string | null> {
  const userId = await requireUserId();
  return mayUseMorningMessage(userId) ? userId : null;
}

/** What the browser sent, checked the way Radar's save checks it, with its user agent. */
async function readDevice(
  raw: unknown,
  where: string
): Promise<{ ok: true; target: PushTarget; userAgent: string | null } | { ok: false; message: string }> {
  const parsed = parseInput(pushSubscriptionSchema, raw, where);
  if (!parsed.ok) return { ok: false, message: parsed.error };
  const target = parsePushSubscription(parsed.value);
  if (!target) return { ok: false, message: UNUSABLE };
  return { ok: true, target, userAgent: (await headers()).get("user-agent") };
}

/** "Turn on": this browser is now the account's, even if another account had it. */
export async function savePushDevice(raw: unknown): Promise<PushActionResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const device = await readDevice(raw, "push.save-device");
  if (!device.ok) return device;
  await savePushSubscription(userId, device.target, device.userAgent);
  return { ok: true, message: "Notifications on for this device" };
}

/** Settings opening on a browser that already has a subscription. Never takes another account's. */
export async function keepPushDevice(raw: unknown): Promise<PushActionResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const device = await readDevice(raw, "push.keep-device");
  if (!device.ok) return device;
  if (await refreshPushSubscription(userId, device.target, device.userAgent)) return { ok: true };
  return { ok: false, message: "This device is set up for another account" };
}

export async function removePushDevice(endpoint: string): Promise<PushActionResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const parsed = parseInput(z.string().max(1_000), endpoint, "push.remove-device");
  if (!parsed.ok) return { ok: false, message: parsed.error };
  await removePushSubscription(userId, parsed.value);
  return { ok: true, message: "Notifications off for this device" };
}

export async function sendTestPush(): Promise<PushActionResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  try {
    await consumeBucket("push-test", userId, RATE_LIMITS.pushTest);
  } catch (err) {
    if (isRateLimitedError(err)) return { ok: false, message: err.message };
    throw err;
  }
  const { sent } = await sendTestPushToDevices(userId);
  if (sent === 0) return { ok: false, message: "Nothing went out. Turn this device off and on again, then send another test." };
  return { ok: true, message: "Test sent" };
}

export async function setMorningMessage(on: boolean): Promise<PushActionResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const parsed = parseInput(z.boolean(), on, "push.set-morning-message");
  if (!parsed.ok) return { ok: false, message: parsed.error };
  await ensureUserSettings(userId);
  const db = await getDb();
  await db.update(userSettings).set({ morningMessageEnabled: parsed.value ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidatePathIfRequestScoped("/settings");
  return { ok: true, message: parsed.value ? "Morning message on" : "Morning message off" };
}
