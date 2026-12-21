/**
 * What a job looks like: the icon that names what it is working on, and the tone it fills
 * with. Tones are Orbit's existing category colors only (no new hues). Outcome colors are
 * shared across jobs: done is gold, failed is destructive, stopped is muted.
 *
 * Class names are written out in full on purpose: Tailwind compiles only names it can see.
 */

export type JobTone = "connections" | "messages" | "calendar" | "scan" | "primary" | "gold";

export type JobIconKey =
  | "linkedin"
  | "google"
  | "microsoft"
  | "drive"
  | "contacts-file"
  | "messages"
  | "mail"
  | "calendar"
  | "page"
  | "people"
  | "planet"
  | "orbit";

export type JobVisual = { icon: JobIconKey; tone: JobTone };

/** Keyed by the background-job store's `kind`. */
const BY_KIND: Record<string, JobVisual> = {
  "connections-import": { icon: "linkedin", tone: "connections" },
  "linkedin_export-import": { icon: "linkedin", tone: "connections" },
  "linkedin-refresh": { icon: "linkedin", tone: "connections" },
  "google_contacts-import": { icon: "google", tone: "connections" },
  "outlook_contacts-import": { icon: "microsoft", tone: "connections" },
  "contacts_file-import": { icon: "contacts-file", tone: "connections" },
  "messages-import": { icon: "messages", tone: "messages" },
  "chat-import": { icon: "messages", tone: "messages" },
  "gmail-recruiter-scan": { icon: "google", tone: "messages" },
  "outlook-recruiter-scan": { icon: "microsoft", tone: "messages" },
  "calendar-import": { icon: "calendar", tone: "calendar" },
  "drive_docs-import": { icon: "drive", tone: "scan" },
  "capture-extract": { icon: "page", tone: "scan" },
  "scan-notes": { icon: "page", tone: "scan" },
  "capture-save": { icon: "people", tone: "primary" },
  "graph-refresh": { icon: "planet", tone: "gold" },
};

const FALLBACK: JobVisual = { icon: "orbit", tone: "primary" };

export function jobVisualFor(kind: string): JobVisual {
  return BY_KIND[kind] ?? FALLBACK;
}

export type ToneClasses = {
  /** The icon's color. */
  text: string;
  /** A ring's filled arc. */
  stroke: string;
  /** A ring's track. */
  track: string;
  /** A wide bar's fill. */
  fill: string;
  /** The tinted background of an icon tile, and a wide bar's track. */
  tile: string;
};

const TONES: Record<JobTone | "done" | "failed" | "stopped", ToneClasses> = {
  connections: {
    text: "text-import-connections",
    stroke: "stroke-import-connections",
    track: "stroke-import-connections/15",
    fill: "bg-import-connections",
    tile: "bg-import-connections/12",
  },
  messages: {
    text: "text-import-messages",
    stroke: "stroke-import-messages",
    track: "stroke-import-messages/15",
    fill: "bg-import-messages",
    tile: "bg-import-messages/12",
  },
  calendar: {
    text: "text-import-calendar",
    stroke: "stroke-import-calendar",
    track: "stroke-import-calendar/15",
    fill: "bg-import-calendar",
    tile: "bg-import-calendar/12",
  },
  scan: {
    text: "text-import-scan",
    stroke: "stroke-import-scan",
    track: "stroke-import-scan/15",
    fill: "bg-import-scan",
    tile: "bg-import-scan/12",
  },
  primary: {
    text: "text-primary",
    stroke: "stroke-primary",
    track: "stroke-primary/15",
    fill: "bg-primary",
    tile: "bg-primary/10",
  },
  gold: {
    text: "text-gold",
    stroke: "stroke-gold",
    track: "stroke-gold/20",
    fill: "bg-gold",
    tile: "bg-gold/15",
  },
  done: {
    text: "text-gold",
    stroke: "stroke-gold",
    track: "stroke-gold/20",
    fill: "bg-gold",
    tile: "bg-gold/15",
  },
  failed: {
    text: "text-destructive",
    stroke: "stroke-destructive",
    track: "stroke-destructive/15",
    fill: "bg-destructive",
    tile: "bg-destructive/10",
  },
  stopped: {
    text: "text-muted-foreground",
    stroke: "stroke-muted-foreground",
    track: "stroke-muted-foreground/20",
    fill: "bg-muted-foreground",
    tile: "bg-muted-foreground/10",
  },
};

export function toneClasses(tone: JobTone | "done" | "failed" | "stopped"): ToneClasses {
  return TONES[tone];
}
