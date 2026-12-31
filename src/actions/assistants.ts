"use server";

/**
 * The assistants this account has signed in to Orbit with, for Settings.
 *
 * Every export in this file must be an async function: a single non-async export in a
 * `"use server"` module breaks every export in it, and `tsc` will not tell you.
 */
import { requireUserId } from "@/lib/auth";
import { listAssistantConnections, type AssistantConnection } from "@/lib/assistants/connections";

export async function getAssistantConnections(): Promise<AssistantConnection[]> {
  return listAssistantConnections(await requireUserId());
}
