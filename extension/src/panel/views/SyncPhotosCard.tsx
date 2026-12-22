import { useEffect, useRef, useState } from "react";
import type { OrbitApi } from "@/lib/api";
import { harvestConnectionsStep } from "@/lib/page";
import { Button, Meta, MicroLabel, Section } from "../components/ui";

const STEP_PAUSE_MS = 1_200;
const BATCH_SIZE = 50;
const MAX_STALL_STEPS = 3;

type SyncState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "done" }
  | { kind: "stopped" }
  | { kind: "error"; message: string };

/**
 * One-click LinkedIn Connections photo harvester.
 *
 * Scrolls the already-open LinkedIn Connections tab in your own browser (residential IP, zero
 * HTTP 999, zero API quota), deduplicates headshots in memory, and uploads new batches of 50
 * to `POST /api/extension/avatars` (strictly per-account, never entering the shared pool).
 */
export function SyncPhotosCard({ api }: { api: OrbitApi }) {
  const [force, setForce] = useState(false);
  const [state, setState] = useState<SyncState>({ kind: "idle" });
  const [counts, setCounts] = useState({ found: 0, matched: 0, saved: 0 });
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const stop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setState((prev) => (prev.kind === "running" ? { kind: "stopped" } : prev));
  };

  const start = async () => {
    if (state.kind === "running") return;
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ kind: "running" });
    setCounts({ found: 0, matched: 0, saved: 0 });

    const seen = new Set<string>();
    let found = 0;
    let matched = 0;
    let saved = 0;
    let lastScrollHeight = 0;
    let stalledSteps = 0;

    try {
      while (!controller.signal.aborted) {
        const step = await harvestConnectionsStep();
        if (controller.signal.aborted) break;
        if (!step.ok) {
          setState({ kind: "error", message: step.message });
          return;
        }

        const fresh = step.avatars.filter((a) => {
          if (seen.has(a.slug)) return false;
          seen.add(a.slug);
          return true;
        });
        found += fresh.length;

        for (let i = 0; i < fresh.length; i += BATCH_SIZE) {
          if (controller.signal.aborted) break;
          const chunk = fresh.slice(i, i + BATCH_SIZE);
          const res = await api.syncAvatars(
            chunk,
            controller.signal,
            force ? { force: true } : undefined
          );
          matched += res.matched;
          saved += res.saved;
          setCounts({ found, matched, saved });
        }
        setCounts({ found, matched, saved });

        const grew = step.scrollHeight > lastScrollHeight;
        lastScrollHeight = Math.max(lastScrollHeight, step.scrollHeight);
        if (fresh.length === 0 && !step.clickedMore && !grew) {
          stalledSteps += 1;
          if (stalledSteps >= MAX_STALL_STEPS) {
            setState({ kind: "done" });
            return;
          }
        } else {
          stalledSteps = 0;
        }

        await new Promise((resolve) => setTimeout(resolve, STEP_PAUSE_MS));
      }
      if (!controller.signal.aborted) setState({ kind: "stopped" });
    } catch (error) {
      if (controller.signal.aborted) return;
      setState({
        kind: "error",
        message: error instanceof Error ? error.message : "Couldn't sync connection photos.",
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const running = state.kind === "running";

  return (
    <Section hairline={false} className="border-b border-[var(--border)] bg-[var(--muted)]">
      <div className="space-y-2">
        <div>
          <MicroLabel>Profile photos</MicroLabel>
          <Meta className="mt-1">
            Scrolls your connections list and fills matching Orbit contacts straight from your
            browser — no server quota, no HTTP 999.
          </Meta>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
          <input
            type="checkbox"
            checked={force}
            disabled={running}
            onChange={(e) => setForce(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--primary)]"
          />
          Also refresh existing photos (never replaces uploads)
        </label>

        <div className="flex items-center gap-2">
          {running ? (
            <Button size="sm" variant="outline" onClick={stop}>
              Stop
            </Button>
          ) : (
            <Button size="sm" onClick={() => void start()}>
              Sync connection photos
            </Button>
          )}
          {counts.found > 0 || running ? (
            <Meta className="tabular-nums">
              {counts.found} found · {counts.matched} matched · {counts.saved} saved
            </Meta>
          ) : null}
        </div>

        {state.kind === "done" ? (
          <Meta>
            Finished: saved {counts.saved} photo{counts.saved === 1 ? "" : "s"} to your Orbit contacts.
          </Meta>
        ) : state.kind === "stopped" ? (
          <Meta>Stopped. Saved {counts.saved} so far.</Meta>
        ) : state.kind === "error" ? (
          <Meta className="text-[var(--destructive)]">{state.message}</Meta>
        ) : null}
      </div>
    </Section>
  );
}
