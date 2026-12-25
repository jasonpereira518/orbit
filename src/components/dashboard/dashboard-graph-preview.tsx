import type { fetchDashboard } from "@/actions/reminders";
import { ConstellationPreviewCanvas } from "@/components/dashboard/constellation-preview-canvas";
import { CardHead, DashCard, MoreLink } from "@/components/dashboard/section";
import { buildPreviewSky } from "@/lib/graph/preview-sky";
import { STAGE_GROUND } from "@/lib/graph/stage-layers";
import { cn } from "@/lib/utils";

type GraphPreviewPayload = Awaited<ReturnType<typeof fetchDashboard>>["data"]["graphPreview"];

export function DashboardGraphPreview({ graphPreview }: { graphPreview: GraphPreviewPayload }) {
  // Laid out here, on the server: the browser receives dot positions, not contact records.
  const sky = buildPreviewSky(graphPreview.contacts, graphPreview.summary.userName);
  // Contacts nobody has written to or met yet are not stars until they are.
  if (!sky.count) return <EmptySky title="Your sky is empty" line="Log a conversation and that person becomes a star here." />;
  return (
    <DashCard className="flex flex-col">
      <CardHead title="Constellation">
        <MoreLink href="/graph" arrow>
          Open
        </MoreLink>
      </CardHead>
      {/*
        Not a link: the sky moves under a drag, and a drag that ended over a link would open it.
        A tap still opens the chart, and the link above is the keyboard's way there.
        The height is a floor, not a size: beside the closeness card this one stretches to that
        card's height and the sky grows into it.

        The sky is pinned to the stage with `absolute inset-0` rather than sized `h-full`.
        On a phone the card is not stretched, so the stage's height is only its min-height,
        which a percentage height cannot resolve against, and the canvas fell back to its
        intrinsic 150px, drawing the whole sky into the top half of the box.
      */}
      <div className={cn("relative min-h-60 flex-1 overflow-hidden rounded-xl", STAGE_GROUND)}>
        <div className="absolute inset-0">
          <ConstellationPreviewCanvas
            sky={sky}
            href="/graph"
            label={`Your constellation: ${sky.count.toLocaleString()} ${
              sky.count === 1 ? "person" : "people"
            }. Drag to move around, pinch to zoom, tap to open the full chart.`}
          />
        </div>
      </div>
    </DashCard>
  );
}

/** The night sky before anyone is in it. One slow ring and one star, the set's only loop. */
export function EmptySky({ title, line }: { title: string; line: string }) {
  return (
    <div
      className={cn(
        "relative flex min-h-50 flex-col items-center justify-center gap-1 overflow-hidden rounded-2xl px-6 text-center",
        STAGE_GROUND
      )}
    >
      <span aria-hidden className="sky-ring" />
      <span aria-hidden className="sky-twinkle" style={{ left: "68%", top: "30%" }} />
      <p className="relative font-heading text-2xl text-night-ink">{title}</p>
      <p className="relative text-[0.9375rem] text-night-muted">{line}</p>
    </div>
  );
}
