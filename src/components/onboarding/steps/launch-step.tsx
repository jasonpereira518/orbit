"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { startInAppTour } from "@/actions/tour";
import { OnboardingMark } from "@/components/onboarding/onboarding-mark";
import { useEnterOrbit } from "@/components/onboarding/orbit-scene";
import { Button } from "@/components/ui/button";
import { JobStatusIcon } from "@/components/jobs/job-card";
import { Stagger, StaggerItem, StepHeading } from "@/components/onboarding/onboarding-ui";
import { friendlyError } from "@/lib/errors";
import { sleep } from "@/lib/async";
import type { WelcomePlanet } from "@/lib/welcome-planets";

/**
 * The last stage step on the tour path. It runs the handoff on arrival — one server action
 * that stamps the gate flag, opens the tour and plants the example people — then sends the
 * person to the dashboard, where the coach rail picks them up. A failed seed is not a
 * failed tour: the retry and the "anyway" button both exist so nobody is stranded here.
 */
/**
 * How long the stage holds at least, so the status reads as a moment rather than a flash (the
 * action itself often lands in well under a second). Shorter than it was: "Enter orbit"
 * follows it now and carries the finish.
 */
const HOLD_MS = 2400;
/** The last stretch: the done state shows before "Enter orbit" takes over. */
const FINISH_MS = 380;

export function LaunchStep({ planet }: { planet: WelcomePlanet }) {
  const orbit = useEnterOrbit(planet);
  const [state, setState] = useState<{ phase: "working" | "done" | "failed"; error?: string }>({
    phase: "working",
  });
  const [attemptKey, setAttemptKey] = useState(0);
  const attempt = useRef(0);

  // The retry button's own handler: it may flip state synchronously before starting again.
  const launch = () => {
    setState({ phase: "working" });
    setAttemptKey((k) => k + 1);
    run();
  };

  // Only the async callbacks below touch state, which is what keeps the mount effect from
  // calling setState synchronously during render.
  const run = () => {
    const mine = ++attempt.current;
    const hold = sleep(HOLD_MS);
    Promise.all([startInAppTour(), hold])
      .then(([res]) => {
        if (mine !== attempt.current) return;
        setState({ phase: "done" });
        // `land` is a full load that replaces this entry: the action revalidates (its
        // response can snap a client push back here), and Back from the dashboard should not
        // restore a cached stage mid-tour. The server sends a stale /onboarding on to the
        // dashboard.
        window.setTimeout(() => {
          orbit.begin();
          void orbit.land(res.redirectTo);
        }, FINISH_MS);
      })
      .catch((err) => {
        if (mine !== attempt.current) return;
        setState({
          phase: "failed",
          error: friendlyError(err, "Couldn’t set the stage — the tour still works with an empty orbit"),
        });
      });
  };

  // Runs once on arrival. The action is idempotent, so a React strict-mode double mount
  // costs a second no-op write, not a second tour. An effect event, so `run` (which reads
  // `orbit`) is not a dependency that could re-fire it.
  const runOnArrival = useEffectEvent(run);
  useEffect(() => {
    runOnArrival();
  }, []);

  return (
    <>
      <Stagger className="mx-auto flex max-w-lg flex-col items-center text-center">
        <StaggerItem className="mb-5">
          <OnboardingMark size={96} />
        </StaggerItem>
        <StepHeading eyebrow="Almost there" title="Setting the stage" center>
          Orbit is adding six example people so every page has something to show. They’re clearly
          marked and disappear when the tour ends.
        </StepHeading>
        {state.phase === "failed" && (
          <StaggerItem className="mt-6 space-y-3">
            <p className="text-[0.8125rem] text-warning" role="status">
              {state.error}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="button" className="h-10 px-4" onClick={launch}>
                Try again
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="h-10 px-4"
                onClick={() => window.location.replace("/dashboard")}
              >
                Start the tour anyway
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </StaggerItem>
        )}
        {state.phase !== "failed" && (
          <StaggerItem className="mt-7 w-full max-w-md">
            {/* The work is one server action with no measurable progress, so this says what
                is happening and shows no fill. */}
            <p
              key={attemptKey}
              className="flex items-center justify-center gap-2 text-[0.8125rem] text-muted-foreground"
              role="status"
            >
              <JobStatusIcon phase={state.phase === "done" ? "done" : "running"} />
              {state.phase === "done" ? "Ready. Opening your dashboard…" : "Adding your example people…"}
            </p>
          </StaggerItem>
        )}
      </Stagger>
      {orbit.scene}
    </>
  );
}
