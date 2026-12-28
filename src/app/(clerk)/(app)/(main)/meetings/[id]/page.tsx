import { formatDayTime } from "@/lib/dates";
import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import Link from "next/link";
import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { ArrowLeft, CalendarDays, Check, Circle, Clock, Users } from "lucide-react";
import { RenderStamp } from "@/components/layout/render-stamp";
import { formatMeetingDuration } from "@/lib/format-meeting-duration";
import { requireUserId } from "@/lib/auth";
import { formatElapsed } from "@/lib/format-elapsed";
import { groupSegmentsIntoParagraphs } from "@/lib/transcript-paragraphs";
import { speakerDisplayNames } from "@/lib/speaker-display";
import { meetingTrails, saidId } from "@/lib/meeting-trails";
import { WhoSpoke } from "@/components/meetings/meeting-trails";
import { MeetingVoices } from "@/components/meetings/speaker-voices";
import { getMeetingTranscript } from "@/lib/meeting-sessions";
import { MeetingRecapButton } from "@/components/meetings/meeting-recap-button";
import { isSurfaceLive } from "@/lib/surface-visibility";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";
import { getNoteBatch } from "@/actions/note-batches";
import { NoteBatchResultView } from "@/components/capture/note-batch-result";
import { MeetingNotesEditor } from "@/components/meetings/meeting-notes-editor";
import { isoDay } from "@/lib/suggested-reminder-utils";

const SEARCH_MAX = 100;

/** Request-memoized so `generateMetadata` and the page share one read. */
const loadMeetingTranscript = cache((userId: string, id: string) => getMeetingTranscript(userId, id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  try {
    const meeting = await loadMeetingTranscript(await requireUserId(), id);
    if (!meeting || (meeting.session.status !== "analyzed" && meeting.session.status !== "saved")) {
      return { title: "Meeting" };
    }
    const { session } = meeting;
    return { title: session.title?.trim() || session.digest?.title?.trim() || "Untitled meeting" };
  } catch {
    return { title: "Meeting" };
  }
}

/** Splits `text` around case-insensitive occurrences of `q`, marking each. */
function Highlighted({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "ig"));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase() ? (
          <mark key={i} className="rounded bg-primary/20 px-0.5 text-foreground">
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}

function Section({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-1.5">
      <h2 className="text-sm font-medium text-ink">{title}</h2>
      <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

export default async function MeetingDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const gate = await pageVisibilityGate("page.meetings");
  if (gate) return gate;

  const { id } = await params;
  const q = ((await searchParams).q ?? "").trim().slice(0, SEARCH_MAX);
  const userId = await requireUserId();

  const [meeting, composeLive] = await Promise.all([
    loadMeetingTranscript(userId, id),
    isSurfaceLive(userId, COMPOSE_SURFACE_KEY).catch(() => false),
  ]);
  // The same two states the list shows. A meeting still being recorded is the recorder's.
  if (!meeting || (meeting.session.status !== "analyzed" && meeting.session.status !== "saved")) notFound();
  // What the meeting saved to people's timelines. A side read: the page stands without it.
  const batch = meeting.session.noteBatchId ? await getNoteBatch(meeting.session.noteBatchId).catch(() => null) : null;

  const { session, segments, missingSeqs } = meeting;
  const digest = session.digest;
  const title = session.title?.trim() || digest?.title?.trim() || "Untitled meeting";
  const guests = (session.attendees ?? []).map((a) => a.name);
  // The same 1:1 rule the summary used (one guest and one other voice is that guest), and
  // "Speaker 1, 2, ..." for everyone else, in order of first appearance.
  const voices = speakerDisplayNames(segments, guests);
  // A digest can come back with nothing in it (a near-silent call): no empty card for that.
  const hasSummary = Boolean(
    digest &&
      (digest.summary.trim() ||
        digest.keyPoints.length ||
        digest.decisions.length ||
        digest.blockers.length ||
        digest.openQuestions.length ||
        digest.agenda?.length)
  );

  const paragraphs = groupSegmentsIntoParagraphs(segments, voices);
  // Null for a transcript that doesn't tell voices apart: some recordings can't.
  const trails = meetingTrails(paragraphs, session.durationMs);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <RenderStamp />
      <Link
        href={q ? `/meetings?q=${encodeURIComponent(q)}` : "/meetings"}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" /> Meetings
      </Link>

      <div className="space-y-2">
        <h1 className="font-[family-name:var(--font-display)] text-3xl text-ink">{title}</h1>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <CalendarDays className="size-4" />
            {formatDayTime(session.startedAt)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock className="size-4" /> {formatMeetingDuration(session.durationMs)}
          </span>
          {guests.length > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <Users className="size-4" /> {guests.join(", ")}
            </span>
          )}
        </p>
      </div>

      {digest && <MeetingRecapButton sessionId={session.id} composeLive={composeLive} />}

      {trails && <WhoSpoke trails={trails} />}

      {digest && hasSummary ? (
        <div className="space-y-5 panel p-6">
          <p className="text-sm leading-relaxed text-foreground">{digest.summary}</p>
          <Section title="Key points" items={digest.keyPoints} />
          <Section title="Decisions" items={digest.decisions} />
          <Section title="Blockers" items={digest.blockers.map((b) => b.text)} />
          <Section title="Open questions" items={digest.openQuestions.map((o) => o.text)} />
          {digest.agenda && digest.agenda.length > 0 && (
            <section className="space-y-1.5">
              <h2 className="text-sm font-medium text-ink">
                Agenda <span className="font-normal text-muted-foreground">· from the invite</span>
              </h2>
              <ul className="space-y-1 text-sm">
                {digest.agenda.map((a, i) => (
                  <li key={i} className={a.covered ? "text-foreground" : "text-muted-foreground"}>
                    {a.covered ? (
                      <Check aria-hidden className="mr-1.5 inline size-3.5 -translate-y-px text-success" />
                    ) : (
                      <Circle aria-hidden className="mr-1.5 inline size-3 -translate-y-px" />
                    )}
                    {a.item}
                    {!a.covered && <span className="sr-only"> (not covered)</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : null}

      {digest && digest.actionItems.length > 0 && (
        <section className="space-y-2 panel p-6">
          <h2 className="text-sm font-medium text-ink">Action items</h2>
          <ul className="space-y-1.5 text-sm">
            {digest.actionItems.map((a, i) => (
              <li key={i} className="flex gap-2">
                <Circle aria-hidden className="mt-1 size-3 shrink-0 text-muted-foreground" />
                <span>
                  {a.text}
                  {a.owner && (
                    <span className="text-muted-foreground"> — {a.owner === "me" ? "you" : a.owner}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <MeetingNotesEditor sessionId={session.id} initial={session.userNotes ?? ""} />

      {batch && (
        <NoteBatchResultView
          embedded
          batchId={batch.id}
          status={batch.status}
          anchorIso={isoDay(new Date(batch.anchorDate))}
          anchorBasis={batch.anchorBasis}
          result={batch.result}
          reminderStatus={batch.reminderStatus}
          reminderDetails={batch.reminderDetails}
          contactNames={batch.contactNames}
          contactAvatars={batch.contactAvatars}
        />
      )}

      {/* Folded away unless a search brought you here: then the matching line is the point. */}
      <details open={Boolean(q) || undefined} className="group space-y-2">
        <summary className="cursor-pointer select-none text-sm font-medium text-ink marker:text-muted-foreground">
          Transcript
          <span className="font-normal text-muted-foreground">
            {" "}· {paragraphs.length} {paragraphs.length === 1 ? "paragraph" : "paragraphs"}
          </span>
        </summary>
        <div className="mt-2 space-y-2">
        <MeetingVoices sessionId={session.id} voices={[...voices]} people={guests} />
        {missingSeqs.length > 0 && (
          <p className="text-xs text-warning">
            {missingSeqs.length} part{missingSeqs.length === 1 ? "" : "s"} of this transcript never reached Orbit, so
            some of what was said may be missing.
          </p>
        )}
        {paragraphs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing was transcribed.</p>
        ) : (
          <div className="space-y-1 panel px-5 py-3.5 text-sm">
            {paragraphs.map((p, i) => (
              // Padded past its words, so the glow a jump leaves on it isn't tight against them.
              <div key={i} id={saidId(i)} tabIndex={-1} className="-mx-3 space-y-1 px-3 py-1.5 outline-none">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatElapsed(p.startMs)}
                  </span>
                  <span className="font-medium text-foreground">{p.speakerName}:</span>
                </div>
                <p className="leading-relaxed pl-6 text-foreground/90">
                  <Highlighted text={p.text} q={q} />
                </p>
              </div>
            ))}
          </div>
        )}
        </div>
      </details>
    </div>
  );
}
