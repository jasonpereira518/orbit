"use client";

import { useRouter } from "next/navigation";
import { useGuardedTransition } from "@/lib/single-flight";

import { Sparkles } from "lucide-react";
import { toast } from "@/lib/toast";
import { generateDueFollowUpsAction } from "@/actions/reminders";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/errors";

/** Ask Orbit for follow-ups with people who have none coming up. */
export function useGenerateFollowUps(limit = 8) {
  const router = useRouter();
  const [pending, start] = useGuardedTransition();
  const generate = () =>
    start(async () => {
      try {
        const res = await generateDueFollowUpsAction(limit);
        if (res.created === 0) {
          toast.message("No new follow-ups to generate", {
            description:
              "Everyone eligible already has a follow-up coming up",
          });
        } else {
          toast.success(
            `Added ${res.created} due follow-up${res.created === 1 ? "" : "s"}`
          );
        }
        router.refresh();
      } catch (err) {
        toast.error(
          friendlyError(err, "Couldn’t generate follow-ups — try again?")
        );
      }
    });
  return { pending, generate };
}

export function GenerateFollowUpsButton({
  limit = 8,
  label = "Generate more",
}: {
  limit?: number;
  label?: string;
}) {
  const { pending, generate } = useGenerateFollowUps(limit);

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={pending}
      className="gap-1.5"
      onClick={generate}
    >
      <Sparkles className="h-3.5 w-3.5" />
      {pending ? "Generating…" : label}
    </Button>
  );
}
