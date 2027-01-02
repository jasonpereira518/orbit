import type { ReminderActionRequest, ReminderActionResponse } from "@/lib/extension/contract";
import { reminderActionRequestSchema } from "@/lib/extension/contract.schema";
import { ExtensionRouteError, extensionRoute, preflight } from "@/lib/extension/http";
import { completeReminder, reopenReminder } from "@/lib/reminders";
import { requirePlanForSurface } from "@/lib/surface-visibility";

export const dynamic = "force-dynamic";

/** Mark a reminder done, or take that back. */
export const POST = extensionRoute<ReminderActionRequest, ReminderActionResponse>({
  schema: reminderActionRequestSchema,
  action: "complete_reminder",
  handler: async ({ userId, input }) => {
    // The Reminders page's tier lock, as the follow-ups route applies it.
    await requirePlanForSurface(userId, "page.reminders");

    if (input.action === "reopen") {
      const { restored } = await reopenReminder(userId, input.completion);
      return { reminderId: input.completion.reminderId, completion: null, restored };
    }

    const completion = await completeReminder(userId, input.reminderId, { via: "extension" });
    // The same words for a missing one and someone else's, so neither is confirmed.
    if (!completion) throw new ExtensionRouteError("not_found", "Reminder not found.");
    return {
      reminderId: input.reminderId,
      // Only a pending one has a Done to take back: it may have been finished elsewhere already.
      completion: completion.previousStatus === "pending" ? completion : null,
      restored: false,
    };
  },
});

export const OPTIONS = preflight;
