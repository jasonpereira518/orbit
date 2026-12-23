"use client";

/**
 * Typed opportunities on a contact: what this relationship might actually produce.
 *
 * One quiet row each: what it is, its kind and status under it, its due day opposite.
 * Changing the status, editing and deleting are in the row's menu.
 *
 * Renders even when empty, unlike `ContactMentionsSection`, because it carries an Add button —
 * an empty section with an affordance is worth the space, an empty section without one is not.
 */
import { useState, useTransition } from "react";
import { Field } from "@/components/ui/field";
import { DatePickerButton } from "@/components/ui/date-picker";
import { useRouter } from "next/navigation";
import { formatDay } from "@/lib/dates";
import { Ellipsis, Plus } from "lucide-react";
import { UserFacingError } from "@/lib/errors";
import { runToastAction, toast } from "@/lib/toast";
import {
  createOpportunity,
  deleteOpportunity,
  restoreOpportunity,
  setOpportunityStatus,
  updateOpportunity,
} from "@/actions/opportunities";
import { PROFILE_ACTION, PROFILE_ROWS, ProfileSection } from "@/components/contacts/profile-section";
import { revealInteraction } from "@/components/contacts/reveal-interaction";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  OPPORTUNITY_KINDS,
  OPPORTUNITY_STATUSES,
  isOpenOpportunityStatus,
  opportunityKindLabel,
} from "@/lib/opportunity-kinds";

export type ContactOpportunityRow = {
  id: string;
  kind: string;
  label: string;
  status: string;
  direction: string | null;
  dueDate: Date | string | null;
  sourceExcerpt: string | null;
  sourceInteractionId: string | null;
  createdBy: string;
};

const statusLabel = (status: string) => OPPORTUNITY_STATUSES.find((s) => s.value === status)?.label ?? "Open";

function dueLabel(due: Date | string | null) {
  if (!due) return null;
  const d = new Date(due);
  return Number.isNaN(d.getTime()) ? null : formatDay(d);
}

function isoOf(due: Date | string | null) {
  if (!due) return "";
  const d = new Date(due);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

type Draft = {
  id: string | null;
  kind: string;
  label: string;
  dueDateIso: string;
  /** What in your notes it came from, to check against while editing. */
  sourceExcerpt?: string | null;
};

const EMPTY_DRAFT: Draft = { id: null, kind: "referral", label: "", dueDateIso: "" };

export function ContactOpportunitiesSection({
  contactId,
  contactName,
  opportunities,
}: {
  contactId: string;
  contactName: string;
  opportunities: ContactOpportunityRow[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [pending, start] = useTransition();
  const [labelError, setLabelError] = useState<string | null>(null);

  const open = opportunities.filter((o) => isOpenOpportunityStatus(o.status));
  const closed = opportunities.filter((o) => !isOpenOpportunityStatus(o.status));
  const visible = showClosed ? [...open, ...closed] : open;

  function save() {
    if (!draft) return;
    const label = draft.label.trim();
    if (!label) {
      setLabelError("Give the opportunity a short label");
      return;
    }
    start(async () => {
      const res = draft.id
        ? await updateOpportunity(draft.id, {
            kind: draft.kind,
            label,
            dueDateIso: draft.dueDateIso || null,
          })
        : await createOpportunity({
            contactId,
            kind: draft.kind,
            label,
            dueDateIso: draft.dueDateIso || null,
          });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(draft.id ? "Opportunity updated" : "Opportunity added");
      setDraft(null);
      router.refresh();
    });
  }

  /** From the row's menu, so it says what happened and can be taken back. */
  function changeStatus(row: ContactOpportunityRow, status: string) {
    const moveTo = async (next: string) => {
      const res = await setOpportunityStatus(row.id, next);
      if (!res.ok) throw new UserFacingError(res.error);
    };
    start(async () => {
      // No `refresh`: the action revalidates this page, so its response already carries it.
      await runToastAction({
        run: () => moveTo(status),
        success: `Marked as ${statusLabel(status).toLowerCase()}`,
        failure: "Couldn’t change that — try again?",
        undo: () => () => moveTo(row.status),
      });
    });
  }

  /**
   * Optimistic-feeling delete with an Undo toast rather than a confirm dialog. The house
   * pattern (see the note-batch undo in `log-interaction-sheet.tsx`): a second modal to
   * protect a one-line row costs more than the mistake does.
   */
  function remove(row: ContactOpportunityRow) {
    start(async () => {
      const res = await deleteOpportunity(row.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      const deleted = res.opportunity;
      toast.success("Opportunity deleted", {
        action: {
          label: "Undo",
          onClick: () => {
            void restoreOpportunity(deleted).then((restored) => {
              if (!restored.ok) toast.error(restored.error);
              router.refresh();
            });
          },
        },
      });
      router.refresh();
    });
  }

  return (
    <>
      <ProfileSection
        title={open.length === 1 ? "Opportunity" : "Opportunities"}
        action={
          <button type="button" className={PROFILE_ACTION} onClick={() => setDraft({ ...EMPTY_DRAFT })} disabled={pending}>
            Add one <Plus aria-hidden />
          </button>
        }
      >
        {visible.length === 0 ? (
          <p className="max-w-prose text-base text-muted-foreground">
            Nothing tracked yet. Opportunities Orbit finds in your notes land here, or add one by hand.
          </p>
        ) : (
          <ul className={PROFILE_ROWS}>
            {visible.map((o) => {
              const due = dueLabel(o.dueDate);
              const source = o.sourceInteractionId;
              return (
                <li key={o.id} className="flex items-start gap-3 py-3.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-x-6 gap-y-0.5 sm:flex-row sm:items-baseline sm:justify-between">
                    <div className="min-w-0">
                      {source ? (
                        <button
                          type="button"
                          title={o.sourceExcerpt ?? "Show where this came from"}
                          className="type-row cursor-pointer rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                          onClick={() => revealInteraction(source)}
                        >
                          {o.label}
                        </button>
                      ) : (
                        <p className="type-row">{o.label}</p>
                      )}
                      <p className="type-support mt-0.5">
                        {opportunityKindLabel(o.kind)} · {statusLabel(o.status)}
                      </p>
                    </div>
                    {due && <p className="type-support shrink-0">Due {due}</p>}
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          size="icon"
                          variant="ghost"
                          className="-my-1 -mr-1.5 text-muted-foreground"
                          aria-label={`Actions for ${o.label}`}
                          disabled={pending}
                        >
                          <Ellipsis aria-hidden />
                        </Button>
                      }
                    />
                    <DropdownMenuContent align="end" className="w-auto min-w-44">
                      {OPPORTUNITY_STATUSES.filter((s) => s.value !== o.status).map((s) => (
                        <DropdownMenuItem key={s.value} onClick={() => changeStatus(o, s.value)}>
                          Mark as {s.label.toLowerCase()}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onClick={() =>
                          setDraft({
                            id: o.id,
                            kind: o.kind,
                            label: o.label,
                            dueDateIso: isoOf(o.dueDate),
                            sourceExcerpt: o.sourceExcerpt,
                          })
                        }
                      >
                        Edit
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onClick={() => remove(o)}>
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              );
            })}
          </ul>
        )}

        {closed.length > 0 && (
          <button
            type="button"
            className="type-support mt-3 cursor-pointer rounded-md py-1 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={() => setShowClosed((v) => !v)}
          >
            {showClosed ? "Hide closed" : `Show ${closed.length} closed`}
          </button>
        )}
      </ProfileSection>

      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {draft?.id ? "Edit opportunity" : `Add an opportunity for ${contactName}`}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="opportunity-kind">Kind</Label>
              <Select
                value={draft?.kind ?? "referral"}
                onValueChange={(v) => setDraft((d) => (d ? { ...d, kind: String(v) } : d))}
              >
                <SelectTrigger id="opportunity-kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OPPORTUNITY_KINDS.map((k) => (
                    <SelectItem key={k.value} value={k.value}>
                      {k.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Field label="What is it?" required error={labelError}>
              <Input
                value={draft?.label ?? ""}
                placeholder="could forward my resume to the infra team"
                onChange={(e) => {
                  setLabelError(null);
                  setDraft((d) => (d ? { ...d, label: e.target.value } : d));
                }}
              />
            </Field>
            <div className="space-y-1.5">
              <Label htmlFor="opportunity-due">Due (optional)</Label>
              <DatePickerButton
                id="opportunity-due"
                className="w-full justify-start font-normal"
                placeholder="No due date"
                value={draft?.dueDateIso || null}
                onSelect={(ymd) => setDraft((d) => (d ? { ...d, dueDateIso: ymd } : d))}
                onClear={() => setDraft((d) => (d ? { ...d, dueDateIso: "" } : d))}
              />
            </div>
            {draft?.sourceExcerpt && <p className="type-support">From your notes: “{draft.sourceExcerpt}”</p>}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setLabelError(null);
              }}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button onClick={save} disabled={pending}>
              {draft?.id ? "Save" : "Add opportunity"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
