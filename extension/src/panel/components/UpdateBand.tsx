/**
 * "A newer build exists" — one strip, only when true.
 *
 * A strip rather than the headline, and the last of them: the headline is about
 * whoever is on screen, and an update is never more important than that.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowUpCircle } from "lucide-react";
import { browser, type UpdateCheck } from "@/lib/browser";
import { updateOutcomeCopy } from "../state/update-status";
import { Strip } from "./chassis";

export function UpdateBand({
  unsaved,
}: {
  /** Something typed isn't saved yet. Updating restarts Orbit, which would lose it. */
  unsaved: boolean;
}) {
  const [outcome, setOutcome] = useState<UpdateCheck | null>(null);
  const [asking, setAsking] = useState(false);
  // Something may be typed before Chrome answers.
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  // Or the account may change, and with it the screen this was pressed on.
  const goneRef = useRef(false);
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
    };
  }, []);

  const update = async () => {
    setAsking(true);
    // Its answer is kept: asked again soon after, Chrome only says it was asked too often.
    const answer = outcome ?? (await browser().requestUpdateCheck());
    if (goneRef.current) return;
    setOutcome(answer);
    setAsking(false);
    if (updateOutcomeCopy(answer).reload && !unsavedRef.current) browser().reloadExtension();
  };

  const told = outcome && updateOutcomeCopy(outcome).message;

  return (
    <Strip>
      <ArrowUpCircle size={11} className="shrink-0 text-[var(--primary)]" />
      <span role="status" className="min-w-0 flex-1">
        {told ??
          `A newer Orbit extension is ready${unsaved ? ". Save or discard what you typed first." : ""}`}
      </span>
      {told ? null : (
        <button
          onClick={() => void update()}
          disabled={asking || unsaved}
          className="shrink-0 text-[var(--primary)] hover:underline disabled:opacity-50"
        >
          Update
        </button>
      )}
    </Strip>
  );
}
