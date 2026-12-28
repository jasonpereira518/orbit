import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { listChatThreads } from "@/actions/chat";
import { getSettings } from "@/actions/settings";
import { AiKeyNotice } from "@/components/ai-key-notice";
import { ChatPanelLazy } from "@/components/chat/chat-panel-lazy";
import { RenderStamp } from "@/components/layout/render-stamp";
import { PageHeader } from "@/components/layout/page-header";
import { CHAT_PAGE_FRAME } from "@/lib/chat-rail-pref";

export const metadata = { title: "Chat" };

/** Ask/chat server actions call AI providers — allow longer serverless runs. */
export const maxDuration = 60;

export default async function ChatPage() {
  const gate = await pageVisibilityGate("page.chat");
  if (gate) return gate;

  // AI runs on the user's own key, or on Orbit's for Lifetime: when neither applies, say so
  // here, before the first question fails, rather than in a toast after it.
  //
  // The history list is read here too, beside the settings rather than after them, so the
  // rail paints with it instead of fetching once the panel mounts. The same action the panel
  // calls, so the same rows; a failure hands the panel `null`, and it reads the list itself.
  const [settings, initialThreads] = await Promise.all([
    getSettings(),
    listChatThreads().catch(() => null),
  ]);

  return (
    /**
     * Height lives here, not on the panel.
     *
     * `(app)/template.tsx` wraps every route in a bare `<div>` for the view transition,
     * which is display:block — so the shell's bounded flex column stops there and neither
     * `flex-1` nor `h-full` reaches a page. That break is why this surface (and /graph)
     * size themselves off the viewport at all.
     *
     * Pinning the height on THIS container rather than the card is what fixes the
     * API-key notice: the notice is a sibling in this flex column, so it takes its share
     * and the card absorbs the rest, instead of the card assuming a fixed amount of
     * chrome above it and running off the bottom of the screen.
     */
    <div className={CHAT_PAGE_FRAME}>
      <RenderStamp />
      <PageHeader
        className="shrink-0 max-md:px-4"
        title={<span className="block tracking-[-0.013em] sm:text-4xl/11">Chat with your network</span>}
      >
        {/* Hidden on phones: every line here comes out of the message area. */}
        <p className="mt-1 hidden text-muted-foreground sm:block">
          Ask who can help, who to follow up with, or who knows what.
        </p>
      </PageHeader>
      {!settings.hasApiKey && (
        <div className="shrink-0 max-md:px-4">
          <AiKeyNotice feature="chat" reason={settings.ai.reason} compact />
        </div>
      )}
      <ChatPanelLazy initialThreads={initialThreads} />
    </div>
  );
}
