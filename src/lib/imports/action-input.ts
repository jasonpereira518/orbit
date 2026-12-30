/**
 * The input boundary of the import Server Actions in `src/actions/imports.ts` that take
 * objects: the "about you" LinkedIn files, the calendar import, and the import history.
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate `parseInput(schema, …)` runs before an action does anything: the
 * right keys (`strictObject`, so a key the app never sends is refused rather than carried
 * along, the audit H-01 lesson), the right types, and bounded strings and lists.
 *
 * Value rules stay where they were and still run after this, with their own messages: a file
 * over the import ceiling is "too large to import", a "you" file Orbit can't read says so,
 * the history clamps its page. So the text ceilings here sit ABOVE those caps — twice them —
 * and only a payload no file picker produces gets the generic refusal instead.
 *
 * Pure (zod and constants only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import type { YouTarget } from "@/lib/linkedin-you-shape";

/**
 * Import actions parse the whole file in memory and then explode it into job rows, so the
 * only thing standing between a signed-in account and a function OOM is this ceiling. A
 * LinkedIn export is ~15 MB at the 30,000-connection maximum; 5M characters is a wide margin
 * over that and far below what would threaten the instance.
 */
export const MAX_IMPORT_TEXT_CHARS = 5_000_000;

/** Far above any real Profile/Positions/Skills/alerts file; stops a pasted multi-megabyte blob. */
export const MAX_YOU_FILE_CHARS = 2_000_000;

/** Past the action's own size check, so an oversized file still gets that check's message. */
const ceiling = (cap: number) => cap * 2;

/** Every "about you" target, exhaustively: a target added to `YouTarget` must be added here. */
const YOU_TARGETS: Record<YouTarget, true> = {
  linkedin_profile: true,
  linkedin_positions: true,
  linkedin_skills: true,
  linkedin_alerts: true,
  linkedin_education: true,
};

/** `applyLinkedInYou`: the file again, and the preview's keys the person left ticked. */
export const applyLinkedInYouInputSchema = z.strictObject({
  target: z.enum(Object.keys(YOU_TARGETS) as [YouTarget, ...YouTarget[]]),
  text: z.string().max(ceiling(MAX_YOU_FILE_CHARS)),
  // A preview offers a handful of field keys (`profile.headline`, `role`, `skills`, …).
  keys: z.array(z.string().max(200)).max(100),
});

const calendarKind = z.enum(["ics", "csv"]);

/** `previewCalendarImport`. */
export const previewCalendarImportInputSchema = z.strictObject({
  kind: calendarKind,
  text: z.string().max(ceiling(MAX_IMPORT_TEXT_CHARS)),
});

/** `confirmCalendarImport`, as the import runner (`import-job-runner.ts`) sends it. */
export const confirmCalendarImportInputSchema = z.strictObject({
  kind: calendarKind,
  text: z.string().max(ceiling(MAX_IMPORT_TEXT_CHARS)),
  fileName: z.string().max(1_000),
  createFollowUps: z.boolean().optional(),
});

/**
 * `listImports`. The action has always been lenient about VALUES (it clamps the page, skips a
 * type name over 64 characters and keeps the first ten), and still is; this bounds the shape.
 */
export const listImportsInputSchema = z
  .strictObject({
    limit: z.number().optional(),
    offset: z.number().optional(),
    importTypes: z.array(z.string().max(200)).max(100).optional(),
  })
  .optional();
