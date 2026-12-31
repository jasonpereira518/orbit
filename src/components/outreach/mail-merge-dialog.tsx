"use client";

import { useEffect, useState } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertCircle,
  Clock,
  Gauge,
  Inbox,
  Loader2,
  Mail,
  Send,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { friendlyError } from "@/lib/errors";
import { formatTime } from "@/lib/dates";
import {
  bulkSendMailMergeAction,
  getOutreachSendQuotaAction,
} from "@/actions/outreach";
import type { FiveHourQuota, OutreachSendProvider } from "@/lib/outreach-types";
import { interpolateMailMerge } from "@/lib/outreach-types";
import type { ProspectRow } from "@/components/outreach/prospect-table";

export function MailMergeDialog({
  campaignId,
  selectedProspects,
  onSent,
}: {
  campaignId: string;
  selectedProspects: ProspectRow[];
  onSent?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useGuardedTransition();
  const [quotaData, setQuotaData] = useState<{
    quota: FiveHourQuota;
    providers: {
      gmail: { connected: boolean; email: string | null };
      outlook: { connected: boolean; email: string | null };
    };
  } | null>(null);

  const [provider, setProvider] = useState<OutreachSendProvider>("gmail");
  const [subjectTemplate, setSubjectTemplate] = useState("Quick note re: {{company}}");
  const [bodyTemplate, setBodyTemplate] = useState(
    "Hi {{first_name}},\n\nI noticed your recent work at {{company}} as {{title}}.\n\n{{recent_signal}}\n\nWould love to connect and share some quick thoughts on what we're building.\n\nBest,\n[Your Name]"
  );
  const [previewIndex, setPreviewIndex] = useState(0);

  useEffect(() => {
    if (open) {
      void getOutreachSendQuotaAction().then((res) => {
        setQuotaData(res);
        if (res.providers.gmail.connected) {
          setProvider("gmail");
        } else if (res.providers.outlook.connected) {
          setProvider("outlook");
        } else {
          setProvider("resend");
        }
      });
    }
  }, [open]);

  const currentProspect = selectedProspects[previewIndex] || selectedProspects[0];

  const previewVariables = {
    first_name: currentProspect?.fullName ? currentProspect.fullName.split(" ")[0] : "there",
    full_name: currentProspect?.fullName || "Prospect",
    company: currentProspect?.company || "your team",
    title: currentProspect?.title || "your role",
    recent_signal: "I saw the recent product updates and team growth.",
  };

  const previewSubject = interpolateMailMerge(subjectTemplate, previewVariables);
  const previewBody = interpolateMailMerge(bodyTemplate, previewVariables);

  function insertTag(tag: string, field: "subject" | "body") {
    if (field === "subject") {
      setSubjectTemplate((prev) => `${prev} {{${tag}}}`);
    } else {
      setBodyTemplate((prev) => `${prev} {{${tag}}}`);
    }
  }

  function handleSend() {
    if (!selectedProspects.length) return;
    const messageIds = selectedProspects
      .map((p) => p.message?.id)
      .filter((id): id is string => Boolean(id));

    if (!messageIds.length) {
      toast.error("Please generate drafts for selected prospects before sending");
      return;
    }

    start(async () => {
      try {
        const res = await bulkSendMailMergeAction({
          campaignId,
          messageIds,
          provider,
          templateSubject: subjectTemplate,
          templateBody: bodyTemplate,
        });

        toast.success(`Sent ${res.sent} ${res.sent === 1 ? "email" : "emails"}`);
        if (res.failed > 0) {
          toast.failure({
            error: `${res.failed} ${res.failed === 1 ? "email" : "emails"} couldn’t go out`,
            ref: res.results.find((r) => r.ref)?.ref,
          });
        }
        setOpen(false);
        onSent?.();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t send messages"));
      }
    });
  }

  const quota = quotaData?.quota;
  const sendsRequested = selectedProspects.length;
  const sendCount = Math.min(sendsRequested, quota?.remaining ?? sendsRequested);
  const isOverQuota = quota ? sendsRequested > quota.remaining : false;

  return (
    <>
      <Button
        variant="default"
        size="sm"
        disabled={selectedProspects.length === 0}
        onClick={() => setOpen(true)}
      >
        <Mail aria-hidden />
        Mail merge
        {selectedProspects.length > 0 && (
          <span className="ml-0.5 rounded-full bg-primary-foreground/20 px-1.5 py-0.5 text-3xs font-semibold">
            {selectedProspects.length}
          </span>
        )}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <DialogTitle>Send a mail merge</DialogTitle>
              <Badge variant="outline">
                {selectedProspects.length} {selectedProspects.length === 1 ? "recipient" : "recipients"}
              </Badge>
            </div>
          </DialogHeader>

          <div className="space-y-5">
            {/* 5-Hour Quota Strip */}
            {quota && (
              <div className="rounded-xl border border-border/80 bg-muted/40 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink flex items-center gap-1.5">
                    <Gauge className="h-4 w-4 text-primary" />
                    Sends in this 5-hour window
                  </span>
                  <Badge variant="outline" className="text-3xs">
                    <span className="capitalize">{quota.plan}</span> plan ({quota.limit} limit)
                  </Badge>
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    Used: <strong className="text-ink">{quota.used}</strong> / {quota.limit}
                  </span>
                  <span className="flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    Resets at {formatTime(quota.resetsAt)}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-border overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      quota.remaining === 0 ? "bg-destructive" : quota.remaining * 5 < quota.limit ? "bg-warning" : "bg-primary"
                    }`}
                    style={{ width: `${Math.min(100, (quota.used / quota.limit) * 100)}%` }}
                  />
                </div>
                {isOverQuota && (
                  <p className="text-2xs text-warning flex items-center gap-1 pt-0.5">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    You selected {sendsRequested} prospects, but have {quota.remaining} sends remaining in this 5-hour window.
                  </p>
                )}
              </div>
            )}

            {/* Account Selector */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Send from account
              </Label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setProvider("gmail")}
                  className={`flex flex-col items-start p-3 rounded-xl border text-left text-xs transition ${
                    provider === "gmail"
                      ? "border-primary bg-primary/5 text-ink ring-1 ring-primary"
                      : "border-border/70 hover:border-primary/40 text-muted-foreground"
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-semibold text-ink flex items-center gap-1.5">
                      <Inbox className="h-3.5 w-3.5 text-primary" /> Gmail
                    </span>
                    {quotaData?.providers.gmail.connected && (
                      <span className="h-2 w-2 rounded-full bg-success" />
                    )}
                  </div>
                  <span className="mt-1 text-2xs truncate w-full">
                    {quotaData?.providers.gmail.email || "Not connected"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setProvider("outlook")}
                  className={`flex flex-col items-start p-3 rounded-xl border text-left text-xs transition ${
                    provider === "outlook"
                      ? "border-primary bg-primary/5 text-ink ring-1 ring-primary"
                      : "border-border/70 hover:border-primary/40 text-muted-foreground"
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-semibold text-ink flex items-center gap-1.5">
                      <Inbox className="h-3.5 w-3.5 text-primary" /> Outlook
                    </span>
                    {quotaData?.providers.outlook.connected && (
                      <span className="h-2 w-2 rounded-full bg-success" />
                    )}
                  </div>
                  <span className="mt-1 text-2xs truncate w-full">
                    {quotaData?.providers.outlook.email || "Not connected"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setProvider("resend")}
                  className={`flex flex-col items-start p-3 rounded-xl border text-left text-xs transition ${
                    provider === "resend"
                      ? "border-primary bg-primary/5 text-ink ring-1 ring-primary"
                      : "border-border/70 hover:border-primary/40 text-muted-foreground"
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-semibold text-ink flex items-center gap-1.5">
                      <Mail className="h-3.5 w-3.5 text-primary" /> Orbit
                    </span>
                  </div>
                  <span className="mt-1 text-2xs">Not from your mailbox</span>
                </button>
              </div>
            </div>

            {/* Template Variables Pills */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Insert a variable</Label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { tag: "first_name", label: "First name" },
                  { tag: "company", label: "Company" },
                  { tag: "title", label: "Job title" },
                  { tag: "recent_signal", label: "Recent news" },
                ].map(({ tag, label }) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => insertTag(tag, "body")}
                    className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-muted/50 px-2 py-0.5 text-xs text-ink hover:bg-muted"
                  >
                    <Sparkles className="h-2.5 w-2.5 text-primary" />
                    {label} <code className="text-3xs text-muted-foreground">{"{{" + tag + "}}"}</code>
                  </button>
                ))}
              </div>
            </div>

            {/* Subject & Body */}
            <div className="space-y-3">
              <div>
                <Label htmlFor="mm-subject" className="text-xs">Subject</Label>
                <Input
                  id="mm-subject"
                  value={subjectTemplate}
                  onChange={(e) => setSubjectTemplate(e.target.value)}
                  className="mt-1 text-sm"
                />
              </div>

              <div>
                <Label htmlFor="mm-body" className="text-xs">Message template</Label>
                <Textarea
                  id="mm-body"
                  rows={5}
                  value={bodyTemplate}
                  onChange={(e) => setBodyTemplate(e.target.value)}
                  className="mt-1 font-mono text-xs leading-relaxed"
                />
              </div>
            </div>

            {/* Live Recipient Preview */}
            <div className="rounded-xl border border-border/70 bg-card p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-ink flex items-center gap-1.5">
                  <UserCheck className="h-3.5 w-3.5 text-primary" />
                  Preview ({previewIndex + 1} of {selectedProspects.length})
                </span>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={previewIndex <= 0}
                    onClick={() => setPreviewIndex((i) => i - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={previewIndex >= selectedProspects.length - 1}
                    onClick={() => setPreviewIndex((i) => i + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
              <div className="rounded-lg bg-muted/40 p-2.5 text-xs space-y-1">
                <div>
                  <span className="text-muted-foreground">To:</span>{" "}
                  <strong className="text-ink">{currentProspect?.fullName}</strong> ({currentProspect?.email || "email@example.com"})
                </div>
                <div>
                  <span className="text-muted-foreground">Subject:</span>{" "}
                  <span className="text-ink font-medium">{previewSubject}</span>
                </div>
                <div className="pt-1.5 border-t border-border/40 whitespace-pre-wrap text-muted-foreground leading-relaxed">
                  {previewBody}
                </div>
              </div>
            </div>

          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={pending || quota?.remaining === 0} onClick={handleSend}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Send {sendCount} {sendCount === 1 ? "email" : "emails"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
