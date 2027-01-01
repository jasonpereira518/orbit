"use client";

import { useRef, useState, useTransition, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { Download, Loader2, Trash2, UserX } from "lucide-react";
import { downloaded } from "@/lib/async";
import { toast } from "@/lib/toast";
import { friendlyError, UserFacingError } from "@/lib/errors";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "@/components/settings/settings-section";

/**
 * The delete dialogs, downloaded when one may be wanted: most visits to Settings open neither.
 * Not `next/dynamic`, which hands a download that doesn't come to the page's error screen.
 */
async function loadDialogs() {
  const [{ DeleteDataDialog }, { DeleteAccountDialog }] = await downloaded(
    Promise.all([
      import("@/components/settings/delete-data-dialog"),
      import("@/components/settings/delete-account-dialog"),
    ])
  );
  return { DeleteDataDialog, DeleteAccountDialog };
}

type Which = "data" | "account";
/** A press that is waiting for the dialogs, and what had the focus when it was made. */
type Press = { which: Which; button: HTMLElement; focused: Element | null };

/** Whether they have gone on to something else since, which a dialog would take them away from. */
function hasMovedOn({ button, focused }: Press): boolean {
  const now = document.activeElement;
  // On the page around the button is nowhere in particular: Safari doesn't focus a pressed button.
  if (now && now !== focused && !now.contains(button)) return true;
  return document.querySelector('[aria-modal="true"], [data-slot="dialog-content"], [data-slot="sheet-content"]') !== null;
}

function useDeleteDialogs() {
  const [dialogs, setDialogs] = useState<Awaited<ReturnType<typeof loadDialogs>> | null>(null);
  const [open, setOpen] = useState<Which | null>(null);
  // Only the last press opens anything, or two dialogs would come up at once.
  const lastPress = useRef<Press | null>(null);
  const [waiting, setWaiting] = useState<Which | null>(null);

  async function press(which: Which, button: HTMLElement) {
    if (dialogs) return setOpen(which);
    const loading = lastPress.current !== null;
    lastPress.current = { which, button, focused: document.activeElement };
    setWaiting(which);
    if (loading) return;
    try {
      const loaded = await loadDialogs();
      // Drawn closed first, so that the dialog comes in the way it does on every later press.
      flushSync(() => setDialogs(loaded));
      if (!hasMovedOn(lastPress.current)) setOpen(lastPress.current.which);
    } catch {
      // Unless they have left the page since.
      if (button.isConnected) toast.error("That didn’t open — check your connection and try again");
    } finally {
      lastPress.current = null;
      setWaiting(null);
    }
  }

  /** Ahead of the press. If it doesn't come, the press asks again and says so. */
  function prepare() {
    if (!dialogs) loadDialogs().then(setDialogs, () => {});
  }

  return {
    dialogs,
    waiting,
    buttonProps: (which: Which) => ({
      onClick: (event: MouseEvent<HTMLElement>) => void press(which, event.currentTarget),
      onPointerEnter: prepare,
      onFocus: prepare,
      "aria-busy": waiting === which || undefined,
    }),
    dialogProps: (which: Which) => ({
      open: open === which,
      // Itself and no other: a delete can finish, and close its dialog, long after that was
      // dismissed, when the other one is up.
      onOpenChange: (next: boolean) => setOpen((now) => (next ? which : now === which ? null : now)),
    }),
  };
}

/** In the icon's place, so the button keeps its size. */
const SPINNER = <Loader2 className="size-3.5 animate-spin" aria-hidden />;

export function DataSettings() {
  const [exporting, startExport] = useTransition();
  const { dialogs, waiting, buttonProps, dialogProps } = useDeleteDialogs();

  return (
    <SettingsSection
      title="Data and privacy"
      description={
        <>
          Take a copy of everything, or remove some or all of it for good. Read
          our{" "}
          <Link
            href="/privacy"
            className="text-primary underline-offset-4 hover:underline"
          >
            Privacy Policy
          </Link>
          .
        </>
      }
    >
      <SettingsRow
        title="Export"
        description="Every contact, note, interaction and setting, as one JSON file."
      >
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={exporting}
          onClick={() =>
            startExport(async () => {
              try {
                const res = await fetch("/api/export", { cache: "no-store" });
                if (res.status === 429 || res.status === 401) {
                  // The route's own sentences: the limiter's ("…Try again in 60 minutes."), or its gate's.
                  const body = (await res.json().catch(() => null)) as { error?: unknown; ref?: string } | null;
                  if (typeof body?.error === "string") throw new UserFacingError(body.error, { ref: body.ref });
                }
                if (!res.ok) throw new Error(`export responded ${res.status}`);
                // Its file is still being written by now. The browser says the same of a server that
                // stops half-way as of a lost connection, so the connection isn’t blamed for it.
                const blob = await res.blob().catch((err: unknown) => {
                  throw new Error("the export broke off", { cause: err });
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `orbit-export-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
                toast.success("Export downloaded");
              } catch (err) {
                toast.error(friendlyError(err, "Couldn’t build your export — try again?"));
              }
            })
          }
        >
          <Download className="size-3.5" />
          {exporting ? "Exporting…" : "Export JSON"}
        </Button>
      </SettingsRow>

      <SettingsRow
        title="Delete data"
        description="Choose what to remove — some or all of it. Your account stays; anything you keep is untouched."
      >
        <Button
          variant="outline"
          size="sm"
          className="w-fit text-destructive hover:border-destructive/40 hover:bg-destructive/10"
          {...buttonProps("data")}
        >
          {waiting === "data" ? SPINNER : <Trash2 className="size-3.5" />}
          Delete data…
        </Button>
        {dialogs && <dialogs.DeleteDataDialog {...dialogProps("data")} />}
      </SettingsRow>

      <SettingsRow
        title="Delete account"
        description="Erase everything and remove your sign-in. Cancels an active Orbit subscription."
      >
        <Button
          variant="outline"
          size="sm"
          className="w-fit text-destructive hover:border-destructive/40 hover:bg-destructive/10"
          {...buttonProps("account")}
        >
          {waiting === "account" ? SPINNER : <UserX className="size-3.5" />}
          Delete account…
        </Button>
        {dialogs && <dialogs.DeleteAccountDialog {...dialogProps("account")} />}
      </SettingsRow>
    </SettingsSection>
  );
}
