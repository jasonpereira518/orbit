"use client";

import { useState } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import {
  Briefcase,
  Copy,
  ExternalLink,
  GraduationCap,
  Send,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { copyText } from "@/lib/clipboard";
import { markMessageAction, sendOutreachMessageAction, updateOutreachMessage } from "@/actions/outreach";
import { channelLabel } from "@/lib/outreach-channels";
import type { ProspectRow } from "@/components/outreach/prospect-table";
import { friendlyError } from "@/lib/errors";
import { ContactAvatar } from "@/components/contacts/contact-avatar";

export function DraftPreviewDialog({
  open,
  onOpenChange,
  campaignId: _campaignId,
  prospect,
  onUpdated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  prospect: ProspectRow;
  onUpdated?: () => void;
}) {
  const [pending, start] = useGuardedTransition();
  const [isEditing, setIsEditing] = useState(false);
  const message = prospect.message;

  const [subject, setSubject] = useState(message?.subject || "");
  const [body, setBody] = useState(message?.body || "");

  const enrichment = (prospect.enrichment || {});
  const newsHook = (enrichment.newsContext as string) || (enrichment.recentNews as string);
  const signals = Array.isArray(enrichment.signals) ? (enrichment.signals as string[]) : [];
  const matchReason = enrichment.matchReason as string | undefined;
  const education = (enrichment.education as string) || (enrichment.almaMater as string) || undefined;
  const isAlumniMatch = Boolean(enrichment.isAlumniMatch);
  const matchedSchool = (enrichment.matchedSchool as string) || null;
  const channel = message?.channel || "email";

  const hasHiringSignal = signals.some((s) => /hir|grow|scale|expan/i.test(s));

  async function handleCopy() {
    const text = channel === "email" && subject ? `Subject: ${subject}\n\n${body}` : body;
    const ok = await copyText(text);
    if (!ok) {
      toast.error("Couldn’t copy to clipboard");
      return;
    }
    if (message?.id) {
      start(async () => {
        try {
          await markMessageAction({ messageId: message.id, status: "copied" });
          toast.success("Draft copied");
          onUpdated?.();
        } catch {
          toast.success("Draft copied");
        }
      });
    } else {
      toast.success("Draft copied");
    }
  }

  async function handleSaveDraft() {
    if (!message?.id) return;
    start(async () => {
      try {
        await updateOutreachMessage({
          messageId: message.id,
          subject: channel === "email" ? subject : null,
          body,
        });
        setIsEditing(false);
        toast.success("Draft updated");
        onUpdated?.();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t save draft update"));
      }
    });
  }

  async function handleSend() {
    if (!message?.id) return;
    start(async () => {
      try {
        const res = await sendOutreachMessageAction(message.id);
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        toast.success(`Message sent to ${prospect.fullName}`);
        onOpenChange(false);
        onUpdated?.();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t send message"));
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <div className="flex items-start justify-between gap-4 pr-8">
            <div className="flex items-center gap-3">
              <ContactAvatar fullName={prospect.fullName} profileImageUrl={prospect.avatarUrl} className="shrink-0" />

              <div>
                <DialogTitle>{prospect.fullName}</DialogTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  {prospect.title || "Professional"}
                  {prospect.company ? ` at ${prospect.company}` : ""}
                  {prospect.location ? ` · ${prospect.location}` : ""}
                </p>
              </div>
            </div>

            <Badge variant="outline" className="rounded-full capitalize text-xs">
              {channelLabel(channel)}
            </Badge>
          </div>

          {/* Why this person */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {typeof enrichment.effectivenessScore === "number" && (
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                <Sparkles className="h-3 w-3" />
                {enrichment.effectivenessScore}% match
              </span>
            )}

            {isAlumniMatch && matchedSchool && (
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                <GraduationCap className="h-3.5 w-3.5" />
                Alumni match: {matchedSchool}
              </span>
            )}

            {education && !isAlumniMatch && (
              <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                <GraduationCap className="h-3 w-3" />
                {education}
              </span>
            )}

            {newsHook && (
              <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                <TrendingUp className="h-3 w-3" />
                In the news
              </span>
            )}

            {hasHiringSignal && (
              <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                <Briefcase className="h-3 w-3" />
                Hiring signal
              </span>
            )}

            {prospect.isDemo && (
              <Badge variant="outline" className="rounded-full text-2xs">
                Demo
              </Badge>
            )}
          </div>
        </DialogHeader>

        <div className="space-y-4">
          {/* Smart Talking Point / Why this was written */}
          {(newsHook || matchReason || isAlumniMatch) && (
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-3.5 text-xs">
              <span className="font-semibold text-ink flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                Icebreaker
              </span>
              <p className="mt-1 text-muted-foreground leading-relaxed">
                {isAlumniMatch && matchedSchool
                  ? `Shared school: mentions your mutual ties to ${matchedSchool}.`
                  : newsHook
                    ? `References: "${newsHook}". Demonstrates you actively researched their recent momentum before reaching out.`
                    : matchReason}
              </p>
            </div>
          )}

          {/* Subject Line (if email) */}
          {channel === "email" && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Subject line</label>
              {isEditing ? (
                <Input
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Subject line…"
                  className="rounded-xl text-sm font-medium"
                />
              ) : (
                <div className="rounded-xl border border-border/70 bg-card px-3.5 py-2.5 text-sm font-medium text-ink">
                  {subject || "(No subject)"}
                </div>
              )}
            </div>
          )}

          {/* Draft Message Body */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-muted-foreground">Draft message</label>
              {!isEditing ? (
                <button
                  type="button"
                  onClick={() => setIsEditing(true)}
                  className="text-xs text-primary hover:underline"
                >
                  Edit message
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsEditing(false)}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                  <Button
                    size="xs"
                    onClick={handleSaveDraft}
                    disabled={pending}
                    className="rounded-full px-2.5 py-0.5 text-xs"
                  >
                    Save
                  </Button>
                </div>
              )}
            </div>

            {isEditing ? (
              <Textarea
                rows={8}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write your message…"
                className="rounded-2xl font-mono text-xs leading-relaxed"
              />
            ) : (
              <div className="rounded-2xl border border-border/70 bg-card p-4 text-sm leading-relaxed whitespace-pre-wrap text-ink font-[family-name:var(--font-sans)]">
                {body || "No message draft written yet."}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="flex-row flex-wrap items-center justify-between sm:justify-between">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleCopy}
              disabled={pending || !body}
            >
              <Copy className="h-3.5 w-3.5" />
              Copy text
            </Button>

            {prospect.linkedinUrl && (
              <a
                href={prospect.linkedinUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary underline-offset-2 hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                View profile
              </a>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Close
            </Button>

            {channel === "email" && prospect.email && !prospect.isDemo && (
              <Button
                type="button"
                onClick={handleSend}
                disabled={pending || !body}
              >
                <Send className="h-3.5 w-3.5" />
                Send email
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
