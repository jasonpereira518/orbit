"use client";

import { Check, ChevronDown, ChevronLeft, Clock, ExternalLink, Loader2, Send } from "lucide-react";
import { useState } from "react";
import { ConnectMailboxButton } from "@/components/email/connect-mailbox-button";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatScheduled, schedulePresets } from "@/lib/email/schedule-presets";
import type { SendChoice, SendRow } from "@/lib/email/send-choices";
import type { SendCapability } from "@/lib/email/sender";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { cn } from "@/lib/utils";

const GROUPS = [
  ["orbit", "Orbit sends it. Undo for 10 seconds."],
  ["window", "Opens filled in. You press send."],
] as const satisfies readonly (readonly [SendRow["group"], string])[];

const ROW =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent aria-disabled:opacity-60 aria-disabled:hover:bg-transparent max-sm:min-h-11 [&_svg]:size-3.5 [&_svg]:shrink-0";

/**
 * The email send button, and beside it every way out (`sendRows`). A row is chosen, not sent
 * with: the button then says where the email goes, and pressing it is the only thing that sends.
 * A popover rather than a menu, because the connect buttons in it are not menu items.
 */
export function SendMenu({
  rows,
  choice,
  later,
  capability,
  disabled,
  sending,
  returnTo,
  onSend,
  onChoose,
  onSchedule,
  onPickTime,
}: {
  rows: SendRow[];
  /** The row the button uses; null when none can carry this email. */
  choice: SendRow | null;
  /** The mailbox a later send would leave from; null when there is none. */
  later: SendRow | null;
  capability: SendCapability;
  disabled: boolean;
  sending: boolean;
  returnTo: string;
  onSend: () => void;
  onChoose: (id: SendChoice) => void;
  onSchedule: (at: Date) => void;
  onPickTime: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const now = new Date();
  const presets = schedulePresets(now);
  const close = (then: () => void) => () => {
    setOpen(false);
    then();
  };

  return (
    <div className="flex items-center">
      <Button {...tourAnchor("compose.send")} type="button" onClick={onSend} disabled={disabled || !choice} className="rounded-r-none">
        {sending ? <Loader2 className="animate-spin" aria-hidden /> : choice?.group === "window" ? <ExternalLink aria-hidden /> : <Send aria-hidden />}
        {(choice ?? rows[0])?.label ?? "Send"}
      </Button>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setScheduling(false);
        }}
      >
        <PopoverTrigger
          render={
            <Button
              type="button"
              disabled={sending}
              aria-label="Other ways to send"
              className="rounded-l-none border-l-primary-foreground/25 px-2 max-sm:min-h-11 max-sm:min-w-11"
            >
              <ChevronDown aria-hidden />
            </Button>
          }
        />
        <PopoverContent aria-label="Ways to send" className="w-72 p-1">
          {scheduling && later ? (
            <>
              <button type="button" className={cn(ROW, "text-xs font-medium text-muted-foreground")} onClick={() => setScheduling(false)}>
                <ChevronLeft aria-hidden />
                {later.label} later
              </button>
              {[presets.tomorrowMorning, presets.mondayMorning].map((at) => (
                <button key={at.getTime()} type="button" className={ROW} aria-disabled={disabled} onClick={disabled ? undefined : close(() => onSchedule(at))}>
                  <Clock aria-hidden />
                  Send {formatScheduled(at, now).replace(/^around /, "")}
                </button>
              ))}
              <button type="button" className={cn(ROW, "border-t border-border/60")} onClick={close(onPickTime)}>
                Pick date &amp; time…
              </button>
            </>
          ) : (
            <>
              {GROUPS.map(([group, title]) => {
                const mine = rows.filter((r) => r.group === group);
                return (
                  <div key={group} role="group" aria-label={title} className="pb-1">
                    <p className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground" aria-hidden>
                      {title}
                    </p>
                    {mine.map((row) => (
                      <button
                        key={row.id}
                        type="button"
                        className={ROW}
                        aria-pressed={row.id === choice?.id}
                        aria-disabled={Boolean(row.off)}
                        onClick={row.off ? undefined : close(() => onChoose(row.id))}
                      >
                        <span className="min-w-0 flex-1">
                          {row.label}
                          {row.off && <span className="block text-xs text-muted-foreground">{row.off}</span>}
                        </span>
                        {row.id === choice?.id && <Check aria-hidden />}
                      </button>
                    ))}
                    {!mine.length && !capability.ok && capability.reason !== "cap_reached" && (
                      <div className="px-2 py-1">
                        <ConnectMailboxButton
                          reason={capability.reason}
                          provider={capability.provider}
                          outlookAvailable={capability.outlookAvailable}
                          returnTo={returnTo}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
              {later && (
                <button type="button" className={cn(ROW, "border-t border-border/60")} onClick={() => setScheduling(true)}>
                  <Clock aria-hidden />
                  Send later…
                </button>
              )}
            </>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
