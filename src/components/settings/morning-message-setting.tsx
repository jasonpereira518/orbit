"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingsRow } from "@/components/settings/settings-section";
import { setMorningMessage } from "@/actions/push";
import { friendlyError } from "@/lib/errors";
import { useGuardedTransition } from "@/lib/single-flight";
import { toast } from "@/lib/toast";
import { syncTimeZoneCookie } from "@/lib/tz-cookie";

/** The account's switch for the morning push. Which devices get it is the row above. */
export function MorningMessageSetting({ initialEnabled }: { initialEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [pending, start] = useGuardedTransition();

  // The message is timed by this browser's zone; keep the cookie the server reads current.
  useEffect(() => syncTimeZoneCookie(), []);

  const toggle = () =>
    start(async () => {
      const next = !enabled;
      try {
        const result = await setMorningMessage(next);
        if (!result.ok) {
          toast.error(result.message);
          return;
        }
        setEnabled(next);
        toast.success(result.message ?? (next ? "Morning message on" : "Morning message off"));
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t change that — try again?"));
      }
    });

  return (
    <SettingsRow
      title="Morning message"
      description={
        <>
          One message around 8am, only when something important is due ·{" "}
          <span role="status">{enabled ? "On" : "Off"}</span>
        </>
      }
      action={
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={toggle}>
          {enabled ? "Turn off" : "Turn on"}
        </Button>
      }
    />
  );
}
