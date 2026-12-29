/**
 * Where this browser stands on push: what `usePushDevice` shows, with no React and no globals
 * so it can be checked on its own.
 */

export type PushDeviceState = "loading" | "unset" | "unsupported" | "denied" | "off" | "on";

/** What the server says to a change about this device: `ActionResult`, with something to say when it worked. */
export type PushDeviceResult = { ok: true; message?: string } | { ok: false; error: string };

export const PUSH_HINTS: Record<PushDeviceState, string> = {
  loading: "Checking this browser…",
  unset: "Push isn’t set up on this server yet.",
  unsupported: "This browser can’t receive push. On iPhone, add Orbit to your Home Screen first.",
  denied: "Notifications are blocked for Orbit in this browser’s settings.",
  off: "An alert on this device when something on Today won’t keep.",
  on: "On for this device.",
};

/** The VAPID public key as the bytes `pushManager.subscribe` wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Whether a subscription was made with this server's key. The push service refuses it with any
 * other. Some browsers do not say what theirs was made with, and that counts as a match.
 */
export function madeWith(key: string, sub: Pick<PushSubscription, "options">): boolean {
  const used = sub.options?.applicationServerKey;
  if (!used) return true;
  const [theirs, ours] = [new Uint8Array(used), keyBytes(key)];
  return theirs.length === ours.length && theirs.every((byte, i) => byte === ours[i]);
}

/** `subscribe` throws while the browser holds a subscription made with another key, so that one goes first. */
export async function dropOutdated(
  sub: PushSubscription | null,
  key: string,
  remove: (endpoint: string) => Promise<unknown>
): Promise<void> {
  if (!sub || madeWith(key, sub)) return;
  await remove(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe().catch(() => false);
}

/**
 * A subscription the browser holds is "on", unless it was made with another server key. With
 * `keep`, the server is shown it again, because it may have dropped its copy: "on" only if it is,
 * or becomes, this account's.
 */
export async function readPushDevice(env: {
  key: string;
  supported: boolean;
  permission: NotificationPermission;
  subscription: () => Promise<Pick<PushSubscription, "options" | "toJSON"> | null>;
  keep?: (sub: PushSubscriptionJSON) => Promise<{ ok: boolean }>;
}): Promise<PushDeviceState> {
  if (!env.key) return "unset";
  if (!env.supported) return "unsupported";
  if (env.permission === "denied") return "denied";
  const sub = await env.subscription();
  if (!sub || !madeWith(env.key, sub)) return "off";
  if (!env.keep) return "on";
  try {
    return (await env.keep(sub.toJSON())).ok ? "on" : "off";
  } catch {
    return "off";
  }
}
