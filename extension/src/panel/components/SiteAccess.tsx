/**
 * The per-site switches: which sites Orbit may read without being asked again.
 *
 * Lives in Settings. Reading a page never needs these — the icon click grants
 * the tab — so this is purely "follow me on this site without a click", with
 * the off-switch right beside the on-switch.
 */
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { KNOWN_SITES, grantedOrigins, requestSites, revokeSites } from "@/lib/permissions";

function useGrantedOrigins() {
  const [granted, setGranted] = useState<string[]>([]);
  const refresh = () => void grantedOrigins().then(setGranted);
  // Chrome's own menus change access too. The panel stays in view beside them, so coming
  // back to it from one is a focus, not a change of visibility.
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return { granted, refresh };
}

export function SiteAccessList({ onTurnedOn }: { onTurnedOn: () => void }) {
  const { granted, refresh } = useGrantedOrigins();

  // Synchronous inside the click: awaiting first loses the gesture and Chrome
  // rejects the request.
  const toggle = (origin: string, on: boolean) => {
    const answer = on ? revokeSites([origin]) : requestSites([origin]);
    void answer.then((ok) => {
      refresh();
      if (ok && !on) onTurnedOn();
    });
  };

  return (
    <ul className="-mx-2">
      {KNOWN_SITES.map(({ origin, label }) => {
        const on = granted.includes(origin);
        return (
          <li key={origin}>
            <button
              role="switch"
              aria-checked={on}
              aria-label={`${on ? "Turn off" : "Turn on"} ${label}`}
              onClick={() => toggle(origin, on)}
              className="flex w-full items-center gap-2 rounded-[var(--radius)] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--accent)]"
            >
              <span className="flex-1">{label}</span>
              <span
                aria-hidden
                className={cn(
                  "flex h-4 w-7 shrink-0 rounded-full border p-px",
                  on ? "justify-end border-[var(--primary)] bg-[var(--primary)]" : "border-[var(--muted-foreground)]"
                )}
              >
                <span
                  className={cn("h-3 w-3 rounded-full", on ? "bg-[var(--background)]" : "bg-[var(--muted-foreground)]")}
                />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
