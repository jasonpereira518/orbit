/**
 * Who the morning message is for: operators. Every check of that goes through here, so opening it
 * to more people changes this file and nothing else.
 */
import { adminUserIds, isAdminUser } from "@/lib/admin-ids";
import { isLocalhost } from "@/lib/demo-account";

/** The accounts a run may send to. "everyone" only on a local dev server, where everyone is an operator. */
export function morningAudience(): readonly string[] | "everyone" {
  return isLocalhost() ? "everyone" : adminUserIds();
}

export function mayUseMorningMessage(userId: string): boolean {
  return isAdminUser(userId);
}
