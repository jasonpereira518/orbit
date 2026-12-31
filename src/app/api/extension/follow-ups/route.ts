import type {
  FollowUpRequest,
  FollowUpResponse,
} from "@/lib/extension/contract";
import { followUpRequestSchema } from "@/lib/extension/contract.schema";
import { extensionRoute, preflight } from "@/lib/extension/http";
import { scheduleContactFollowUp } from "@/lib/extension/follow-ups";
import { requirePlanForSurface } from "@/lib/surface-visibility";

export const dynamic = "force-dynamic";

/** Schedule, snooze, or clear a contact's follow-up. */
export const POST = extensionRoute<FollowUpRequest, FollowUpResponse>({
  schema: followUpRequestSchema,
  shown: "Couldn't schedule that",
  action: "schedule_follow_up",
  handler: async ({ userId, input }) => {
    // The Reminders page's tier lock, as its own schedule action applies it.
    await requirePlanForSurface(userId, "page.reminders");
    const { contactId, reminderId, title, ...followUp } = input;
    const result = await scheduleContactFollowUp(userId, {
      contactId,
      reminderId,
      title,
      followUp,
    });
    return {
      contactId: result.contactId,
      nextFollowUpAt: result.nextFollowUpAt?.toISOString() ?? null,
      reminderId: result.reminderId,
    };
  },
});

export const OPTIONS = preflight;
