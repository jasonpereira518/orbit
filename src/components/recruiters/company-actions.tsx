"use client";

import { useRef, useTransition } from "react";
import { SimpleSelect } from "@/components/ui/select";
import { useRouter } from "next/navigation";
import { setCompanyHidden, setCompanyStage } from "@/actions/recruiting";
import { playOfferSupernova } from "@/components/recruiters/offer-supernova";
import { Button } from "@/components/ui/button";
import { RECRUITER_STAGES, STAGE_LABELS, type RecruiterStage } from "@/lib/recruiter-stages";
import { runToastAction } from "@/lib/toast";

/**
 * The two corrections a card offers: where it stands, and "Not a job". Both are reversible from
 * the toast — a mis-click on a stage select or a hide should cost a second, not a search.
 */
/**
 * Move a company to a stage, with a toast and Undo. Shared by the stage select and a card drop.
 * A move into Offer also plays the supernova from `origin` (where the card was dropped, or the
 * select), once the change has saved.
 */
export function useMoveCompany() {
  const router = useRouter();
  const [pending, start] = useTransition();
  function move(
    companyKey: string,
    name: string,
    from: RecruiterStage,
    to: RecruiterStage,
    origin?: { x: number; y: number },
  ) {
    if (to === from) return;
    start(async () => {
      const saved = await runToastAction({
        run: async () => {
          await setCompanyStage(companyKey, to);
          return true as const;
        },
        success: `${name} moved to ${STAGE_LABELS[to]}`,
        failure: "Couldn’t move that company",
        refresh: () => router.refresh(),
        undo: () => () => setCompanyStage(companyKey, from),
        undone: `${name} is back in ${STAGE_LABELS[from]}`,
      });
      if (saved && to === "offer") {
        playOfferSupernova({ name, x: origin?.x ?? window.innerWidth / 2, y: origin?.y ?? window.innerHeight / 2 });
      }
    });
  }
  return { move, pending };
}

export function CompanyActions({
  companyKey,
  name,
  stage,
}: {
  companyKey: string;
  name: string;
  stage: RecruiterStage;
}) {
  const router = useRouter();
  const [hiding, startHide] = useTransition();
  const { move, pending: moving } = useMoveCompany();
  const pending = hiding || moving;
  const stageBox = useRef<HTMLDivElement>(null);

  function hide() {
    startHide(async () => {
      await runToastAction({
        run: () => setCompanyHidden(companyKey, true),
        success: `Hidden — ${name} won’t come back`,
        failure: "Couldn’t hide that company",
        refresh: () => router.refresh(),
        undo: () => () => setCompanyHidden(companyKey, false),
        undone: `${name} is back on the board`,
      });
    });
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {/* The move animates out from the dropdown, so measure its box. */}
      <div ref={stageBox} className="min-w-0 flex-1">
        <SimpleSelect
          aria-label={`Stage for ${name}`}
          value={stage}
          disabled={pending}
          className="text-xs"
          onValueChange={(next) => {
            const r = stageBox.current?.getBoundingClientRect();
            move(companyKey, name, stage, next as RecruiterStage, r && { x: r.left + r.width / 2, y: r.top + r.height / 2 });
          }}
          options={RECRUITER_STAGES.map((s) => ({ value: s, label: STAGE_LABELS[s] }))}
        />
      </div>
      <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={hide}>
        Not a job
      </Button>
    </div>
  );
}

/** "Put it back" for a company that was hidden. */
export function PutBackButton({ companyKey, name }: { companyKey: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await runToastAction({
            run: () => setCompanyHidden(companyKey, false),
            success: `${name} is back on the board`,
            failure: "Couldn’t put that back",
            refresh: () => router.refresh(),
          });
        })
      }
    >
      Put it back
    </Button>
  );
}
