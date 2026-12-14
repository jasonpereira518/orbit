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

export const drivePicksInputSchema = z
  .array(
    z
      .object({
        id: z.string().max(500),
        name: z.string().max(2_000).optional(),
        mimeType: z.string().max(200).optional(),
        modifiedTime: z.string().max(64).optional(),
      })
      .strict()
  )
  .max(PICKS_CEILING);
