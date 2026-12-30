"use client";

import { useState, useTransition } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ListSkeleton } from "@/components/ui/list-skeleton";
import { Bot, Check, Copy, Download } from "lucide-react";
import { toast } from "@/lib/toast";
import { friendlyError } from "@/lib/errors";
import { copyText } from "@/lib/clipboard";
import { generateLinkedInBrowserUsePromptAction } from "@/actions/outreach";
import type { BrowserUseTaskConfig } from "@/lib/browser-use";
import { LINKEDIN_NOTE_MAX } from "@/lib/message-format";

export function LinkedInBrowserUseDialog({
  campaignId,
  selectedProspectIds,
  disabled,
}: {
  campaignId: string;
  selectedProspectIds: string[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [taskConfig, setTaskConfig] = useState<BrowserUseTaskConfig | null>(null);
  const [copied, setCopied] = useState(false);

  async function handleOpen() {
    if (!selectedProspectIds.length) {
      toast.error("Select at least one prospect to connect on LinkedIn");
      return;
    }
    setOpen(true);
    start(async () => {
      try {
        const config = await generateLinkedInBrowserUsePromptAction({
          campaignId,
          prospectIds: selectedProspectIds,
        });
        setTaskConfig(config);
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t write the LinkedIn prompt"));
        setOpen(false);
      }
    });
  }

  async function handleCopyPrompt() {
    if (!taskConfig) return;
    const ok = await copyText(taskConfig.promptMarkdown);
    if (ok) {
      setCopied(true);
      toast.success("Prompt copied");
      setTimeout(() => setCopied(false), 2500);
    }
  }

  function handleDownloadJson() {
    if (!taskConfig) return;
    const blob = new Blob([JSON.stringify(taskConfig, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `browser-use-linkedin-task-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Task file downloaded");
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || selectedProspectIds.length === 0}
        onClick={handleOpen}
      >
        <Bot className="text-primary" aria-hidden />
        Connect on LinkedIn
        {selectedProspectIds.length > 0 && (
          <span className="ml-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-3xs font-semibold text-primary">
            {selectedProspectIds.length}
          </span>
        )}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Connect on LinkedIn</DialogTitle>
            <DialogDescription>
              A prompt for your own Browser Use agent. It visits each profile, skips anyone you’re already
              connected to, adds the note below, and waits 6–12 seconds between invitations. Orbit doesn’t
              send these itself.
            </DialogDescription>
          </DialogHeader>

          {pending || !taskConfig ? (
            <ListSkeleton rows={6} label="Writing the notes" />
          ) : (
            <div className="space-y-5">
              {/* Target Preview */}
              <div className="space-y-2">
                <div className="eyebrow text-muted-foreground">
                  Prospects and their notes
                </div>
                <div className="max-h-48 overflow-y-auto space-y-2 rounded-xl border border-border/70 p-3 bg-card">
                  {taskConfig.targets.map((target, idx) => (
                    <div
                      key={target.prospectId}
                      className="rounded-lg border border-border/50 bg-background p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-ink">
                          {idx + 1}. {target.fullName}
                          {(target.title || target.company) && (
                            <span className="text-muted-foreground">
                              {" "}
                              — {[target.title, target.company].filter(Boolean).join(" at ")}
                            </span>
                          )}
                        </span>
                        <span className="text-3xs text-muted-foreground">
                          {Array.from(target.personalizedNote).length}/{LINKEDIN_NOTE_MAX} chars
                        </span>
                      </div>
                      <p className="mt-1 text-muted-foreground italic line-clamp-2">
                        &quot;{target.personalizedNote}&quot;
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Prefilled Prompt Code Block */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="eyebrow text-muted-foreground">
                    Prompt
                  </div>
                </div>

                <div className="relative rounded-xl border border-border/80 bg-muted/40 p-3 font-mono text-xs max-h-48 overflow-y-auto">
                  <pre className="text-ink whitespace-pre-wrap">{taskConfig.promptMarkdown}</pre>
                </div>
              </div>

            </div>
          )}

          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button variant="outline" onClick={handleDownloadJson} disabled={pending || !taskConfig}>
              <Download aria-hidden />
              Download JSON
            </Button>
            <Button onClick={handleCopyPrompt} disabled={pending || !taskConfig}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? "Copied" : "Copy prompt"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
