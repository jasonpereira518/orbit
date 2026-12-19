"use server";

import { headers } from "next/headers";
import { parseInput } from "@/lib/action";
import { messageRefusal } from "@/lib/message-refusal";
import { clientIpFrom } from "@/lib/client-ip";
import { contactInboxConfig, submitContactMessageCore } from "@/lib/contact-message-submit";
import { contactMessageInputSchema, type ContactInput, type ContactResult } from "@/lib/contact-message";

/**
 * Whether the contact form can actually deliver. The page hides the form when this is
 * false rather than showing one that always fails.
 */
export async function isContactFormEnabled() {
  return contactInboxConfig() !== null;
}

/**
 * The request-reading half; everything else is in `lib/contact-message-submit.ts`. The shape
 * is checked first, so a malformed post never reaches the per-IP limiter or the mailer.
 */
export async function submitContactMessage(input: ContactInput): Promise<ContactResult> {
  const parsed = parseInput(contactMessageInputSchema, input, "contact.submitContactMessage");
  if (!parsed.ok) return messageRefusal(parsed.error);
  return submitContactMessageCore(parsed.value, { ip: clientIpFrom(await headers()) });
}
