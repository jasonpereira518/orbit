"use client";

import { useCallback, useEffect, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Compass, KeyRound, ListChecks, NotebookPen, Sparkles, Target, UserMinus, Users, X, type LucideIcon } from "lucide-react";
import { removeOnboardingExamples } from "@/actions/onboarding-examples";
import { restartTour, resumeTour } from "@/actions/tour";
import { ProTag } from "@/components/onboarding/onboarding-ui";
import { SuccessCheck } from "@/components/motion/success-check";
import { Section } from "@/components/dashboard/section";
import { progressWhenShown, type SetupProgress } from "@/components/dashboard/setup-progress";
import { Button, buttonVariants } from "@/components/ui/button";
import { friendlyError } from "@/lib/errors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

export type SetupChecklistItem = {
  id: string;
  label: string;
  detail: string;
  /** What its button says. */
  button: string;
  /** A page to go to, or an action the card runs itself. */
  href?: string;
  action?: "resume-tour" | "start-tour" | "remove-examples";
  tag?: "pro";
};

const ICONS: Record<string, LucideIcon> = {
  "ai-key": KeyRound,
  about: Target,
  connect: Users,
  people: Sparkles,
  log: NotebookPen,
  tour: Compass,
  "resume-tour": Compass,
  examples: UserMinus,
};

const DISMISS_KEY = "orbit-setup-checklist-dismissed-v1";
/** "open" once this device has shown items; "done" once it has played the finish. */
const PROGRESS_KEY = "orbit-setup-checklist-progress-v1";
const listeners = new Set<() => void>();

function readDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function readProgress() {
  try {
    return localStorage.getItem(PROGRESS_KEY);
  } catch {
    return null;
  }
}

function writeProgress(value: SetupProgress) {
  try {
    localStorage.setItem(PROGRESS_KEY, value);
  } catch {
    // Private mode or a full quota: the finish just doesn't play.
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * "Get set up": whatever onboarding left open, with live status, until it is all done
 * or dismissed on this device. The server section decides the items; this only renders them
 * and runs the three actions that are not links.
 *
 * The server snapshot is "dismissed", so nothing renders into the HTML and a dismissed card
 * never flashes before hydration reads localStorage.
 *
 * Finishing: the server sends no items once everything is done, usually on a later visit
 * (most items are done on other pages). A device that has shown the card ("open") plays
 * "You're set up" once, folds it away, and records "done", so it never plays again.
 */
export function SetupChecklistCard({
  items,
  done,
  leads = false,
}: {
  items: SetupChecklistItem[];
  done: number;
  /** First on the page (a new account), so it is in the server's HTML instead of arriving above what has painted. */
  leads?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const dismissed = useSyncExternalStore(subscribe, readDismissed, () => !leads);
  const progress = useSyncExternalStore(subscribe, readProgress, () => null);
  const open = items.length > 0;
  const dismiss = useCallback(() => {
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // Private mode or a full quota: the card just comes back next visit.
    }
    listeners.forEach((l) => l());
  }, []);
  const finished = useCallback(() => {
    writeProgress("done");
    listeners.forEach((l) => l());
  }, []);

  useEffect(() => {
    if (open) writeProgress(progressWhenShown(readProgress()));
  }, [open]);

  if (dismissed) return null;
  if (!open) {
    if (progress !== "open") return null;
    return (
      // Holds for a beat, then folds (`.setup-done`); the fold's end records "done".
      <div
        className="setup-done"
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) finished();
        }}
      >
        <div>
          <section
            role="status"
            aria-label="Setup finished"
            className="panel flex items-center gap-3 px-4 py-3"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent">
              <SuccessCheck className="size-4" delayMs={120} />
            </span>
            <p className="text-sm">
              <span className="font-medium text-ink">You’re set up</span>{" "}
              <span className="text-muted-foreground">Everything from onboarding is done.</span>
            </p>
          </section>
        </div>
      </div>
    );
  }

  const run = (action: NonNullable<SetupChecklistItem["action"]>) =>
    start(async () => {
      try {
        if (action === "remove-examples") {
          const res = await removeOnboardingExamples();
          toast.success(res.removed > 0 ? "Example people removed" : "No example people left to remove");
          router.refresh();
          return;
        }
        const res = action === "resume-tour" ? await resumeTour() : await restartTour();
        // A full load, so the rail mounts with the resumed stop (see help-settings.tsx).
        window.location.assign(res.redirectTo);
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t do that — try again?"));
      }
    });

  return (
    <Section
      title="Get set up"
      aside={
        <span className="flex items-center gap-1">
          <span className="type-support">
            {done} of {done + items.length} done
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="tap-target relative -mr-1.5 text-muted-foreground"
            onClick={dismiss}
            aria-label="Hide the setup steps"
          >
            <X aria-hidden />
          </Button>
        </span>
      }
    >
      <ul className="panel divide-y divide-border/70 px-4 py-1 sm:px-6 sm:py-1.5">
        {items.map((item) => {
          const Icon = ICONS[item.id] ?? ListChecks;
          return (
            <li key={item.id} className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-2 py-3.25 sm:grid-cols-[2.5rem_minmax(0,1fr)_auto]">
              <span className="flex size-10 items-center justify-center rounded-full bg-accent text-primary">
                <Icon className="size-[1.1875rem]" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="type-row flex flex-wrap items-center gap-1.5">
                  {item.label}
                  {item.tag === "pro" && <ProTag />}
                </span>
                <span className="type-support block">{item.detail}</span>
              </span>
              <span className="max-sm:col-start-2">
                {item.href ? (
                  <Link href={item.href} aria-label={`${item.button}: ${item.label}`} className={cn(buttonVariants({ variant: "outline" }), "max-sm:h-9")}>
                    {item.button}
                  </Link>
                ) : item.action ? (
                  <Button type="button" variant="outline" className="max-sm:h-9" disabled={pending} onClick={() => run(item.action!)}>
                    {item.button}
                  </Button>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
