"use server";

import { parseInput } from "@/lib/action";
import { requireUserId } from "@/lib/auth";
import { deleteAccountInputSchema, deleteOwnAccount } from "@/lib/account-deletion";
import { ACCOUNT_DELETE_CONFIRMATION } from "@/lib/account-deletion-shared";
import { asActionResult, UserFacingError, type ActionResult } from "@/lib/errors";

/**
 * Deletes the signed-in account. The typed confirmation is re-checked here because an
 * action is reachable by direct POST, not only through the dialog; the shape is checked
 * before that, so a malformed post is refused rather than thrown on.
 */
export async function deleteMyAccount(input: {
  confirmation: string;
}): Promise<ActionResult<{ redirectTo: "/" }>> {
  return asActionResult(async () => {
    const parsed = parseInput(deleteAccountInputSchema, input, "account.deleteMyAccount");
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    const userId = await requireUserId();
    if (parsed.value.confirmation.trim().toLowerCase() !== ACCOUNT_DELETE_CONFIRMATION) {
      throw new UserFacingError(`Type ${ACCOUNT_DELETE_CONFIRMATION} to confirm`);
    }
    await deleteOwnAccount(userId);
    return { redirectTo: "/" as const };
  });
}
