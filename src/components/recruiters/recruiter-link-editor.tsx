"use client";

import { useRouter } from "next/navigation";
import { SimpleSelect } from "@/components/ui/select";
import { useState } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import { setLinkShared, updateMyLink } from "@/actions/recruiters";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "@/lib/toast";
import type { RecruiterLinkStatus } from "@/db/schema";
import { friendlyError } from "@/lib/errors";

const STATUSES: RecruiterLinkStatus[] = [
  "planned",
  "contacted",
  "active",
  "archived",
];

export function RecruiterLinkEditor({
  recruiterId,
  status,
  notes,
  personalRating,
  sharedToPool,
  sharingEnabled,
}: {
  recruiterId: string;
  status: RecruiterLinkStatus;
  notes: string | null;
  personalRating: number | null;
  sharedToPool: boolean;
  /** Global opt-in. When false the per-link control is inert and stays hidden. */
  sharingEnabled: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useGuardedTransition();
  const [shared, setShared] = useState(sharedToPool);
  const [form, setForm] = useState({
    status,
    notes: notes || "",
    personalRating: personalRating ? String(personalRating) : "",
  });

  return (
    <div className="space-y-4 rounded-2xl border border-border/70 bg-card p-5">
      <h2 className="font-[family-name:var(--font-display)] text-lg text-ink">
        Your relationship
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="link-status">Status</Label>
          <SimpleSelect
            id="link-status"
            value={form.status}
            onValueChange={(v) => setForm((f) => ({ ...f, status: v as RecruiterLinkStatus }))}
            options={STATUSES.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1) }))}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="link-rating">Your rating</Label>
          <SimpleSelect
            id="link-rating"
            value={form.personalRating}
            onValueChange={(v) => setForm((f) => ({ ...f, personalRating: v }))}
            placeholder="No rating"
            options={[{ value: "", label: "No rating" }, ...["1", "2", "3", "4", "5"].map((n) => ({ value: n, label: n }))]}
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="link-notes">Private notes</Label>
          <Textarea
            id="link-notes"
            rows={3}
            value={form.notes}
            onChange={(e) =>
              setForm((f) => ({ ...f, notes: e.target.value }))
            }
          />
        </div>
      </div>
      {sharingEnabled && (
        <label className="flex items-start gap-3 rounded-xl bg-muted/40 p-4 text-sm">
          <Checkbox
            checked={!shared}
            disabled={pending}
            onCheckedChange={(v) => {
              const next = !Boolean(v);
              const previous = shared;
              setShared(next);
              start(async () => {
                try {
                  await setLinkShared(recruiterId, next);
                  toast.success(
                    next
                      ? "Shared with the pool"
                      : "Kept out of the pool"
                  );
                  router.refresh();
                } catch (err) {
                  setShared(previous);
                  toast.error(
                    friendlyError(err, "That didn’t update — try again?")
                  );
                }
              });
            }}
          />
          <span>
            <span className="font-medium text-foreground">
              Keep this recruiter out of the shared pool
            </span>
            <span className="mt-1 block text-muted-foreground">
              Your list is shared, but this one stays visible only to you — along
              with your rating of them.
            </span>
          </span>
        </label>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          disabled={pending}
          onClick={() =>
            start(async () => {
              try {
                await updateMyLink(recruiterId, {
                  status: form.status,
                  notes: form.notes,
                  personalRating: form.personalRating
                    ? Number(form.personalRating)
                    : null,
                });
                toast.success("Recruiter updated");
                router.refresh();
              } catch (err) {
                toast.error(
                  friendlyError(err, "That didn’t update — try again?")
                );
              }
            })
          }
        >
          Save
        </Button>
      </div>
    </div>
  );
}
