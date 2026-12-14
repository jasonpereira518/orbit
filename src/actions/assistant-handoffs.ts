"use server";

/**
 * "Continue in Claude / ChatGPT": store the task and hand back the code the assistant will
 * open. The button builds the link itself (`assistantDeepLink`), so nothing personal ever
 * leaves Orbit in a URL.
 *
 * Every export in this file must be an async function: a single non-async export in a
 * `"use server"` module breaks every export in it, and `tsc` will not tell you.
 */
import { z } from "zod";
import { requireUserId } from "@/lib/auth";
import { actionFailure } from "@/lib/action-failure";
import { parseInput } from "@/lib/action";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import {
  createHandoff,
  HandoffInputSchema,
  HandoffSubjectError,
  type HandoffInput,
} from "@/lib/assistant-handoffs";
import { listAssistantConnections } from "@/lib/assistant-connections";
import { track } from "@/lib/product-events";
import type { AssistantId } from "@/lib/assistant-status";

export type CreateHandoffResult =
  | { ok: true; code: string; connected: boolean }
  | { ok: false; error: string };

export async function createAssistantHandoff(
  input: HandoffInput,
  assistant: AssistantId
): Promise<CreateHandoffResult> {
  try {
    const userId = await requireUserId();
    const which = z.enum(["claude", "chatgpt"]).parse(assistant);
    const parsed = parseInput(HandoffInputSchema, input, "assistant-handoffs.create");
    if (!parsed.ok) return parsed;

    await consumeBucket("handoffCreate", userId, RATE_LIMITS.handoffCreate);
    const [{ code, kind }, connections] = await Promise.all([
      createHandoff(userId, parsed.value, which),
      listAssistantConnections(userId).catch(() => []),
    ]);
    const connected = connections.some((c) => c.client === which);
    try {
      track("assistant_handoff_created", { kind, assistant: which, connected }, { userId, surface: "web" });
    } catch {
      // Telemetry never changes the answer.
    }
    return { ok: true, code, connected };
  } catch (err) {
    if (isRateLimitedError(err)) return { ok: false, error: err.message };
    if (err instanceof HandoffSubjectError) return { ok: false, error: err.message };
    return { ok: false, error: await actionFailure(err, "Couldn’t hand that off", "assistant-handoffs.create") };
  }
}
