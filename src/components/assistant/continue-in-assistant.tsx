"use client";

/**
 * "Continue in Claude / ChatGPT": hand what the person is looking at to the assistant they
 * already pay for. It runs there on their plan, with their memory and their other connectors
 * (email, calendar, web search), reads Orbit through the connector and writes back the same
 * way — drafts land as approval cards here.
 *
 * The click stores the task (`createAssistantHandoff`) and opens the assistant with one fixed
 * sentence and a code. The same sentence goes to the clipboard, because neither assistant
 * documents its prefill parameter.
 *
 * The tab is opened BEFORE the server round trip, synchronously in the click: a browser only
 * lets a page open a window while it is handling the click, and Safari counts an `await` as
 * the end of it.
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChatGptMark, ClaudeMark } from "@/components/settings/provider-marks";
import { createAssistantHandoff } from "@/actions/assistant-handoffs";
import { getAssistantConnections, type AssistantConnectionSummary } from "@/actions/assistants";
import {
  ASSISTANT_LABELS,
  assistantDeepLink,
  handoffInstruction,
  type AssistantId,
} from "@/lib/assistant-status";
import type { HandoffInput } from "@/lib/assistant-handoffs";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const MARKS: Record<AssistantId, (props: { className?: string }) => React.ReactElement> = {
  claude: ClaudeMark,
  chatgpt: ChatGptMark,
};

const PREFERRED_KEY = "orbit:handoff-assistant:v1";
const SETTINGS_HREF = "/settings?integration=assistants";

/** One fetch per page load, shared by every button on the page. */
let connectionsPromise: Promise<AssistantConnectionSummary[]> | null = null;
function loadConnections() {
  connectionsPromise ??= getAssistantConnections().catch(() => {
    connectionsPromise = null;
    return [];
  });
  return connectionsPromise;
}

function readPreferred(connections: AssistantConnectionSummary[] | null): AssistantId {
  try {
    const stored = window.localStorage.getItem(PREFERRED_KEY);
    if (stored === "claude" || stored === "chatgpt") return stored;
  } catch {
    // Private mode: fall through.
  }
  // Nothing chosen yet: whichever one they actually connected, Claude if both or neither.
  const connected = connections?.find((c) => c.client === "claude" || c.client === "chatgpt");
  return connected?.client === "chatgpt" ? "chatgpt" : "claude";
}

export function ContinueInAssistant({
  input,
  size = "sm",
  variant = "outline",
  className,
  compact = false,
}: {
  /** What to hand off. A function when it is only known at click time; null to do nothing. */
  input: HandoffInput | (() => HandoffInput | null);
  size?: "xs" | "sm" | "default";
  variant?: "outline" | "ghost" | "secondary";
  className?: string;
  /** "Claude" instead of "Continue in Claude", for tight button rows. */
  compact?: boolean;
}) {
  const router = useRouter();
  const [connections, setConnections] = useState<AssistantConnectionSummary[] | null>(null);
  const [assistant, setAssistant] = useState<AssistantId>("claude");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void loadConnections().then((rows) => {
      if (!live) return;
      setConnections(rows);
      setAssistant(readPreferred(rows));
    });
    return () => {
      live = false;
    };
  }, []);

  const choose = (next: AssistantId) => {
    setAssistant(next);
    try {
      window.localStorage.setItem(PREFERRED_KEY, next);
    } catch {
      // Not remembered; still works.
    }
  };

  const label = ASSISTANT_LABELS[assistant];
  const Mark = MARKS[assistant];
  const connected = connections?.some((c) => c.client === assistant) ?? false;

  async function go(target: AssistantId) {
    const payload = typeof input === "function" ? input() : input;
    if (!payload || busy) return;
    const name = ASSISTANT_LABELS[target];

    // Known not to be connected: the assistant would have no way to open the code.
    if (connections && !connections.some((c) => c.client === target)) {
      toast.info(`Connect ${name} to Orbit first — it takes a minute, and then this button hands tasks straight to it`, {
        action: { label: `Connect ${name}`, onClick: () => router.push(SETTINGS_HREF) },
      });
      return;
    }

    // Synchronously, inside the click — see the file comment.
    const tab = window.open("about:blank", "_blank");
    setBusy(true);
    try {
      const res = await createAssistantHandoff(payload, target);
      if (!res.ok) {
        tab?.close();
        toast.error(res.error);
        return;
      }
      const text = handoffInstruction(res.code);
      const url = assistantDeepLink(target, text);
      let copied = false;
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        // Clipboard needs focus; the link usually prefills anyway.
      }
      if (tab) {
        tab.opener = null;
        tab.location.replace(url);
      }
      if (!tab) {
        toast.info(copied ? `Your browser blocked the new tab — the task is on your clipboard to paste into ${name}` : "Your browser blocked the new tab", {
          action: { label: `Open ${name}`, onClick: () => window.open(url, "_blank", "noopener") },
          keep: true,
        });
      } else if (target === "chatgpt") {
        toast.success(
          copied
            ? "Opened ChatGPT — if the box is empty, paste; it’s on your clipboard. Turn Orbit on from the + menu if it’s off"
            : "Opened ChatGPT — turn Orbit on from the + menu if it’s off"
        );
      } else {
        toast.success(copied ? `Opened ${name} — if the box is empty, paste; it’s on your clipboard` : `Opened ${name}`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={cn("inline-flex items-center", className)} data-slot="button-group">
      <Button
        type="button"
        size={size}
        variant={variant}
        onClick={() => void go(assistant)}
        disabled={busy}
        className="rounded-r-none"
        title={
          connections && !connected
            ? `Connect ${label} to Orbit to hand tasks to it`
            : `Hand this to ${label}, with its memory and your other connectors`
        }
      >
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Mark className="size-3.5" />}
        {compact ? label : `Continue in ${label}`}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              size={size === "default" ? "icon" : size === "sm" ? "icon-sm" : "icon-xs"}
              variant={variant}
              className="-ml-px rounded-l-none"
              aria-label="Choose an assistant"
              disabled={busy}
            >
              <ChevronDown aria-hidden />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>Continue in</DropdownMenuLabel>
          {(Object.keys(ASSISTANT_LABELS) as AssistantId[]).map((id) => {
            const ItemMark = MARKS[id];
            const isConnected = connections?.some((c) => c.client === id) ?? false;
            return (
              <DropdownMenuItem
                key={id}
                onClick={() => {
                  choose(id);
                  void go(id);
                }}
              >
                <ItemMark className="size-3.5" />
                {ASSISTANT_LABELS[id]}
                {connections && !isConnected ? (
                  <span className="ml-auto pl-3 text-xs text-muted-foreground">Not connected</span>
                ) : null}
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuItem onClick={() => router.push(SETTINGS_HREF)}>
            <span className="text-muted-foreground">Connect an assistant…</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
