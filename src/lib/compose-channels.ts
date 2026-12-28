/**
 * Which of the composer's tabs are offered, which one opens, and how the drafter hears the
 * "What's this about?" line. Pure: the window is a client component.
 */
import { COMPOSE_CHANNELS, type ComposeChannel, type ComposePeople } from "@/lib/compose-text";
import { LINKEDIN_DM_MAX, LINKEDIN_NOTE_MAX, SMS_MAX } from "@/lib/message-format";

/** What we have saved for reaching the person, per tab. */
export type ChannelDetails = Record<ComposeChannel, boolean>;

export const CHANNEL_LABEL: Record<ComposeChannel, string> = { email: "Email", linkedin: "LinkedIn", sms: "Text" };

const CHANNEL_LIMIT: Record<ComposeChannel, number | null> = {
  email: null,
  linkedin: LINKEDIN_DM_MAX,
  sms: SMS_MAX,
};

/** The most characters a message on this tab should have. `note`: its LinkedIn text is a connection note. */
export function channelLimit(channel: ComposeChannel, note?: boolean): number | null {
  return note && channel === "linkedin" ? LINKEDIN_NOTE_MAX : CHANNEL_LIMIT[channel];
}

/** LinkedIn and Text go to one saved person, so anyone else on the message leaves email only. */
export function channelsFor({
  personId,
  personEmails,
  people,
}: {
  personId: string | null;
  /** Lowercased. */
  personEmails: string[];
  people: ComposePeople;
}): ComposeChannel[] {
  const theirs = [...people.to, ...people.cc, ...people.bcc].every((a) => personEmails.includes(a.trim().toLowerCase()));
  return personId && theirs ? [...COMPOSE_CHANNELS] : ["email"];
}

export function openingChannel({
  asked,
  unsent,
  lastUsed,
  has,
}: {
  asked?: ComposeChannel | null;
  unsent?: ComposeChannel | null;
  lastUsed: ComposeChannel | null;
  /** Null when nobody saved is picked. */
  has: ChannelDetails | null;
}): ComposeChannel {
  return asked ?? unsent ?? lastUsed ?? COMPOSE_CHANNELS.find((c) => has?.[c]) ?? "email";
}

/** Whatever tab was asked for or left open, only an offered one can show. */
export function offeredChannel(channel: ComposeChannel, offered: ComposeChannel[]): ComposeChannel {
  return offered.includes(channel) ? channel : "email";
}

const MISSING: Record<ComposeChannel, string> = {
  email: "No email address saved",
  linkedin: "No LinkedIn profile saved",
  sms: "No phone number saved",
};

export function missingDetail(channel: ComposeChannel, has: ChannelDetails): string | null {
  return has[channel] ? null : MISSING[channel];
}

/** Whether an email to `to` goes to the person: what the server checks before it closes their reminders. */
export function reaches(personEmails: string[], to: string[]): boolean {
  return to.some((a) => personEmails.includes(a.trim().toLowerCase()));
}

/** A saved person with no address, saved or typed: their email can only be copied. Null when nobody saved is picked. */
export function onlyCopies({ personEmails, to }: { personEmails: string[] | null; to: string[] }): boolean {
  return personEmails?.length === 0 && !to.length;
}

/** "Mark as sent" logs on the person, so an email that went to someone else must not ask. */
export function asksIfSent({
  channel,
  personEmails,
  to,
}: {
  channel: ComposeChannel;
  personEmails: string[] | null;
  to: string[];
}): boolean {
  if (!personEmails) return false;
  return channel !== "email" || !personEmails.length || reaches(personEmails, to);
}

/** Who wrote the "What's this about?" line decides how the drafter hears it. */
export type About = { text: string; by: "opener" | "orbit" | "you" };

/** Orbit's own pick is not sent back, so it is free to pick again. */
export function aboutPayload({ text, by }: About): { about?: string; purpose?: string } {
  const line = text.trim();
  if (!line || by === "orbit") return {};
  return by === "you" ? { purpose: line } : { about: line };
}
