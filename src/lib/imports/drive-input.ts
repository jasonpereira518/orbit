/**
 * The input boundary of `startDriveImport` (`src/actions/drive.ts`): the docs a person picked in
 * the Google Picker (`PickedDriveFile`, built in `@/lib/imports/google-picker`).
 *
 * A Server Action is a public POST endpoint, so its argument is whatever got posted. This is the
 * SHAPE gate `parseInput(schema, …)` runs first: a list of `.strict()` objects (a key the Picker
 * mapping never produces is refused, the audit H-01 lesson) with string fields of bounded length.
 *
 * Value-level rules stay in `validatePicks` (`@/lib/drive-import-processor`) and still run after
 * this: the id must be a Drive id, a blank name becomes "Untitled", a bad time becomes now, and
 * more than `MAX_DRIVE_FILES_PER_IMPORT` picks still gets "Pick up to 25 files at a time". The
 * list ceiling here is far above that, so a person who over-picks keeps that message.
 *
 * Pure (zod only), so smoke tests can import it without a database.
 */
import { z } from "zod";

const PICKS_CEILING = 1_000;

const drivePick = z
  .object({
    id: z.string().max(500),
    name: z.string().max(2_000).optional(),
    mimeType: z.string().max(200).optional(),
    modifiedTime: z.string().max(64).optional(),
  })
  .strict();

export const drivePicksInputSchema = z.array(drivePick).max(PICKS_CEILING);

/**
 * `queueDriveCapture` (`src/actions/capture-drive.ts`): one picked doc, the batch id the browser
 * minted for the pick, and the "capture it again" flag. The same pick shape as the import; the
 * action still checks that the id is a Drive id, the type is a Doc or Slides deck and the batch
 * id is well formed, with its own messages.
 */
export const driveCaptureInputSchema = z.strictObject({
  // The name labels the job and the "is empty" message, so a capture needs one; the Picker
  // mapping always sends it.
  file: drivePick.extend({ name: z.string().max(2_000), mimeType: z.string().max(200) }),
  batchGroupId: z.string().max(200),
  force: z.boolean().optional(),
});
