"use client";

/**
 * After "Start in Granola": a row above Past meetings that waits for that note to sync back.
 * It checks when the tab comes back and every two minutes while someone is on the page, and
 * gives up after three hours with the reason a note can fail to come (it names nobody).
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Loader2, X } from "lucide-react";
import { checkGranolaNote, type GranolaNoteCheck } from "@/actions/granola";
import { Button } from "@/components/ui/button";
import {
  clearGranolaWatch,
  GRANOLA_WATCH_MS,
  granolaWatchSince,
  readGranolaWatch,
  subscribeGranolaWatch,
} from "@/lib/granola-watch";
import { isIdle, onResume, touch } from "@/lib/idle-gate";
import { integrationHref } from "@/components/settings/sections";
import { useNow } from "@/lib/use-now";

const CHECK_EVERY_MS = 2 * 60_000;
const PICK_HREF = "/capture?mode=library&granola=pick";

export function GranolaNoteWatch() {
  const since = granolaWatchSince(useSyncExternalStore(subscribeGranolaWatch, readGranolaWatch, () => null));
  const [check, setCheck] = useState<(GranolaNoteCheck & { since: string }) | null>(null);
  const router = useRouter();
  const now = useNow(60_000, Boolean(since));
  const expired = since !== null && now !== null && now - Date.parse(since) > GRANOLA_WATCH_MS;
  const found = check?.since === since ? check.found : null;

  useEffect(() => {
    if (!since || found || expired) return;
    let live = true;
    const run = () => {
      if (document.visibilityState !== "visible") return;
      void checkGranolaNote(since).then((res) => {
        if (!live || !res.ok) return;
        setCheck({ ...res.value, since });
        if (res.value.found) router.refresh();
      });
    };
    run();
    const timer = setInterval(() => {
      if (!isIdle()) run();
    }, CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      touch();
      run();
    };
    document.addEventListener("visibilitychange", onVisible);
    const offResume = onResume(run);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      offResume();
    };
  }, [since, found, expired, router]);

  if (!since) return null;
  const current = check?.since === since ? check : null;

  return (
    <div role="status" className="flex items-start gap-3 rounded-2xl border border-border/70 bg-card p-4 text-sm">
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-muted-foreground">
        {found ? <Check className="size-4 text-primary" /> : expired ? null : <Loader2 className="size-4 animate-spin" />}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        {found ? (
          <p className="font-medium text-foreground">
            Your Granola note is in Orbit:{" "}
            <Link href={`/meetings/g/${found.batchId}`} className="text-primary underline-offset-2 hover:underline">
              {found.title || "Open it"}
            </Link>
          </p>
        ) : expired ? (
          <>
            <p className="font-medium text-foreground">No Granola note came back</p>
            <p className="text-muted-foreground">
              Orbit only keeps Granola notes that name someone.{" "}
              <Link href={PICK_HREF} className="font-medium text-primary underline-offset-2 hover:underline">
                Add it from the Notes library
              </Link>
              .
            </p>
          </>
        ) : current?.state === "needs_reauth" ? (
          <>
            <p className="font-medium text-foreground">Granola signed Orbit out</p>
            <p className="text-muted-foreground">
              <Link href={integrationHref("granola")} className="font-medium text-primary underline-offset-2 hover:underline">
                Reconnect Granola
              </Link>{" "}
              and the note comes in on the next sync.
            </p>
          </>
        ) : current?.state === "manual" ? (
          <>
            <p className="font-medium text-foreground">Automatic Granola sync is off</p>
            <p className="text-muted-foreground">
              When the meeting is over,{" "}
              <Link href={PICK_HREF} className="font-medium text-primary underline-offset-2 hover:underline">
                add the note from the Notes library
              </Link>
              , or turn sync on in{" "}
              <Link href={integrationHref("granola")} className="font-medium text-primary underline-offset-2 hover:underline">
                Granola settings
              </Link>
              .
            </p>
          </>
        ) : (
          <>
            <p className="font-medium text-foreground">Waiting for your Granola note</p>
            <p className="text-muted-foreground">
              It comes into Orbit a few minutes after Granola finishes the notes. Granola didn&apos;t open? It needs
              the desktop app on this computer.
            </p>
          </>
        )}
      </div>
      <Button type="button" variant="ghost" size="icon-sm" className="shrink-0" aria-label="Dismiss" onClick={clearGranolaWatch}>
        <X className="size-4" />
      </Button>
    </div>
  );
}
