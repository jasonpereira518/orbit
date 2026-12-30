"use client";

import { formatDay } from "@/lib/dates";
import { DatePickerButton } from "@/components/ui/date-picker";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";
import { format } from "date-fns";
import { longRelativeLabel } from "@/lib/relative-date";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";
import { unchanged } from "@/lib/edit-draft";
import { endReminderSaves, runEdit, toast } from "@/lib/toast";
import {
  deleteInteraction,
  getInteractionDetail,
  resummarizeInteraction,
  updateInteraction,
  type InteractionDetail,
} from "@/actions/contacts";
import { setActionItemStatus } from "@/actions/action-items";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  SELECTABLE_INTERACTION_TYPES,
  interactionFamilySpec,
  interactionTypeLabel,
  interactionTypeSpec,
  normalizeInteractionType,
} from "@/lib/interaction-types";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { TOAST_COPY } from "@/lib/toast-copy";
import { editTarget } from "@/lib/interaction-edit";

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </p>
  );
}

/**
 * The detail behind one timeline node.
 *
 * Laid out as a document — fixed header, scrolling body, pinned footer — rather than a stack
 * that ends wherever the content happens to stop. A thin interaction (a line of notes and
 * nothing else) is common, and the previous layout left its action bar floating in the middle
 * of an empty panel, which read as broken rather than merely empty. The footer being welded to
 * the bottom edge is what makes "not much here" look deliberate.
 *
 * Contact identity is deliberately absent: this only opens from that contact's own profile, so
 * a name and avatar would restate the page behind it.
 */
/** The fields a timeline row already has, so the header can draw before the detail lands. */
export type InteractionPreview = {
  id: string;
  interactionType: string;
  interactionDate: Date | string;
};

/** The edit form, and the interaction its fields came from. */
type Draft = { id: string; type: string; date: string; summary: string; notes: string };

export function InteractionDetailSheet({
  interactionId,
  preview,
  canReorder,
  onReorder,
  canStep,
  onStep,
  onOpenChange,
}: {
  interactionId: string | null;
  preview?: InteractionPreview | null;
  canReorder: { up: boolean; down: boolean };
  onReorder: (direction: -1 | 1) => void;
  /** Whether a newer/older interaction exists to step to. */
  canStep: { newer: boolean; older: boolean };
  /** -1 steps to the newer interaction, 1 to the older — matching the timeline's order. */
  onStep: (direction: -1 | 1) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const [pending, start] = useTransition();
  const [detail, setDetail] = useState<InteractionDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const editingId = draft?.id ?? null;
  // Derived, like `loading`: the form is open only on the interaction its fields were seeded
  // from. Stepping away, or the sheet losing its row under a refresh, closes it with no
  // effect to keep in step, and Save can only write to the id the fields came from.
  const form = editTarget(editingId, interactionId) ? draft : null;
  const editing = form !== null;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());

  // What is open now. Try again on an edit can work, and load, long after: by then this may be
  // another interaction, or a form with something newer in it.
  const now = useRef({ interactionId, editing });
  useEffect(() => {
    now.current = { interactionId, editing };
  });

  const load = useCallback(
    async (id: string) => {
      try {
        const loaded = await getInteractionDetail(id);
        if (now.current.interactionId === id) setDetail(loaded);
      } catch (err) {
        if (now.current.interactionId !== id) return;
        toast.error(
          friendlyError(err, "Couldn’t load this interaction — try again?")
        );
        if (!now.current.editing) onOpenChange(false);
      }
    },
    [onOpenChange]
  );

  // Derived, not stored: the sheet is loading exactly while the detail it holds is not the
  // one that was asked for. One less piece of state to keep in step.
  const loading = Boolean(interactionId) && detail?.id !== interactionId;

  useEffect(() => {
    if (!interactionId) return;
    void load(interactionId);
  }, [interactionId, load]);

  /** Closing resets here rather than in an effect, so reopening never flashes stale detail. */
  function close() {
    setDetail(null);
    setDraft(null);
    setConfirmOpen(false);
    setChecked(new Set());
    onOpenChange(false);
  }

  function beginEdit() {
    // The footer still shows while the next interaction loads; don't seed from the old one.
    if (!detail || detail.id !== interactionId) return;
    setDraft({
      id: detail.id,
      type: normalizeInteractionType(detail.interactionType),
      date: format(new Date(detail.interactionDate), "yyyy-MM-dd"),
      summary: (detail.aiSummary || "").trim(),
      notes: (detail.rawNotes || "").trim(),
    });
  }

  function saveEdit() {
    if (!form || !detail) return;
    // Only a day that was changed: sent back as it stood, it would move the note to noon.
    // Decided now, not in `save`: Try again can run after the note was loaded anew.
    const moved = form.date !== format(new Date(detail.interactionDate), "yyyy-MM-dd");
    start(async () => {
      await runEdit({
        key: `interaction:${form.id}`,
        failure: TOAST_COPY.saveFailed,
        save: async () => {
          await updateInteraction(form.id, {
            interactionType: form.type,
            ...(moved ? { interactionDate: form.date } : {}),
            aiSummary: form.summary.trim(),
            rawNotes: form.notes.trim(),
          });
          toast.success("Interaction updated");
          setDraft((current) => (unchanged(current, form) ? null : current));
          await load(form.id);
        },
      });
    });
  }

  function resummarize() {
    if (!detail) return;
    start(async () => {
      try {
        await resummarizeInteraction(detail.id);
        toast.success("Summary refreshed");
        await load(detail.id);
      } catch (err) {
        toast.error(
          friendlyError(err, "Couldn’t summarize those notes — try again?")
        );
      }
    });
  }

  function remove() {
    if (!detail) return;
    setConfirmOpen(false);
    start(async () => {
      try {
        await deleteInteraction(detail.id);
        toast.success("Interaction deleted");
        close();
      } catch (err) {
        toast.error(friendlyError(err, TOAST_COPY.deleteFailed));
      }
    });
  }

  function toggleItem(id: string) {
    // Outside `start`, or React would hold the check back until the save is done.
    const saving = runEdit({
      key: `action-item:${id}`,
      failure: "Couldn’t update that action item — try again?",
      save: async () => {
        setChecked((prev) => new Set(prev).add(id));
        // The reminder that came with it, if any, is done too.
        endReminderSaves("any");
        await setActionItemStatus(id, "done");
      },
      onFailure: () =>
        setChecked((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        }),
    });
    start(async () => void (await saving));
  }

  // Read off the spec at the point of use: binding a lookup's result to a capitalized
  // local reads as constructing a component during render.
  // While the detail loads, the header shows what the clicked row already knows about the same
  // interaction — its type and date — instead of "Interaction · Loading…". Only a preview for
  // the interaction actually requested; the body still waits for the detail.
  const header =
    detail && detail.id === interactionId
      ? detail
      : preview && preview.id === interactionId
        ? preview
        : null;
  const typeSpec = interactionTypeSpec(header?.interactionType ?? null);
  const typeFamily = interactionFamilySpec(header?.interactionType ?? null);
  const hasNotes = Boolean(detail?.rawNotes?.trim());
  const canMove = canReorder.up || canReorder.down;

  return (
    <Sheet
      open={Boolean(interactionId)}
      onOpenChange={(next) => !next && close()}
    >
      {/* The popup itself must NOT scroll — SheetFooter pins with `mt-auto`, which only
          works when the body is the scroller. */}
      <SheetContent className="overflow-hidden sm:max-w-lg">
        <SheetHeader className="border-b border-border/50 pb-4 pr-12">
          <div className="flex items-start gap-3">
            <span
              className={cn(
                "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border",
                typeFamily.node
              )}
            >
              <typeSpec.icon className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <SheetTitle>
                {header
                  ? interactionTypeLabel(header.interactionType)
                  : "Interaction"}
              </SheetTitle>
              {/* Not truncated: at the panel's desktop width the compact date fits on one
                  line, and on a narrow viewport wrapping to two reads better than clipping
                  the year off the end. */}
              <SheetDescription>
                {header
                  ? `${formatDay(header.interactionDate)} · ${longRelativeLabel(new Date(header.interactionDate))}`
                  : "Loading…"}
              </SheetDescription>
            </div>
            {canStep.newer || canStep.older ? (
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  disabled={pending || editing || !canStep.newer}
                  aria-label="Newer interaction"
                  onClick={() => onStep(-1)}
                >
                  <ChevronUp className="size-4" />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  disabled={pending || editing || !canStep.older}
                  aria-label="Older interaction"
                  onClick={() => onStep(1)}
                >
                  <ChevronDown className="size-4" />
                </Button>
              </div>
            ) : null}
          </div>
        </SheetHeader>

        {loading ? (
          <div className="flex-1 space-y-3 overflow-y-auto px-4">
            <Skeleton className="h-4 w-32 rounded" />
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        ) : !detail ? (
          <div className="flex-1" />
        ) : form ? (
          <div className="flex-1 space-y-4 overflow-y-auto px-4 pb-2">
            <div className="space-y-2">
              <Label id="interaction-edit-type-label">Type</Label>
              <div
                role="group"
                aria-labelledby="interaction-edit-type-label"
                className="grid grid-cols-3 gap-1.5"
              >
                {SELECTABLE_INTERACTION_TYPES.map((t) => {
                  const fam = interactionFamilySpec(t.value);
                  const on = t.value === form.type;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setDraft({ ...form, type: t.value })}
                      className={cn(
                        "flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs transition-colors",
                        on
                          ? fam.chip
                          : "border-border/60 text-muted-foreground hover:text-ink"
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          on ? fam.dot : "bg-muted-foreground/40"
                        )}
                      />
                      <span className="truncate">{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-interaction-date">Date</Label>
              <DatePickerButton
                id="edit-interaction-date"
                className="w-full justify-start font-normal"
                value={form.date || null}
                onSelect={(date) => setDraft({ ...form, date })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-interaction-summary">Summary</Label>
              <Input
                id="edit-interaction-summary"
                value={form.summary}
                onChange={(e) => setDraft({ ...form, summary: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-interaction-notes">Notes</Label>
              <Textarea
                id="edit-interaction-notes"
                rows={8}
                value={form.notes}
                onChange={(e) => setDraft({ ...form, notes: e.target.value })}
              />
            </div>
          </div>
        ) : (
          <div className="flex-1 space-y-5 overflow-y-auto px-4 pb-2">
            <div>
              <SectionLabel>What you learned</SectionLabel>
              {detail.aiSummary?.trim() ? (
                <p className="text-sm leading-relaxed text-ink">
                  {detail.aiSummary.trim()}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  {hasNotes
                    ? "No summary yet — Summarize pulls one out of the notes."
                    : "No summary yet. Add notes and this fills itself in."}
                </p>
              )}
            </div>

            {detail.topics.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {detail.topics.map((topic) => (
                  <Badge key={topic} variant="outline" className="text-2xs">
                    {topic}
                  </Badge>
                ))}
              </div>
            )}

            {detail.actionItems.length > 0 && (
              <div>
                <SectionLabel>Action items</SectionLabel>
                <div className="space-y-2">
                  {detail.actionItems.map((item) => {
                    const done = item.status === "done" || checked.has(item.id);
                    return (
                      <label
                        key={item.id}
                        className="flex items-start gap-3 rounded-xl border border-border/50 p-3"
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={done}
                          disabled={
                            pending || done || !detail.actionItemsCheckable
                          }
                          onCheckedChange={() => !done && toggleItem(item.id)}
                          aria-label={`Mark "${item.text}" done`}
                        />
                        <div className="min-w-0 flex-1">
                          <p
                            className={cn(
                              "text-sm",
                              done
                                ? "text-muted-foreground line-through"
                                : "text-ink"
                            )}
                          >
                            {item.text}
                          </p>
                          {item.reminderId ? (
                            <Badge
                              variant="outline"
                              className="mt-1 text-3xs"
                            >
                              reminder set
                            </Badge>
                          ) : null}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Above "Also came up" and below the action items, because this is context for
                everything already read: the per-person summary at the top answers "what did
                THEY say", and this answers "what was the meeting". */}
            {detail.meeting && (
              <div>
                <SectionLabel>From the meeting</SectionLabel>
                <div className="space-y-2 rounded-xl border border-border/50 bg-muted/20 p-3">
                  <p className="text-sm font-medium text-ink">{detail.meeting.title}</p>
                  {detail.meeting.summary.trim() && (
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      {detail.meeting.summary.trim()}
                    </p>
                  )}
                  {detail.meeting.decisions.length > 0 && (
                    <div>
                      <p className="mb-1 text-xs font-medium text-muted-foreground">
                        Decided
                      </p>
                      <ul className="space-y-1">
                        {detail.meeting.decisions.map((d, i) => (
                          <li
                            key={`${i}-${d}`}
                            className="flex gap-2 text-sm leading-relaxed text-ink"
                          >
                            <span aria-hidden className="text-muted-foreground">
                              &middot;
                            </span>
                            <span className="min-w-0 flex-1">{d}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            )}

            {detail.mentions.length > 0 && (
              <div>
                <SectionLabel>Also came up</SectionLabel>
                <div className="flex flex-wrap gap-1.5">
                  {detail.mentions.map((m) => (
                    <IntentLink
                      key={m.contactId}
                      href={`/contacts/${m.contactId}`}
                      className="rounded-full border border-border/60 px-2.5 py-1 text-xs text-ink transition-colors hover:border-primary/50 hover:text-primary"
                    >
                      {m.fullName}
                    </IntentLink>
                  ))}
                </div>
              </div>
            )}

            <div>
              <SectionLabel>Notes</SectionLabel>
              {hasNotes ? (
                <p className="whitespace-pre-wrap rounded-xl border border-border/50 bg-muted/30 p-3 text-sm leading-relaxed text-ink">
                  {detail.rawNotes!.trim()}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Nothing was written down for this one.
                </p>
              )}
              {/* The way back to everything the capture produced — the other people, the
                  reminders, the original photos. Reuses the affordance `reminder-card.tsx`
                  already has rather than inventing one. */}
              {detail.batchId && (
                <Link
                  href={`/capture/${detail.batchId}`}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-border/60 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
                >
                  <NotebookPen className="size-3" />
                  {detail.meeting ? "Meeting notes" : "The capture this came from"}
                </Link>
              )}
            </div>
          </div>
        )}

        {detail ? (
          <SheetFooter className="flex-row items-center gap-2 border-t border-border/50">
            {editing ? (
              <>
                <Button type="button" size="sm" disabled={pending} onClick={saveEdit}>
                  {pending ? "Saving…" : "Save"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => setDraft(null)}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  disabled={pending}
                  onClick={beginEdit}
                >
                  <Pencil className="size-3.5" />
                  Edit
                </Button>
                {hasNotes ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    disabled={pending}
                    onClick={resummarize}
                  >
                    <Sparkles className="size-3.5" />
                    {pending ? "Working…" : "Summarize"}
                  </Button>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger
                    type="button"
                    aria-label="More actions"
                    className="ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-[9rem]">
                    {canMove ? (
                      <>
                        <DropdownMenuItem
                          disabled={pending || !canReorder.up}
                          onClick={() => onReorder(-1)}
                        >
                          <ArrowUp />
                          Move earlier
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={pending || !canReorder.down}
                          onClick={() => onReorder(1)}
                        >
                          <ArrowDown />
                          Move later
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </>
                    ) : null}
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={pending}
                      onClick={() => setConfirmOpen(true)}
                    >
                      <Trash2 />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </SheetFooter>
        ) : null}
      </SheetContent>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Delete this interaction?"
        description="Its notes and action items go with it. Reminders it created are kept. This cannot be undone."
        confirmLabel={
          <>
            <Trash2 className="size-3.5" />
            Delete interaction
          </>
        }
        destructive
        onConfirm={remove}
      />
    </Sheet>
  );
}
