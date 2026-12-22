import { notFound } from "next/navigation";
import { FeedbackChat } from "@/components/feedback/feedback-chat";
import { threadMeta } from "@/lib/feedback-report";
import { RenderStamp } from "@/components/layout/render-stamp";
import { PageHeader } from "@/components/layout/page-header";
import { requireUserId } from "@/lib/auth";
import { FEEDBACK_RECIPIENT } from "@/lib/feedback-report";
import { loadThread, markThreadRead } from "@/lib/feedback-thread";

export const metadata = { title: "Your feedback" };

/**
 * One feedback report and its conversation with the operator — where the bell's "replied"
 * item and the reply email both land. Someone else's report is a 404, never a "not yours".
 */
export default async function FeedbackThreadPage({
  params,
}: {
  params: Promise<{ feedbackId: string }>;
}) {
  const { feedbackId } = await params;
  const userId = await requireUserId();
  const thread = await loadThread(feedbackId, { userId });
  if (!thread) notFound();
  if (thread.open) await markThreadRead(feedbackId, "user", userId);

  return (
    <div className="mx-auto flex h-[calc(100dvh-6rem)] w-full max-w-2xl flex-col">
      <RenderStamp />
      <PageHeader
        className="shrink-0 pb-4"
        back={{ fallbackHref: "/settings#your-feedback", label: "Your feedback" }}
        title={thread.report.subject || `Your conversation with ${FEEDBACK_RECIPIENT}`}
      >
        <p className="mt-1 text-xs text-muted-foreground">{threadMeta(thread)}</p>
      </PageHeader>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/60 bg-card">
        <FeedbackChat initial={thread} />
      </div>
    </div>
  );
}
