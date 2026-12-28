import type { DeepChoice } from "@/lib/chat-deep-decision";
import { parseWebChoice, type WebChoice } from "@/lib/chat-web-decision";

/**
 * The composer's two switches, remembered per browser like the history rail (`chat-rail-pref`):
 * Deep research (a thorough answer that may take minutes) and web search. Both are auto / on /
 * off, and auto is the absence of a stored choice.
 *
 * Deep is one choice for the whole browser (`@/lib/chat-deep-decision`): it is about what the
 * person is willing to spend. Web search is a choice per chat (`@/lib/chat-web-decision`); its
 * old browser-wide key (`orbit:chat-web`) is ignored.
 */
const DEEP_KEY = "orbit:chat-deep";
const WEB_BY_CHAT_KEY = "orbit:chat-web-by-chat";
/** Enough for a long history; the oldest choices fall off first. */
const WEB_BY_CHAT_MAX = 200;

/** Deep was on or not: a stored "1" is still on, and "0" (switched back to the default) is auto. */
export function readChatDeep(): DeepChoice {
  if (typeof window === "undefined") return "auto";
  try {
    const stored = window.localStorage.getItem(DEEP_KEY);
    return stored === "1" ? "on" : parseWebChoice(stored);
  } catch {
    return "auto";
  }
}

export function writeChatDeep(choice: DeepChoice) {
  try {
    if (choice === "auto") window.localStorage.removeItem(DEEP_KEY);
    else window.localStorage.setItem(DEEP_KEY, choice);
  } catch {
    // Private mode or blocked storage: the switch still works, it just is not remembered.
  }
}

function readWebMap(): Record<string, WebChoice> {
  if (typeof window === "undefined") return {};
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(WEB_BY_CHAT_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, WebChoice>) : {};
  } catch {
    return {};
  }
}

/** This chat's web choice: what the person set, else auto. */
export function readChatWebChoice(threadId: string | null): WebChoice {
  return threadId ? parseWebChoice(readWebMap()[threadId]) : "auto";
}

/** Remember a chat's choice. Auto is the absence of one, so it removes the entry. */
export function writeChatWebChoice(threadId: string | null, choice: WebChoice) {
  if (!threadId) return;
  try {
    const map = readWebMap();
    delete map[threadId];
    if (choice !== "auto") map[threadId] = choice;
    const keep = Object.entries(map).slice(-WEB_BY_CHAT_MAX);
    window.localStorage.setItem(WEB_BY_CHAT_KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch {
    // Private mode or blocked storage: the choice still works, it just is not remembered.
  }
}
