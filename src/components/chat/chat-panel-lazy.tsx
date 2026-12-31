"use client";

import { ChatPanelSkeleton } from "@/components/loading/page-skeletons";
import type { ChatThreadPage } from "@/actions/chat";
import { lazyModule } from "@/lib/lazy-module";

/**
 * The chat panel's code, apart from the route's: it is the heaviest part of the page and renders
 * only in the browser. Read through `lazyModule`, so once the code is here the panel shows at
 * once instead of ~300 ms after a skeleton (see there).
 */
const chatPanel = lazyModule(() => import("@/components/chat/chat-panel"));

/**
 * Fetch the panel's chunk ahead of a visit (nav hover/focus). The route prefetch does not
 * include it.
 */
export const preloadChatPanel = chatPanel.preload;

// Opened directly on /chat: ask for the code as soon as this file runs, not after the page has
// hydrated. The sidebar imports this file on every page, hence the check.
if (typeof window !== "undefined" && window.location.pathname === "/chat") preloadChatPanel();

export function ChatPanelLazy({
  initialThreads = null,
}: {
  /** The history list's first page, read by the page; see `ChatPanel`. */
  initialThreads?: ChatThreadPage | null;
}) {
  const loaded = chatPanel.useModule();
  // Sized by the page's flex column, matching the real panel. The viewport calc this
  // replaces guessed at the chrome above it, so with the API-key notice showing, the
  // placeholder overflowed exactly like the panel did — and the two disagreed on height,
  // so the card jumped when the chunk landed.
  if (!loaded) return <ChatPanelSkeleton className="min-h-0 w-full flex-1" />;
  return <loaded.ChatPanel initialThreads={initialThreads} />;
}
