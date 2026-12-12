"use client";

/**
 * The end: who was saved, where they went, and what to do next. One person gets the
 * compact card (accept was the save); several get the list. The receipt page keeps the
 * full account, with Undo.
 */
import Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";
import { motion } from "motion/react";
import { ArrowUpRight, Sparkles } from "lucide-react";
import { SuccessCheck } from "@/components/motion/success-check";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { PlanetBadge } from "@/components/capture/review/planet-badge";
import { acceptedPeople } from "@/lib/capture/review-reducer";
import type { CaptureDecisions, CaptureJobResult } from "@/lib/capture/types";
import { DUR, EASE_HOUSE } from "@/lib/motion";

export function CaptureSaved({
  result,
  decisions,
  onCaptureMore,
}: {
  result: CaptureJobResult;
  decisions: CaptureDecisions;
  onCaptureMore: () => void;
}) {
  const saved = result.saved;
  const accepted = acceptedPeople(result.items, decisions);
  const single = accepted.length === 1 ? accepted[0] : null;
  const summary = saved
    ? [
        saved.created ? `${saved.created} new` : null,
        saved.updated ? `${saved.updated} updated` : null,
        saved.remindersCreated ? `${saved.remindersCreated} ${saved.remindersCreated === 1 ? "reminder" : "reminders"}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DUR.base, ease: EASE_HOUSE }}
      className="space-y-4 rounded-2xl border border-primary/30 bg-primary/[0.04] p-5 sm:p-6"
    >
      <div className="flex items-start gap-4">
        <motion.span
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: DUR.base, ease: EASE_HOUSE }}
          className="grid size-10 shrink-0 place-items-center rounded-full bg-primary"
        >
          <SuccessCheck className="size-5" color="var(--primary-foreground)" delayMs={120} />
        </motion.span>
        <div className="min-w-0 flex-1">
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-ink">
            {single
              ? `${single.decision.edits?.name || single.item.parsed.name || "Saved"} is in your orbit`
              : accepted.length
                ? `${accepted.length} people are in your orbit`
                : "Saved"}
          </h2>
          {summary && <p className="text-sm text-muted-foreground">{summary}</p>}
        </div>
      </div>

      {single && saved?.contactIdByKey[single.item.key] && (
        <div className="flex items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-2">
          <PlanetBadge index={single.index} closeness={single.decision.relationshipScore} size="sm" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{single.decision.edits?.name || single.item.parsed.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {[single.decision.edits?.company ?? single.item.parsed.company, single.decision.edits?.role ?? single.item.parsed.role].filter(Boolean).join(" · ")}
            </p>
          </div>
          <Badge variant="secondary" className="text-3xs">
            {single.decision.mergeContactId ? "Updated" : "New"}
          </Badge>
        </div>
      )}

      {accepted.length > 1 && saved && (
        <ul className="space-y-1.5">
          {accepted.map(({ item, decision, index }, i) => {
            const id = saved.contactIdByKey[item.key];
            const name = decision.edits?.name || item.parsed.name || "Unnamed";
            return (
              <li
                key={item.key}
                className="reveal-mount flex items-center gap-3 rounded-xl bg-card px-3 py-1.5 text-sm"
                // 40ms apart, capped so a long list still lands within ~240ms.
                style={{ "--reveal-delay": `${Math.min(i, 6) * 40}ms` } as React.CSSProperties}
              >
                <PlanetBadge index={index} closeness={decision.relationshipScore} size="xs" />
                {id ? (
                  <IntentLink href={`/contacts/${id}`} className="min-w-0 flex-1 truncate font-medium text-primary hover:underline">
                    {name}
                  </IntentLink>
                ) : (
                  <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                )}
                <Badge variant="secondary" className="text-3xs">
                  {decision.mergeContactId ? "Updated" : "New"}
                </Badge>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <Button className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={onCaptureMore}>
          <Sparkles className="size-4" /> Capture more
        </Button>
        {single && saved?.contactIdByKey[single.item.key] && (
          <IntentLink href={`/contacts/${saved.contactIdByKey[single.item.key]}`} className={buttonVariants({ variant: "outline" })}>
            Open contact <ArrowUpRight className="size-3.5" />
          </IntentLink>
        )}
        {saved?.batchId && (
          <Link href={`/capture/${saved.batchId}`} className={buttonVariants({ variant: "ghost", className: "text-muted-foreground" })}>
            See everything created
          </Link>
        )}
      </div>
    </motion.div>
  );
}
