/**
 * "Send me this one" on the admin's Emails page. It goes around the engine on purpose: whether
 * an email is switched on, and whether it was sent before, say nothing about a sample, and a
 * sample must not count as an email Orbit sent.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { addressBlocked } from "@/lib/orbit-mail/blocked";
import type { MailId } from "@/lib/orbit-mail/catalogue";
import { mailReplyTo, mailSender, resendDeliver, type MailDeliver } from "@/lib/orbit-mail/resend";
import { sampleMail } from "@/lib/orbit-mail/samples";

/** Sends one sample to the address on the operator's own account. Nobody can name another. */
export async function sendSampleToSelf(
  adminUserId: string,
  id: MailId,
  caseId: string,
  deliver: MailDeliver = resendDeliver
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sample = sampleMail(id, caseId);
  if (!sample) return { ok: false, error: "There’s no sample of that email" };

  const db = await getDb();
  const [account] = await db
    .select({ email: userSettings.email })
    .from(userSettings)
    .where(eq(userSettings.userId, adminUserId));
  const to = account?.email?.trim();
  if (!to) return { ok: false, error: "Your account has no email address to send it to" };
  const blocked = await addressBlocked(to);
  if (blocked) {
    const why = blocked === "bounced" ? "an email to it bounced" : "an email to it was marked as spam";
    return { ok: false, error: `Orbit no longer emails your address: ${why}` };
  }

  const result = await deliver({
    from: mailSender() ?? "",
    replyTo: mailReplyTo(),
    to,
    subject: sample.subject,
    html: sample.html,
    text: sample.text,
    // No one-click header: trying it out would turn off the operator's own emails.
    turnOffUrl: null,
    // New every time, so that pressing twice sends twice.
    key: `orbit-mail/sample/${randomUUID()}`,
  });
  if (result.ok) return { ok: true };
  return {
    ok: false,
    error: result.refused ? `Resend refused it: ${result.error}` : `Resend gave no clear answer, so it may still arrive: ${result.error}`,
  };
}
