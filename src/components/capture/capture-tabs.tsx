"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { Cloud, Library, Mic, NotebookPen, Upload, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { SegmentedTabs } from "@/components/ui/segmented-control";

export type CaptureMode = "messy" | "voice" | "meeting" | "library" | "cloud";
/**
 * A tab on /capture. `"imports"` is not a capture mode: the import hub renders server-side on
 * `/capture?mode=imports`, so choosing it navigates instead of switching local state.
 */
export type CaptureTab = CaptureMode | "imports";

/** `"meeting"` is the recorder on /meetings, which hosts the same flow with no tabs. */
export const CAPTURE_MODES: ReadonlyArray<{ id: CaptureTab; label: string; blurb: string; icon: LucideIcon }> = [
  {
    id: "messy",
    icon: NotebookPen,
    label: "Messy notes",
    // The page's own opening line already covers this one.
    blurb: "",
  },
  {
    id: "voice",
    icon: Mic,
    label: "Voice",
    blurb: "Say who you met and what you agreed. Orbit writes it down and pulls out the people.",
  },
  {
    id: "library",
    icon: Library,
    label: "Notes library",
    blurb: "Drop a folder of meeting notes. Each file becomes its own meeting, with its own date and people.",
  },
  {
    id: "cloud",
    icon: Cloud,
    label: "Drive & OneDrive",
    blurb: "Pick meeting notes from Google Drive or OneDrive. Each becomes its own capture to review.",
  },
  {
    id: "imports",
    icon: Upload,
    label: "Imports",
    blurb: "",
  },
];

export function captureTabId(mode: CaptureTab) {
  return `capture-tab-${mode}`;
}

export function capturePanelId(mode: CaptureTab) {
  return `capture-panel-${mode}`;
}

/**
 * The ways in, as Orbit's one tab control (`SegmentedTabs`), with the tab/tabpanel wiring.
 *
 * Five tabs is tight on a narrow phone: the bar stretches to the width with equal tabs whose
 * labels never wrap, and it scrolls sideways once they cannot fit. Verify at 360px before
 * adding another.
 */
export function CaptureTabs({
  mode,
  onChange,
  disabled = false,
  showCloud = false,
  showImports = false,
}: {
  mode: CaptureTab;
  onChange: (mode: CaptureTab) => void;
  /** A job is in flight — switching would lose it. */
  disabled?: boolean;
  /** The Drive & OneDrive tab — only while the cloud-notes surface is live for this viewer. */
  showCloud?: boolean;
  /** The Imports tab — only while the `page.imports` surface is live for this viewer. */
  showImports?: boolean;
}) {
  return (
    <SegmentedTabs
      label="Capture mode"
      stretch
      disabled={disabled}
      value={mode}
      onChange={onChange}
      tabs={CAPTURE_MODES.filter((m) => (showCloud || m.id !== "cloud") && (showImports || m.id !== "imports")).map((m) => ({
        key: m.id,
        label: m.label,
        icon: <m.icon aria-hidden className="relative size-3.5 opacity-70" />,
        id: captureTabId(m.id),
        controls: capturePanelId(m.id),
        attrs: m.id === "voice" ? tourAnchor("capture.voice") : undefined,
      }))}
    />
  );
}

/**
 * The tab bar on `/capture?mode=imports`, where the capture flow is not mounted: any other
 * tab navigates back to it, opened on that mode.
 */
export function ImportsTabBar({ showCloud = false }: { showCloud?: boolean }) {
  const router = useRouter();
  return (
    <div className="space-y-2">
      <CaptureTabs
        mode="imports"
        showImports
        showCloud={showCloud}
        onChange={(next) => {
          if (next !== "imports") router.push(`/capture?mode=${next}`);
        }}
      />
    </div>
  );
}
