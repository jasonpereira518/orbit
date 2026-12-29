"use client";

import { Button } from "@/components/ui/button";
import { SettingsRow } from "@/components/settings/settings-section";
import { heldSubscription, usePushDevice } from "@/components/notifications/use-push-device";
import { keepPushDevice, removePushDevice, savePushDevice, sendTestPush } from "@/actions/push";
import { friendlyError } from "@/lib/errors";
import { PUSH_HINTS } from "@/lib/push-device";
import { useGuardedTransition } from "@/lib/single-flight";
import { toast } from "@/lib/toast";

/**
 * Whether Orbit can reach this device, and what to do if it can't. Takes the place of "Desktop
 * notifications" for accounts that get the morning message.
 */
export function DeviceNotificationsRow({
  alertsInOrbit,
  onAlertsInOrbit,
}: {
  /** The account wants alerts and this browser allows them: they show while Orbit is open. */
  alertsInOrbit: boolean;
  /** Record the account's preference, and re-read what this browser allows. */
  onAlertsInOrbit: (on: boolean) => void;
}) {
  const { state, busy, turnOn, turnOff } = usePushDevice({
    save: savePushDevice,
    keep: keepPushDevice,
    remove: removePushDevice,
  });
  const [testing, start] = useGuardedTransition();
  const onlyWhileOpen = state === "off" && alertsInOrbit;

  const status =
    state === "on"
      ? "On · reaches you even when Orbit is closed"
      : state === "denied"
        ? "Blocked · allow notifications in this browser’s site settings"
        : state === "off"
          ? onlyWhileOpen
            ? "Only while Orbit is open"
            : "Off · Orbit can’t reach you on this device"
          : PUSH_HINTS[state];

  const turnOnHere = async () => {
    await turnOn();
    // Allowing this device also wants the alerts that show while Orbit is open.
    if ("Notification" in window && Notification.permission === "granted") onAlertsInOrbit(true);
  };

  const sendTest = () =>
    start(async () => {
      try {
        // To this browser only. With none held, the empty address finds no device and the answer says so.
        const result = await sendTestPush((await heldSubscription())?.endpoint ?? "");
        // `keep: false`: a test is not news for the notification center.
        if (result.ok) {
          toast.success(result.message ?? "Test sent", {
            description:
              "If nothing pops up, check this browser’s notifications in your system settings, and Focus or Do Not Disturb.",
            duration: 8000,
            keep: false,
          });
        } else toast.error(result.error, { keep: false });
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t send a test — try again?"), { keep: false });
      }
    });

  return (
    <SettingsRow
      id="settings-notifications"
      title="Notifications on this device"
      description={<span role="status">{status}</span>}
      action={
        state === "on" ? (
          <>
            <Button type="button" size="sm" variant="ghost" disabled={busy || testing} onClick={sendTest}>
              Send test
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={turnOff}>
              Turn off
            </Button>
          </>
        ) : state === "off" ? (
          <>
            <Button type="button" size="sm" disabled={busy} onClick={turnOnHere}>
              {onlyWhileOpen ? "Turn on when Orbit is closed too" : "Turn on"}
            </Button>
            {onlyWhileOpen ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  onAlertsInOrbit(false);
                  toast.success("Notifications turned off");
                }}
              >
                Turn off
              </Button>
            ) : null}
          </>
        ) : null
      }
    />
  );
}
