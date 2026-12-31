"use client";

import dynamic from "next/dynamic";
import { createContext, useContext, useState, type ComponentProps } from "react";
import { CaptureFormSkeleton, MeetingCaptureSkeleton } from "@/components/loading/page-skeletons";
import type { CaptureFlow as CaptureFlowComponent } from "@/components/capture/capture-flow";
import { lazyModule, useHydrating } from "@/lib/lazy-module";

type CaptureFlowProps = ComponentProps<typeof CaptureFlowComponent>;

const captureFlow = lazyModule(() => import("@/components/capture/capture-flow"));

/** The capture form's code, fetched ahead of a click on anything that opens /capture. */
export const preloadCaptureFlow = captureFlow.preload;

// For a hard load only: the server renders the real form into the page, which `dynamic` can do
// and `lazyModule` cannot.
const CaptureFlow = dynamic(
  () => import("@/components/capture/capture-flow").then((m) => ({ default: m.CaptureFlow })),
  { loading: () => <CaptureFormSkeleton /> }
);

// `dynamic`'s `loading` component gets no props, so the Meetings placeholder learns whether
// the real card will carry the AI-key notice (and so be ~90px taller) through context.
const MeetingNoticeHint = createContext(false);
function MeetingsLoading() {
  return <MeetingCaptureSkeleton notice={useContext(MeetingNoticeHint)} />;
}
const MeetingsCaptureFlow = dynamic(
  () => import("@/components/capture/capture-flow").then((m) => ({ default: m.CaptureFlow })),
  { loading: () => <MeetingsLoading /> }
);

const needsNotice = (props: CaptureFlowProps) => !props.hasApiKey || !props.canTranscribe;

/** Opened by a click inside the app: no Suspense, so preloaded code shows at once. */
function OpenedInApp(props: CaptureFlowProps) {
  const loaded = captureFlow.useModule();
  if (loaded) return <loaded.CaptureFlow {...props} />;
  return props.variant === "meetings" ? (
    <MeetingCaptureSkeleton notice={needsNotice(props)} />
  ) : (
    <CaptureFormSkeleton />
  );
}

export function CaptureFlowLazy(props: CaptureFlowProps) {
  // Decided once per mount: swapping between the two later would drop what was typed.
  const hydrating = useHydrating();
  const [hardLoad] = useState(hydrating);
  if (!hardLoad) return <OpenedInApp {...props} />;
  if (props.variant === "meetings") {
    return (
      <MeetingNoticeHint.Provider value={needsNotice(props)}>
        <MeetingsCaptureFlow {...props} />
      </MeetingNoticeHint.Provider>
    );
  }
  return <CaptureFlow {...props} />;
}
