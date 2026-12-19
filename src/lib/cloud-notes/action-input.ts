/**
 * The input boundary of the cloud-notes picker Server Actions (`src/actions/cloud-notes.ts`):
 * listing Drive / OneDrive docs, their thumbnails, a peek, and extracting the picked ones.
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate `parseInput(schema, …)` runs before anything else, the sign-in
 * check included: the right keys (`.strict()`, so a key the picker never sends is refused, the
 * audit H-01 lesson), the right types, a known provider, bounded strings and lists.
 *
 * Value-level rules stay where they were and still run after this, with their own messages:
 * file ids are matched against `FILE_ID` (extract drops a bad one, the peek and thumbnails
 * refuse it), names are cut to 300 characters, only an https `webUrl` is kept, a batch id must
 * match `BATCH_ID`, and extract still says "Pick up to 25 docs at a time". The ceilings here sit
 * well above those, so only what no picker produces gets the generic refusal.
 *
 * Pure (zod and constants only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import { CLOUD_PROVIDERS, type CloudProvider } from "@/lib/cloud-files";

const provider = z.enum(CLOUD_PROVIDERS as [CloudProvider, ...CloudProvider[]]);
const fileId = z.string().max(500);
const fileName = z.string().max(2_000);
/** Docs one request may name. Thumbnails are cut to a page and extract has its own cap below this. */
const FILES_CEILING = 200;

/** A doc as the picker names it to the thumbnail and peek actions. */
const fileRef = z.object({ id: fileId, name: fileName }).strict();

export const listCloudNoteFilesInputSchema = z
  .object({
    provider,
    query: z.string().max(1_000).optional(),
    pageToken: z.string().max(4_000).nullish(),
  })
  .strict();

export const cloudNoteThumbnailsInputSchema = z
  .object({ provider, files: z.array(fileRef).max(FILES_CEILING) })
  .strict();

export const previewCloudNoteInputSchema = z.object({ provider, file: fileRef }).strict();

export const extractCloudNotesInputSchema = z
  .object({
    provider,
    files: z
      .array(
        z
          .object({
            id: fileId,
            name: fileName,
            webUrl: z.string().max(4_000).nullish(),
            modifiedTime: z.string().max(64).nullish(),
          })
          .strict()
      )
      .max(FILES_CEILING),
    batchGroupId: z.string().max(200),
  })
  .strict();
