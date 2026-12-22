/**
 * What each row of the composer's send menu can do, and the links for the rows that open a
 * filled-in window. Runs in the browser, so only types come from the sender.
 */
import type { ComposePeople } from "@/lib/compose-text";
import type { MailboxId, SendCapability } from "@/lib/email/sender";
import { buildMailtoUrl, encodeLinkValue } from "@/lib/outreach-channels";

export type SendChoice = "gmail" | "outlook" | "open_gmail" | "open_outlook" | "open_mail";
type WindowChoice = Extract<SendChoice, `open_${string}`>;

/** Measured in Task 1. Outlook's link was not tested, so its row is left out. */
export const WINDOW_SUPPORT: Record<WindowChoice, { works: boolean; cc: boolean; bcc: boolean; maxUrl: number }> = {
  open_gmail: { works: true, cc: true, bcc: true, maxUrl: 7000 },
  open_outlook: { works: false, cc: true, bcc: true, maxUrl: 2000 },
  open_mail: { works: true, cc: true, bcc: true, maxUrl: 2000 },
};

const LABEL: Record<SendChoice, string> = {
  gmail: "Send from Gmail",
  outlook: "Send from Outlook",
  open_gmail: "Open in Gmail",
  open_outlook: "Open in Outlook",
  open_mail: "Open in my mail app",
};

export type SendRow = { id: SendChoice; label: string; group: "orbit" | "window"; off: string | null };

export function sendRows(i: { capability: SendCapability; people: ComposePeople; files: number; replying: boolean }): SendRow[] {
  const capped = !i.capability.ok && i.capability.reason === "cap_reached";
  // A demo workspace always sends through the simulated provider, so its one row is only a label.
  const boxes: MailboxId[] =
    i.capability.ok && i.capability.provider === "demo"
      ? ["gmail"]
      : i.capability.mailboxes.filter((m) => m.canSend).map((m) => m.id);
  const orbit = boxes.map((id): SendRow => ({ id, label: LABEL[id], group: "orbit", off: capped ? "You’ve reached today’s email limit" : null }));
  const windows = (Object.keys(WINDOW_SUPPORT) as WindowChoice[])
    .filter((id) => WINDOW_SUPPORT[id].works)
    .map((id): SendRow => {
      const off =
        i.files > 0 ? "Can’t carry attachments"
        : i.replying ? "Can’t continue a thread"
        : i.people.cc.length > 0 && !WINDOW_SUPPORT[id].cc ? "Can’t carry Cc"
        : i.people.bcc.length > 0 && !WINDOW_SUPPORT[id].bcc ? "Can’t carry Bcc"
        : null;
      return { id, label: LABEL[id], group: "window", off };
    });
  return [...orbit, ...windows];
}

/** The remembered row, else the default mailbox, else the first one that is on. */
export function pickSendChoice(rows: SendRow[], remembered: string | null, defaultMailbox: MailboxId | null): SendRow | null {
  const on = rows.filter((r) => !r.off);
  return on.find((r) => r.id === remembered) ?? on.find((r) => r.id === defaultMailbox) ?? on[0] ?? null;
}

type WindowMessage = ComposePeople & { subject: string; body: string };

function buildLink(choice: WindowChoice, m: WindowMessage): string {
  if (choice === "open_mail") return buildMailtoUrl({ ...m, email: m.to.join(",") });
  const [base, subjectKey] =
    choice === "open_gmail"
      ? ["https://mail.google.com/mail/?view=cm&fs=1&", "su"]
      : ["https://outlook.office.com/mail/deeplink/compose?", "subject"];
  const fields = [
    ["to", m.to.join(",")],
    ["cc", m.cc.join(",")],
    ["bcc", m.bcc.join(",")],
    [subjectKey, m.subject],
    ["body", m.body],
  ];
  return base + fields.filter(([, v]) => v).map(([k, v]) => `${k}=${encodeLinkValue(v)}`).join("&");
}

/** `copyBody` means the message is too long for the link: copy it, and open the link without it. */
export function windowLink(choice: WindowChoice, m: WindowMessage): { url: string; copyBody: boolean } {
  const url = buildLink(choice, m);
  if (url.length <= WINDOW_SUPPORT[choice].maxUrl) return { url, copyBody: false };
  return { url: buildLink(choice, { ...m, body: "" }), copyBody: true };
}

export const SEND_CHOICE_KEY = "orbit:send-choice";
