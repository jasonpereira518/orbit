/**
 * Where this browser stands on push: what `usePushDevice` shows, with no React and no globals
 * so it can be checked on its own.
 */

export type PushDeviceState = "loading" | "unset" | "unsupported" | "denied" | "off" | "on";

export const PUSH_HINTS: Record<PushDeviceState, string> = {
  loading: "Checking this browser…",
  unset: "Push isn’t set up on this server yet.",
  unsupported: "This browser can’t receive push. On iPhone, add Orbit to your Home Screen first.",
  denied: "Notifications are blocked for Orbit in this browser’s settings.",
  off: "An alert on this device when something on Today won’t keep.",
  on: "On for this device.",
};

/**
 * A subscription the browser holds is "on". With `keep`, the server is shown it again, because
 * it may have dropped its copy: "on" only if it is, or becomes, this account's.
 */
export async function readPushDevice(env: {
  key: string;
  supported: boolean;
  permission: NotificationPermission;
  subscription: () => Promise<PushSubscriptionJSON | null>;
  keep?: (sub: PushSubscriptionJSON) => Promise<{ ok: boolean }>;
}): Promise<PushDeviceState> {
  if (!env.key) return "unset";
  if (!env.supported) return "unsupported";
  if (env.permission === "denied") return "denied";
  const sub = await env.subscription();
  if (!sub) return "off";
  if (!env.keep) return "on";
  try {
    return (await env.keep(sub)).ok ? "on" : "off";
  } catch {
    return "off";
  }
}
