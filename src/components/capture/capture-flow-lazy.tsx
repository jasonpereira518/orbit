"use client";

import dynamic from "next/dynamic";
import { createContext, useContext, type ComponentProps } from "react";
import { CaptureFormSkeleton, CapturePageSkeleton, MeetingCaptureSkeleton } from "@/components/loading/page-skeletons";
import type { CaptureFlow as CaptureFlowComponent } from "@/components/capture/capture-flow";

const CaptureFlow = dynamic(
  () => import("@/components/capture/capture-flow").then((m) => ({ default: m.CaptureFlow })),
  { loading: () => <CaptureLoading /> }
);

// `dynamic`'s `loading` component gets no props, so each placeholder learns what the real
// thing will show through context: whether the flow draws the page's header (/capture), and
// whether the Meetings card carries the AI-key notice (and so is ~90px taller).
const IntroHint = createContext(false);
function CaptureLoading() {
  return useContext(IntroHint) ? <CapturePageSkeleton /> : <CaptureFormSkeleton />;
}
const MeetingNoticeHint = createContext(false);
function MeetingsLoading() {
  return <MeetingCaptureSkeleton notice={useContext(MeetingNoticeHint)} />;
}
const MeetingsCaptureFlow = dynamic(
  () => import("@/components/capture/capture-flow").then((m) => ({ default: m.CaptureFlow })),
  { loading: () => <MeetingsLoading /> }
);

/** The capture form's code, fetched ahead of a click on anything that opens /capture. */
export function preloadCaptureFlow() {
  void import("@/components/capture/capture-flow").catch(() => {});
}

export function CaptureFlowLazy(props: ComponentProps<typeof CaptureFlowComponent>) {
  if (props.variant === "meetings") {
    return (
      <MeetingNoticeHint.Provider value={!props.hasApiKey || !props.canTranscribe}>
        <MeetingsCaptureFlow {...props} />
      </MeetingNoticeHint.Provider>
    );
  }
  return (
    <IntroHint.Provider value={Boolean(props.intro)}>
      <CaptureFlow {...props} />
    </IntroHint.Provider>
  );
}
