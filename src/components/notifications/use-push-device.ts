"use client";

import { useEffect, useState } from "react";
import { SW_PATH } from "@/lib/browser-notifications";
import { friendlyError } from "@/lib/errors";
import { readPushDevice, type PushDeviceState } from "@/lib/push-device";
import { toast } from "@/lib/toast";

type Answer = { ok: boolean; message?: string };

/** The VAPID public key as the bytes `pushManager.subscribe` wants. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * A server action queued when a `history.replaceState` lands is dropped and never settles, and
 * the settings page does that on an OAuth return. So ask once more; asking twice is harmless.
 */
function askAgainIfDropped(ask: () => Promise<Answer>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const again = setTimeout(() => void ask().then(resolve, reject), 6_000);
    void ask().then(resolve, reject).finally(() => clearTimeout(again));
  });
}

/**
 * One browser's push subscription: made here, saved for the account (`src/lib/push.ts`).
 * Registers the notification worker itself, since the app only registers it in production
 * builds. `keep`, when given, must be a stable function: it is asked once, on mount.
 */
export function usePushDevice(io: {
  save: (sub: PushSubscriptionJSON) => Promise<Answer>;
  keep?: (sub: PushSubscriptionJSON) => Promise<Answer>;
  remove: (endpoint: string) => Promise<Answer>;
}): { state: PushDeviceState; busy: boolean; turnOn(): Promise<void>; turnOff(): Promise<void> } {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || "";
  const { save, keep, remove } = io;
  const [state, setState] = useState<PushDeviceState>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const supported =
      typeof navigator !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    void readPushDevice({
      key,
      supported,
      permission: supported ? Notification.permission : "default",
      subscription: async () => {
        const reg = await navigator.serviceWorker.getRegistration("/");
        return (await reg?.pushManager.getSubscription())?.toJSON() ?? null;
      },
      keep: keep && ((sub) => askAgainIfDropped(() => keep(sub))),
    })
      .catch((): PushDeviceState => "unsupported")
      .then((next) => {
        if (live) setState(next);
      });
    return () => {
      live = false;
    };
  }, [key, keep]);

  const turnOn = async () => {
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "denied" : "off");
        return;
      }
      await navigator.serviceWorker.register(SW_PATH, { scope: "/" });
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      const result = await save(sub.toJSON());
      if (!result.ok) {
        await sub.unsubscribe().catch(() => false);
        toast.error(result.message ?? "Couldn’t turn on push in this browser — try again?");
        return;
      }
      setState("on");
      if (result.message) toast.success(result.message);
    } catch (err) {
      toast.error(friendlyError(err, "Couldn’t turn on push in this browser — try again?"));
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      let said: string | undefined;
      if (sub) {
        const result = await remove(sub.endpoint);
        if (result.ok) said = result.message;
        await sub.unsubscribe().catch(() => false);
      }
      setState("off");
      toast.success(said ?? "Push off for this device");
    } catch (err) {
      toast.error(friendlyError(err, "Couldn’t turn that off — try again?"));
    } finally {
      setBusy(false);
    }
  };

  return { state, busy, turnOn, turnOff };
}
