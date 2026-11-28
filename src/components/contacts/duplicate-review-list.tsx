"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { IntentLink } from "@/components/ui/intent-link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SuccessCheck } from "@/components/motion/success-check";
import {
  dismissDuplicatePair,
  mergeDuplicatePair,
  undoMerge,
  type RecentMerge,
} from "@/actions/duplicates";
import type { DuplicateCandidate, DuplicatePair } from "@/lib/duplicate-review";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { TOAST_COPY } from "@/lib/toast-copy";

function describe(c: DuplicateCandidate) {
  return [c.title, c.company].filter(Boolean).join(" · ");
}

/**
 * One side of a pair.
 *
 * `interactionCount` is shown because it is the number that decides which side to keep —
 * merging into the emptier record is the mistake people actually make, and the fold only
 * fills blanks, so the fuller row should almost always survive.
 */
function Side({
  contact,
  role,
  selected,
  onSelect,
}: {
  contact: DuplicateCandidate;
  role: "keep" | "merge";
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "flex-1 rounded-lg border p-3 text-left transition-colors",
        selected
          ? "border-primary bg-primary/5"
          : "border-border/60 hover:border-border hover:bg-muted/40"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{contact.fullName}</span>
        {selected ? (
          <Badge variant="secondary" className="shrink-0">
            Keep
          </Badge>
        ) : null}
      </div>
      {describe(contact) ? (
        <p className="mt-0.5 truncate text-sm text-muted-foreground">{describe(contact)}</p>
      ) : null}
      {contact.email ? (
        <p className="truncate text-xs text-muted-foreground">{contact.email}</p>
      ) : null}
      <p className="mt-1 text-xs text-muted-foreground">
        {contact.interactionCount === 1
          ? "1 interaction"
          : `${contact.interactionCount} interactions`}
      </p>
      <span className="sr-only">
        {selected
          ? `${contact.fullName} will be kept`
          : `Keep ${contact.fullName} instead`}
        {role === "merge" ? " (currently the record being merged away)" : ""}
      </span>
    </button>
  );
}

/**
 * The model's read on a pair, in words. A hint only: the queue is ordered by it, but nothing
 * merges without a click, and the person's own judgement is the one that counts.
 */
function decisionHint(decision: DuplicatePair["decision"]): string | null {
  if (!decision) return null;
  const who = decision.engine === "jev" ? "decision model" : "your AI model";
  const p = decision.sameProbability;
  if (p >= 0.7) return `Likely the same person, says the ${who}`;
  if (p <= 0.3) return `Likely two different people, says the ${who}`;
  return `Hard to tell, says the ${who}`;
}

function PairCard({
  pair,
  onHold,
  onRelease,
}: {
  pair: DuplicatePair;
  /** Keep this card on screen even once the server's list drops it (see `useHeldPairs`). */
  onHold: (pair: DuplicatePair) => void;
  onRelease: (pair: DuplicatePair) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Which side survives. Defaults to the older contact, matching how every automatic merge
  // picks a winner, but the user can flip it — the fuller record is often the newer one.
  const [keepId, setKeepId] = useState(pair.keep.id);
  // `leaving` plays the exit (`.pair-leave` in theme.css): a merge fuses the two records into
  // the kept one, confirms, then folds; a dismissal just folds. The list holds the card until
  // the fold ends, because the action's revalidation drops it from the server's list at once.
  const [leaving, setLeaving] = useState<null | "merged" | "dismissed">(null);
  const finished = useRef(false);
  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onRelease(pair);
    router.refresh();
  }, [onRelease, pair, router]);
  // Backstop for an animationend that never comes (a tab hidden mid-exit, say).
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(finish, 1600);
    return () => window.clearTimeout(t);
  }, [leaving, finish]);

  const keep = keepId === pair.keep.id ? pair.keep : pair.merge;
  const drop = keepId === pair.keep.id ? pair.merge : pair.keep;

  const onMerge = () => {
    onHold(pair);
    startTransition(async () => {
      try {
        await mergeDuplicatePair(keep.id, drop.id, pair.reason);
        setLeaving("merged");
        toast.success(`Merged into ${keep.fullName}`, {
          description: "The other record is hidden — you can undo this below",
        });
      } catch (err) {
        onRelease(pair);
        // The description used to carry `err.message`, which production turns into the
        // Server Components digest. See `friendlyError`.
        toast.error(friendlyError(err, TOAST_COPY.mergeFailed));
      }
    });
  };

  const onDismiss = () => {
    onHold(pair);
    startTransition(async () => {
      // By contact ids, not by suggestion id: a pair found by scanning for a shared name has
      // no stored row yet, and dismissing it is what creates one.
      // Guarded like its siblings: unhandled, a failure here threw inside the transition.
      try {
        await dismissDuplicatePair(pair.keep.id, pair.merge.id);
        setLeaving("dismissed");
        toast.success("Dismissed", { description: "This pair won’t be suggested again" });
      } catch (err) {
        onRelease(pair);
        toast.error(friendlyError(err, "Couldn’t dismiss that pair — try again?"));
      }
    });
  };

  return (
    <div
      className="pair-leave"
      data-leaving={leaving ?? undefined}
      onAnimationEnd={(e) => {
        if (e.animationName === "pair-fold") finish();
      }}
    >
      <div>
        <Card className="group/card" data-size="sm">
          <CardHeader className="pb-2">
            <CardTitle as="h3" className="flex items-center gap-2 text-sm">
              {pair.reason}
              {!pair.certain ? (
                <Badge variant="outline" className="font-normal">
                  Not certain
                </Badge>
              ) : null}
            </CardTitle>
            {decisionHint(pair.decision) ? (
              <p className="text-xs text-muted-foreground">{decisionHint(pair.decision)}</p>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-3">
            <div
              className="pair-fuse flex flex-col gap-2 sm:flex-row sm:items-stretch"
              data-drop={drop.id === pair.keep.id ? "first" : "second"}
            >
              <Side
                contact={pair.keep}
                role="keep"
                selected={keepId === pair.keep.id}
                onSelect={() => setKeepId(pair.keep.id)}
              />
              <div className="flex items-center justify-center px-1 text-muted-foreground">
                <ArrowRight className="h-4 w-4 rotate-90 sm:rotate-0" aria-hidden />
              </div>
              <Side
                contact={pair.merge}
                role="merge"
                selected={keepId === pair.merge.id}
                onSelect={() => setKeepId(pair.merge.id)}
              />
            </div>
            {leaving === "merged" ? (
              <p className="pair-merged flex h-8 items-center gap-2 text-sm">
                <SuccessCheck />
                Merged into {keep.fullName}
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={onMerge} disabled={pending || leaving !== null}>
                  <Check className="h-4 w-4" aria-hidden />
                  Merge into {keep.fullName}
                </Button>
                {!pair.certain ? (
                  <Button size="sm" variant="ghost" onClick={onDismiss} disabled={pending || leaving !== null}>
                    <X className="h-4 w-4" aria-hidden />
                    Not the same person
                  </Button>
                ) : null}
                <IntentLink
                  href={`/contacts/${drop.id}`}
                  className="ml-auto text-xs text-muted-foreground underline-offset-4 hover:underline"
                >
                  Review {drop.fullName}
                </IntentLink>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

const pairKey = (p: DuplicatePair) => `${p.keep.id}:${p.merge.id}`;

/**
 * The server's list, plus any pair still playing its exit, back at the place it held. A merge
 * or dismissal revalidates the page, so without this the card would vanish the moment the
 * action answers, before its fuse-and-fold could play.
 */
function useHeldPairs(proposed: DuplicatePair[]) {
  const [held, setHeld] = useState<Record<string, { pair: DuplicatePair; index: number }>>({});
  const rows = useMemo(() => {
    const out = [...proposed];
    const live = new Set(proposed.map(pairKey));
    Object.values(held)
      .sort((a, b) => a.index - b.index)
      .forEach(({ pair, index }) => {
        if (!live.has(pairKey(pair))) out.splice(Math.min(index, out.length), 0, pair);
      });
    return out;
  }, [proposed, held]);
  const hold = (pair: DuplicatePair) =>
    setHeld((h) => ({ ...h, [pairKey(pair)]: { pair, index: rows.findIndex((r) => pairKey(r) === pairKey(pair)) } }));
  // Stable, so a card's exit timer isn't reset by every render of the list.
  const release = useCallback(
    (pair: DuplicatePair) =>
      setHeld((h) => {
        const next = { ...h };
        delete next[pairKey(pair)];
        return next;
      }),
    [],
  );
  return { rows, hold, release };
}

export function DuplicateReviewList({
  proposed,
  recentMerges,
  hideEmpty = false,
}: {
  proposed: DuplicatePair[];
  recentMerges: RecentMerge[];
  /** Another section on the page has something to review, so "Nothing to review" would be false. */
  hideEmpty?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const onUndo = (mergeId: string) =>
    startTransition(async () => {
      try {
        await undoMerge(mergeId);
        toast.success("Merge undone", { description: "The contact and its history are back" });
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, TOAST_COPY.undoFailed));
      }
    });

  const { rows, hold, release } = useHeldPairs(proposed);
  const nothingToDo = rows.length === 0 && !hideEmpty;

  return (
    <div className="space-y-8">
      {nothingToDo ? (
        <Card>
          <CardContent className="py-10 text-center">
            <p className="font-heading text-base">Nothing to review</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Duplicates are merged automatically whenever Orbit can tell two records are the
              same person. Only genuinely ambiguous pairs land here.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {rows.length > 0 ? (
        <section className="space-y-3">
          <div>
            <h2 className="font-heading text-lg">Possibly the same person</h2>
            <p className="text-sm text-muted-foreground">
              These share a name and nothing else, which two different people can do — so
              Orbit left them alone rather than guessing.
            </p>
          </div>
          <div className="space-y-3">
            {rows.map((pair) => (
              <PairCard
                key={pairKey(pair)}
                pair={pair}
                onHold={hold}
                onRelease={release}
              />
            ))}
          </div>
        </section>
      ) : null}

      {recentMerges.length > 0 ? (
        <section className="space-y-3">
          <div>
            <h2 className="font-heading text-lg">Recently merged</h2>
            <p className="text-sm text-muted-foreground">
              Nothing is deleted by a merge. Undo restores the contact and everything that
              moved with it.
            </p>
          </div>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {recentMerges.map((merge) => (
              <li key={merge.id} className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    <span className="text-muted-foreground">{merge.loserName ?? "A contact"}</span>
                    <ArrowRight className="mx-1.5 inline h-3 w-3" aria-hidden />
                    <IntentLink
                      href={`/contacts/${merge.winnerId}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {merge.winnerName ?? "contact"}
                    </IntentLink>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {merge.reason ? `${merge.reason} · ` : ""}
                    {new Date(merge.mergedAt).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                    })}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onUndo(merge.id)}
                  disabled={pending}
                >
                  <Undo2 className="h-4 w-4" aria-hidden />
                  Undo
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
