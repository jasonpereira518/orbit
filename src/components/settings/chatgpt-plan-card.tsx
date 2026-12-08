"use client";

/**
 * Settings → AI: "Use your ChatGPT plan". Renders nothing until Sign in with ChatGPT is on for
 * this deployment (`ORBIT_SIWC`), so it can ship before OpenAI approves Orbit.
 */
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChatGptMark } from "@/components/settings/provider-marks";
import {
  disconnectChatGptPlan,
  getChatGptPlanStatus,
  setChatGptPlanActive,
  setChatGptPlanFallback,
  startChatGptPlanConnect,
  type ChatGptPlanStatus,
} from "@/actions/chatgpt-plan";
import { toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";

export function ChatGptPlanCard() {
  const [status, setStatus] = useState<ChatGptPlanStatus | null>(null);
  const [pending, start] = useTransition();

  const reload = () => getChatGptPlanStatus().then(setStatus).catch(() => setStatus({ enabled: false }));
  useEffect(() => {
    void reload();
  }, []);

  if (!status?.enabled) return null;

  const run = (fn: () => Promise<{ ok: boolean }>, success?: string) =>
    start(async () => {
      const res = await fn().catch(() => ({ ok: false }));
      if (!res.ok) toast.error(TOAST_COPY.saveFailed);
      else if (success) toast.success(success);
      await reload();
    });

  return (
    <div className="space-y-3 rounded-xl border border-border/70 p-4">
      <div className="flex items-start gap-3">
        <ChatGptMark className="mt-0.5 size-5 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-medium text-ink">Use your ChatGPT plan</p>
          <p className="text-sm text-muted-foreground">
            Run Orbit’s AI on the ChatGPT Plus or Pro plan you already pay for instead of Orbit’s credits. It
            shares your plan’s usage only — not your ChatGPT memory, chats or connectors. For those, connect Orbit
            inside ChatGPT and use “Continue in ChatGPT”. You set how much Orbit may use in ChatGPT.
          </p>
        </div>
      </div>

      {status.connected ? (
        <div className="space-y-3">
          {status.exhaustedUntil ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Your plan has used Orbit’s share for now. Orbit will try it again after{" "}
              {new Date(status.exhaustedUntil).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.
            </p>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={status.active}
              disabled={pending}
              onCheckedChange={(v) =>
                run(
                  () => setChatGptPlanActive(v === true),
                  v === true ? "Orbit’s AI now runs on your ChatGPT plan" : "Back to Orbit’s included AI"
                )
              }
            />
            Run Orbit’s AI on my ChatGPT plan
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={status.fallback}
              disabled={pending || !status.active}
              onCheckedChange={(v) => run(() => setChatGptPlanFallback(v === true))}
            />
            Use credits or my own key when my plan runs out
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => run(disconnectChatGptPlan, "ChatGPT plan disconnected")}
          >
            Disconnect
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await startChatGptPlanConnect({ returnTo: "/settings?integration=ai" });
              if ("url" in res) window.location.assign(res.url);
              else toast.error(res.error);
            })
          }
        >
          <ChatGptMark className="size-3.5" />
          Sign in with ChatGPT
        </Button>
      )}
    </div>
  );
}
