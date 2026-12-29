"use client";

import { useRef, useState, useTransition, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { Download, Trash2, UserX } from "lucide-react";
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

function useDeleteDialogs() {
  const [dialogs, setDialogs] = useState<Awaited<ReturnType<typeof loadDialogs>> | null>(null);
  const [open, setOpen] = useState<Which | null>(null);
  // The last press while they load. Only that one opens, or two dialogs would come up at once.
  const wanted = useRef<Which | null>(null);

  async function press(which: Which, button: HTMLElement) {
    if (dialogs) return setOpen(which);
    const loading = wanted.current !== null;
    wanted.current = which;
    if (loading) return;
    try {
      const loaded = await loadDialogs();
      // Drawn closed first, so that the dialog comes in the way it does on every later press.
      flushSync(() => setDialogs(loaded));
      setOpen(wanted.current);
    } catch {
      // Unless they have left the page since.
      if (button.isConnected) toast.error("That didn’t open — check your connection and try again");
    } finally {
      wanted.current = null;
    }
  }

  /** Ahead of the press. If it doesn't come, the press asks again and says so. */
  function prepare() {
    if (!dialogs) loadDialogs().then(setDialogs, () => {});
  }

  return {
    dialogs,
    buttonProps: (which: Which) => ({
      onClick: (event: MouseEvent<HTMLElement>) => void press(which, event.currentTarget),
      onPointerEnter: prepare,
      onFocus: prepare,
    }),
    dialogProps: (which: Which) => ({
      open: open === which,
      onOpenChange: (next: boolean) => setOpen(next ? which : null),
    }),
  };
}

export function DataSettings() {
  const [exporting, startExport] = useTransition();
  const { dialogs, buttonProps, dialogProps } = useDeleteDialogs();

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
                if (res.status === 429) {
                  // The limiter's own sentence ("…Try again in 60 minutes."); the route is the only author.
                  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
                  if (typeof body?.error === "string") throw new UserFacingError(body.error);
                }
                if (!res.ok) throw new Error(`export responded ${res.status}`);
                const blob = await res.blob();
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
          <Trash2 className="size-3.5" />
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
          <UserX className="size-3.5" />
          Delete account…
        </Button>
        {dialogs && <dialogs.DeleteAccountDialog {...dialogProps("account")} />}
      </SettingsRow>
    </SettingsSection>
  );
}
