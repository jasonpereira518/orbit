"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Table,
} from "lucide-react";
import {
  copyNotionTable,
  downloadCampaignCsv,
  openGoogleSheetsWithData,
} from "@/lib/campaign-export";
import type { ProspectRow } from "@/components/outreach/prospect-table";

export function CampaignExportDialog({
  open,
  onOpenChange,
  campaignName,
  prospects,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignName: string;
  prospects: ProspectRow[];
}) {
  const [copiedNotion, setCopiedNotion] = useState(false);
  const [copiedSheets, setCopiedSheets] = useState(false);

  const count = prospects.length;

  async function handleDownloadCsv() {
    downloadCampaignCsv(campaignName, prospects);
    onOpenChange(false);
  }

  async function handleGoogleSheets() {
    const ok = await openGoogleSheetsWithData(campaignName, prospects);
    if (ok) {
      setCopiedSheets(true);
      setTimeout(() => setCopiedSheets(false), 3000);
    }
  }

  async function handleNotionCopy() {
    const ok = await copyNotionTable(prospects);
    if (ok) {
      setCopiedNotion(true);
      setTimeout(() => setCopiedNotion(false), 3000);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <DialogTitle>Export campaign prospects</DialogTitle>
            <Badge variant="outline" className="rounded-full text-xs">
              {count} {count === 1 ? "prospect" : "prospects"}
            </Badge>
          </div>
          <DialogDescription>
            Export {campaignName} prospects and outreach drafts to your preferred tool.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          {/* CSV Download Card */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-foreground/5 text-foreground">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-ink">Download CSV</h4>
                <p className="text-xs text-muted-foreground">
                  Complete spreadsheet file with contact details, drafts, match scores, and news hooks.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              onClick={handleDownloadCsv}
              disabled={count === 0}
              className="rounded-full gap-1.5 text-xs shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Download .csv
            </Button>
          </div>

          {/* Google Sheets Card */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-foreground/5 text-foreground">
                <Table className="h-5 w-5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-ink">Google Sheets</h4>
                <p className="text-xs text-muted-foreground">
                  Copies formatted rows to clipboard and opens a fresh sheet at sheets.new.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={handleGoogleSheets}
              disabled={count === 0}
              className="rounded-full gap-1.5 text-xs shrink-0"
            >
              {copiedSheets ? (
                <>
                  <Check className="h-3.5 w-3.5 text-success" />
                  Copied
                </>
              ) : (
                <>
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open Sheets
                </>
              )}
            </Button>
          </div>

          {/* Notion Card */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-foreground/5 text-foreground">
                <FileText className="h-5 w-5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-ink">Notion table</h4>
                <p className="text-xs text-muted-foreground">
                  Copies a Markdown table. In Notion, paste (Cmd+V) on any blank line to create a database.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={handleNotionCopy}
              disabled={count === 0}
              className="rounded-full gap-1.5 text-xs shrink-0"
            >
              {copiedNotion ? (
                <>
                  <Check className="h-3.5 w-3.5 text-success" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy for Notion
                </>
              )}
            </Button>
          </div>
        </div>

        {/* Quick Sample Preview */}
        {prospects.length > 0 && (
          <div className="rounded-xl border border-border/60 bg-muted/30 p-3 text-xs">
            <span className="font-medium text-muted-foreground">Preview includes:</span>
            <div className="mt-1 flex flex-wrap gap-1.5 text-2xs text-ink">
              <span className="rounded-md bg-card px-2 py-0.5 border border-border/40">Name and title</span>
              <span className="rounded-md bg-card px-2 py-0.5 border border-border/40">Company and location</span>
              <span className="rounded-md bg-card px-2 py-0.5 border border-border/40">Email and LinkedIn</span>
              <span className="rounded-md bg-card px-2 py-0.5 border border-border/40">Match score</span>
              <span className="rounded-md bg-card px-2 py-0.5 border border-border/40">Education</span>
              <span className="rounded-md bg-card px-2 py-0.5 border border-border/40">Recent news</span>
              <span className="rounded-md bg-card px-2 py-0.5 border border-border/40">Drafts</span>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
