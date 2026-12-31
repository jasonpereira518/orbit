import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { notFound } from "next/navigation";
import { BellRing, Users } from "lucide-react";
import { getNoteBatch } from "@/actions/note-batches";
import { CaptureNotesMarkdown } from "@/components/capture/capture-notes-markdown";
import { CaptureSourceCard, CapturedAt } from "@/components/capture/capture-source-card";
import { CAPTURE_METHOD_META } from "@/components/capture/capture-source-meta";
import { NoteSourceMark } from "@/components/capture/note-source-mark";
import { NoteBatchResultView } from "@/components/capture/note-batch-result";
import { Badge } from "@/components/ui/badge";
import { requireUserId } from "@/lib/auth";
import { captureMethodFor } from "@/lib/capture-history";
import { captureAttendeeNames, captureHistoryTitle, captureSourceKinds } from "@/lib/note-batches";
import { isoDay } from "@/lib/suggested-reminder-utils";
import { RenderStamp } from "@/components/layout/render-stamp";
import { isUuid } from "@/lib/ids";
import { PageHeader } from "@/components/layout/page-header";
import { BackLink } from "@/components/layout/back-link";

export const metadata = { title: "Capture results" };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default async function NoteBatchPage({
  params,
}: {
  params: Promise<{ batchId: string }>;
}) {
  const gate = await pageVisibilityGate("page.capture");
  if (gate) return gate;

  const { batchId } = await params;
  if (!isUuid(batchId)) notFound();
  const batch = await getNoteBatch(batchId);
  if (!batch) notFound();
  const kinds = captureSourceKinds(
    batch.photos.length && !batch.inputSources.includes("photo")
      ? [...batch.inputSources, "photo"]
      : batch.inputSources
  );
  const method = CAPTURE_METHOD_META[await captureMethodFor(await requireUserId(), { id: batch.id, result: batch.result, kinds })];
  const names = captureAttendeeNames(batch.result.participants);
  // The same line its Recent captures row is recognised by, else the method label, as there.
  const title =
    captureHistoryTitle({
      meetingTitle: batch.result.meeting?.title,
      head: batch.sourceText,
      names,
      reminders: batch.result.reminders,
    }) ?? method.label;
  // Only typed notes are the person's own markdown. Everything else — photos, voice, imported
  // mail, files, calendar bodies — is shown verbatim: it is the thing to check Orbit's reading
  // against, and markdown would rewrite `> quotes`, `---` underlines and indents in it.
  const typed = kinds.length > 0 && kinds.every((k) => k === "text");

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <RenderStamp />
      {/* This page is reachable from the capture history as well as straight after a
          save, so it needs a way back that is not the browser's. */}
      <BackLink fallbackHref="/capture" label="Capture" />

      <NoteBatchResultView
        batchId={batch.id}
        status={batch.status}
        anchorIso={isoDay(new Date(batch.anchorDate))}
        anchorBasis={batch.anchorBasis}
        result={batch.result}
        reminderStatus={batch.reminderStatus}
        reminderDetails={batch.reminderDetails}
        contactNames={batch.contactNames}
        contactAvatars={batch.contactAvatars}
        heading={
          <PageHeader title={title}>
            <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <CapturedAt iso={new Date(batch.createdAt).toISOString()} />
              <span className="inline-flex items-center gap-1.5">
                <NoteSourceMark source={method.source} className="size-4" /> {method.label}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Users className="size-4" aria-hidden /> {plural(names.length, "person", "people")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <BellRing className="size-4" aria-hidden /> {plural(batch.result.reminders.length, "reminder", "reminders")}
              </span>
              {batch.status === "undone" && <Badge variant="secondary">Undone</Badge>}
            </p>
          </PageHeader>
        }
      >
        <CaptureSourceCard
          typedNotes={typed ? <CaptureNotesMarkdown text={batch.sourceText} /> : null}
          sourceText={batch.sourceText}
          photos={batch.photos.map((p) => ({
            id: p.id,
            fileName: p.fileName,
            width: p.width,
            height: p.height,
          }))}
        />
      </NoteBatchResultView>
    </div>
  );
}
