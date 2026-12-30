"use server";

import { parseInput } from "@/lib/action";
import { messageRefusal } from "@/lib/message-refusal";
import { clientIpFrom } from "@/lib/client-ip";
import { cookies, headers } from "next/headers";
import { ATTRIBUTION_COOKIE, parseAttribution } from "@/lib/attribution-parse";
import type { InterestListResult, InterestNameResult } from "@/lib/interest-list";
import {
  joinInterestListInputSchema,
  saveInterestNameInputSchema,
  type InterestListInput,
  type InterestNameInput,
} from "@/lib/interest-list-schema";
import { SHARE_TOKEN_MAX } from "@/lib/interest-list";
import { joinInterestListCore, plausibleTicket, saveInterestListNameCore } from "@/lib/interest-list-join";
import { isBotRequest, recordBotBlocked } from "@/lib/bot-check";
import { recordPassCheck } from "@/lib/interest-list-ticket";
import { reportError } from "@/lib/report-error";
import { recordWaitlistShareCore, waitlistShareInputSchema } from "@/lib/waitlist-share";

/**
 * The request-reading half of the join. Everything that decides what happens lives in
 * `lib/interest-list-join.ts`, which the smoke test drives without a request.
 *
 * The shape is checked before anything else, so a malformed post never reaches BotID, the
 * limiter or the database. The value rules and the honeypot are still the core's.
 */
export async function joinInterestList(
  input: InterestListInput
): Promise<InterestListResult> {
  const parsed = parseInput(joinInterestListInputSchema, input, "interest-list.joinInterestList");
  if (!parsed.ok) return messageRefusal(parsed.error);

  // BotID next. A bot gets what a rate-limited caller gets: a ticket that resolves to nothing.
  if (await isBotRequest()) {
    await recordBotBlocked();
    return { ok: true, ticket: await plausibleTicket(), returning: false };
  }

  const headerList = await headers();
  const ip = clientIpFrom(headerList);

  const cookieStore = await cookies();
  const attribution = parseAttribution(cookieStore.get(ATTRIBUTION_COOKIE)?.value ?? null);

  return joinInterestListCore(parsed.value, { ip, attribution });
}

/** The join's second step: the name for the pass. */
export async function saveInterestListName(
  input: InterestNameInput
): Promise<InterestNameResult> {
  const parsed = parseInput(saveInterestNameInputSchema, input, "interest-list.saveInterestListName");
  if (!parsed.ok) return messageRefusal(parsed.error);
  if (await isBotRequest()) {
    await recordBotBlocked();
    return { ok: true };
  }
  const ip = clientIpFrom(await headers());
  return saveInterestListNameCore(parsed.value, { ip });
}

/**
 * Browser-only pass open. Called when the boarding pass mounts — not when an operator
 * adds someone, and not from email prefetch of `?me=` HTML (no JS → no call).
 */
export async function recordPassCheckAction(shareToken: string): Promise<void> {
  const token = typeof shareToken === "string" ? shareToken.trim() : "";
  if (!token || token.length > SHARE_TOKEN_MAX) return;
  try {
    await recordPassCheck(token);
  } catch (err) {
    reportError(err, { where: "interest.pass.check", level: "warning" });
  }
}

/**
 * A share control was used on the pass (copy, native share sheet, LinkedIn). Callable by any
 * visitor: the share token is the credential and the only thing recorded is the signup id and
 * the channel. Always resolves with nothing, so it cannot be used to probe tokens and a failure
 * is invisible to the person sharing. See `src/lib/waitlist-share.ts`.
 */
export async function recordWaitlistShare(input: {
  shareToken: string;
  channel: string;
}): Promise<void> {
  try {
    // Refused quietly like every other miss here: the caller learns nothing either way.
    const parsed = parseInput(waitlistShareInputSchema, input, "interest-list.recordWaitlistShare");
    if (!parsed.ok) return;
    if (await isBotRequest()) return;
    const ip = clientIpFrom(await headers());
    await recordWaitlistShareCore({ shareToken: parsed.value.shareToken, channel: parsed.value.channel, ip });
  } catch {
    // A share must never fail on account of its own counter.
  }
}
