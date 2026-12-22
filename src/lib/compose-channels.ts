/**
 * Which of the composer's tabs are offered, which one opens, and how the drafter hears the
 * "What's this about?" line. Pure: the window is a client component.
 */
import { COMPOSE_CHANNELS, type ComposeChannel, type ComposePeople } from "@/lib/compose-text";
import { channelFromWords, LINKEDIN_DM_MAX, SMS_MAX } from "@/lib/message-format";

/** What we have saved for reaching the person, per tab. */
export type ChannelDetails = Record<ComposeChannel, boolean>;

export const CHANNEL_LIMIT: Record<ComposeChannel, number | null> = {
  email: null,
  linkedin: LINKEDIN_DM_MAX,
  sms: SMS_MAX,
};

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
  words,
  lastUsed,
  has,
}: {
  asked?: ComposeChannel | null;
  unsent?: ComposeChannel | null;
  words: Array<string | null | undefined>;
  lastUsed: ComposeChannel | null;
  /** Null when nobody saved is picked. */
  has: ChannelDetails | null;
}): ComposeChannel {
  return asked ?? unsent ?? channelFromWords(words) ?? lastUsed ?? COMPOSE_CHANNELS.find((c) => has?.[c]) ?? "email";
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

/** Who wrote the "What's this about?" line decides how the drafter hears it. */
export type About = { text: string; by: "opener" | "orbit" | "you" };

/** Orbit's own pick is not sent back, so it is free to pick again. */
export function aboutPayload({ text, by }: About): { about?: string; purpose?: string } {
  const line = text.trim();
  if (!line || by === "orbit") return {};
  return by === "you" ? { purpose: line } : { about: line };
}
