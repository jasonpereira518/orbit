"use client";

import { useState } from "react";
import Link from "next/link";
import { ExternalLink, Globe } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { integrationHref } from "@/components/settings/sections";
import { cn } from "@/lib/utils";

export function BrightDataIntegrationGuide({ isConfigured }: { isConfigured: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Globe className="text-primary" aria-hidden />
        <span className="text-muted-foreground">People search:</span>
        <span className={cn("inline-flex items-center gap-1", isConfigured ? "text-success" : "text-warning")}>
          <span className="size-1.5 rounded-full bg-current" aria-hidden />
          {isConfigured ? "Live" : "Not connected"}
        </span>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{isConfigured ? "Bright Data is connected" : "Connect Bright Data"}</DialogTitle>
            <DialogDescription>
              Orbit uses Bright Data to search LinkedIn and company news. Results are kept for 14 days, so
              repeating a search doesn’t use your credits again. Without it, Orbit searches with AI web
              research, which finds fewer people.
            </DialogDescription>
          </DialogHeader>

          <ol className="list-outside list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>
              Create an account at{" "}
              <a
                href="https://brightdata.com"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-primary underline underline-offset-2"
              >
                brightdata.com <ExternalLink className="size-3" aria-hidden />
              </a>
            </li>
            <li>
              Under <strong className="font-medium text-ink">Proxies &amp; Scraping Infrastructure</strong>, add a{" "}
              <strong className="font-medium text-ink">Web Unlocker</strong> zone and name it, such as{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">web_unlocker1</code>
            </li>
            <li>
              Under <strong className="font-medium text-ink">Account Settings</strong>, then{" "}
              <strong className="font-medium text-ink">API Keys</strong>, add a key and copy it
            </li>
            <li>Paste the key and the zone name into Orbit’s Outreach settings</li>
          </ol>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Link href={integrationHref("outreach")} className={buttonVariants()}>
              Open Outreach settings
            </Link>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
