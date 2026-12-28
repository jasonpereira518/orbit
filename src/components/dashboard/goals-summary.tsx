"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { IntentLink } from "@/components/ui/intent-link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import { toast } from "@/lib/toast";
import { addGoal } from "@/actions/goals";
import type { UserGoal } from "@/db/schema";
import { DashCard } from "@/components/dashboard/section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PRESS, ROW_HOVER_INSET } from "@/lib/interaction";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { firstNameOf } from "@/lib/names/parse";

const SHOWN = 5;

type GoalAlignedContact = {
  id: string;
  fullName: string;
  preferredName?: string | null;
  company?: string | null;
  title?: string | null;
  /** The client-safe avatar URL the dashboard bundle already hydrates (never the stored base64). */
  profileImageUrl?: string | null;
  goalRelevance: number;
  reason: "target_company" | "goal";
  companyName: string | null;
};

export function GoalsSummary({
  goals,
  goalAlignedContacts,
}: {
  goals: UserGoal[];
  goalAlignedContacts: GoalAlignedContact[];
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [pending, start] = useGuardedTransition();

  const add = () =>
    start(async () => {
      try {
        const res = await addGoal(text.trim());
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        setText("");
        toast.success("Goal added");
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t add that goal — try again?"));
      }
    });

  return (
    <DashCard className="@container/goals py-1.5 sm:py-2.5">
      <div className={cn("grid", goalAlignedContacts.length > 0 && "@3xl/goals:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] @3xl/goals:gap-8")}>
        <div className="min-w-0 divide-y divide-border/70">
          {goals.length > 0 ? (
            <ul className="divide-y divide-border/70">
              {goals.slice(0, SHOWN).map((g) => (
                <li key={g.id} className="py-3.5">
                  <span className="type-row block break-words">{g.text}</span>
                  {g.progress && <span className="type-support line-clamp-1">{g.progress}</span>}
                </li>
              ))}
              {goals.length > SHOWN && <li className="type-support py-3">{goals.length - SHOWN} more in Settings</li>}
            </ul>
          ) : (
            <p className="type-support py-3.5">Add a goal and Orbit will point out the people who can help with it.</p>
          )}
          <form
            className="flex max-w-md gap-2 py-3.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) add();
            }}
          >
            <Input
              {...tourAnchor("dashboard.goal")}
              placeholder="Add a goal…"
              aria-label="New goal"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={200}
              disabled={pending}
              className="flex-1"
            />
            <Button type="submit" variant="outline" disabled={pending || !text.trim()}>
              Add
            </Button>
          </form>
        </div>
        {goalAlignedContacts.length > 0 && (
          <div className="flex flex-col gap-2.5 border-t border-border/70 py-3.5 @3xl/goals:border-t-0 @3xl/goals:border-l @3xl/goals:pl-8">
            <h3 className="type-support">People who can help with these</h3>
            <ul className="-mx-1.5 grid max-w-sm grid-cols-5">
              {goalAlignedContacts.map((c) => {
                const name = c.preferredName || c.fullName;
                const why =
                  c.reason === "target_company" && c.companyName
                    ? `works at ${c.companyName}, one of your targets`
                    : `${Math.round(c.goalRelevance * 100)}% match with your goals`;
                return (
                  <li key={c.id}>
                    <IntentLink
                      href={`/contacts/${c.id}#follow-up`}
                      title={`${name}: ${why}`}
                      aria-label={`${name}, ${why}`}
                      className={cn("flex flex-col items-center gap-1 px-1 py-1.5", ROW_HOVER_INSET, PRESS)}
                    >
                      <ContactAvatar contactId={c.id} fullName={name} profileImageUrl={c.profileImageUrl} className="size-11" />
                      <span className="max-w-full truncate text-xs">{firstNameOf(name)}</span>
                    </IntentLink>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </DashCard>
  );
}
