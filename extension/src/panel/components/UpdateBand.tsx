/**
 * "A newer build exists" — one band, only when true.
 *
 * It sits below the verdict rather than in it: the verdict is the answer to
 * "do I know this person", and an update notice is never more important than
 * that answer.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowUpCircle } from "lucide-react";
import { browser, type UpdateCheck } from "@/lib/browser";
import { updateOutcomeCopy } from "../state/update-status";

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
    <div className="flex min-h-[28px] shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-1 text-[11px] leading-snug">
      <ArrowUpCircle size={11} className="shrink-0 text-[var(--primary)]" />
      <span role="status" className="min-w-0 flex-1 text-[var(--muted-foreground)]">
        {told ?? "A newer Orbit extension is ready"}
      </span>
      {told ? null : (
        <button
          onClick={() => void update()}
          disabled={asking || unsaved}
          title={unsaved ? "Save or discard what you typed first" : undefined}
          className="shrink-0 text-[var(--primary)] hover:underline disabled:opacity-50"
        >
          Update
        </button>
      )}
    </div>
  );
}
