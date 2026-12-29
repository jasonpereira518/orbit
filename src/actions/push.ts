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
  sendTestPush as sendTestPushToDevice,
} from "@/lib/push";
import type { PushDeviceResult } from "@/lib/push-device";
import { pushSubscriptionSchema } from "@/lib/radar/action-input";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { revalidatePathIfRequestScoped } from "@/lib/reminder-paths";
import { ensureUserSettings } from "@/lib/user-settings";

const NOT_YET: PushDeviceResult = { ok: false, error: "This isn’t available on your account yet" };
const UNUSABLE: PushDeviceResult = { ok: false, error: "This browser gave Orbit a subscription it can’t use — try again?" };
/** A push service's address for one browser, as Turn off and Send test name their device. */
const endpointSchema = z.string().max(1_000);

/** The signed-in account, or null when it may not use this. */
async function allowedUser(): Promise<string | null> {
  const userId = await requireUserId();
  return mayUseMorningMessage(userId) ? userId : null;
}

const userAgent = async () => (await headers()).get("user-agent");

/** "Turn on": this browser is now the account's, even if another account had it. */
export async function savePushDevice(raw: unknown): Promise<PushDeviceResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const parsed = parseInput(pushSubscriptionSchema, raw, "push.save-device");
  if (!parsed.ok) return parsed;
  const target = parsePushSubscription(parsed.value);
  if (!target) return UNUSABLE;
  await savePushSubscription(userId, target, await userAgent());
  return { ok: true, message: "Notifications on for this device" };
}

/** Settings opening on a browser that already has a subscription. Never takes another account's. */
export async function keepPushDevice(raw: unknown): Promise<PushDeviceResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const parsed = parseInput(pushSubscriptionSchema, raw, "push.keep-device");
  if (!parsed.ok) return parsed;
  const target = parsePushSubscription(parsed.value);
  if (!target) return UNUSABLE;
  if (await refreshPushSubscription(userId, target, await userAgent())) return { ok: true };
  return { ok: false, error: "This device is set up for another account" };
}

export async function removePushDevice(endpoint: string): Promise<PushDeviceResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const parsed = parseInput(endpointSchema, endpoint, "push.remove-device");
  if (!parsed.ok) return parsed;
  await removePushSubscription(userId, parsed.value);
  return { ok: true, message: "Notifications off for this device" };
}

/** `endpoint` is this browser's own, so "sent" means this device's push service took it. */
export async function sendTestPush(endpoint: string): Promise<PushDeviceResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const parsed = parseInput(endpointSchema, endpoint, "push.send-test");
  if (!parsed.ok) return parsed;
  try {
    await consumeBucket("push-test", userId, RATE_LIMITS.pushTest);
  } catch (err) {
    if (isRateLimitedError(err)) return { ok: false, error: err.message };
    throw err;
  }
  const { sent } = await sendTestPushToDevice(userId, parsed.value);
  if (sent === 0) return { ok: false, error: "Nothing went out. Turn this device off and on again, then send another test." };
  return { ok: true, message: "Test sent" };
}

export async function setMorningMessage(on: boolean): Promise<PushDeviceResult> {
  const userId = await allowedUser();
  if (!userId) return NOT_YET;
  const parsed = parseInput(z.boolean(), on, "push.set-morning-message");
  if (!parsed.ok) return parsed;
  await ensureUserSettings(userId);
  const db = await getDb();
  await db.update(userSettings).set({ morningMessageEnabled: parsed.value ? 1 : 0 }).where(eq(userSettings.userId, userId));
  revalidatePathIfRequestScoped("/settings");
  return { ok: true, message: parsed.value ? "Morning message on" : "Morning message off" };
}
