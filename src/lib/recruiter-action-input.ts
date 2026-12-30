/**
 * The input boundary of the recruiter Server Actions: logging a recruiter and editing your own
 * link to one (`src/actions/recruiters.ts`), and editing a recruiter outreach draft
 * (`src/actions/recruiter-messages.ts`).
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate `parseInput(schema, …)` runs before an action does anything: the
 * right keys (`.strict()`, so a key the app never sends is refused rather than carried along,
 * the audit H-01 lesson), the right types, bounded strings and lists, ids that are uuids, and
 * the closed sets (link statuses) taken from their own type.
 *
 * Two of these close writes that used to take whatever was posted: a link's `status` went
 * into the row unchecked, and `logRecruiter` accepted any `source`, so a browser could record a
 * hand-logged recruiter as found in Gmail, Outlook or chat. The form only ever sends "manual";
 * the other sources are written by server code (`logRecruiterForUser`), never through here.
 *
 * Value-level rules stay where they were and still run after this: the name must be a real
 * person's (`isRealHumanName`), a logged `recruiterId` must be one the viewer can see, and a
 * rating outside 1–5 is ignored. Pure (zod, constants and types only), so smoke tests can
 * import it without a database.
 */
import { z } from "zod";
import type { RecruiterLinkStatus } from "@/db/schema";
import { isUuid } from "@/lib/input/ids";
import { TEXT_LIMITS } from "@/lib/input/text";

/** The statuses a person may give their own link to a recruiter. */
export const RECRUITER_LINK_STATUSES = ["planned", "contacted", "active", "archived"] as const satisfies readonly RecruiterLinkStatus[];
type MissingStatus = Exclude<RecruiterLinkStatus, (typeof RECRUITER_LINK_STATUSES)[number]>;
/** Fails to compile when `RecruiterLinkStatus` gains a status this list does not name. */
const _everyStatusListed: [MissingStatus] extends [never] ? true : never = true;
void _everyStatusListed;

const status = z.enum(RECRUITER_LINK_STATUSES);
/** A short field on the form (name, firm, role, email, phone, a link). */
const field = z.string().max(TEXT_LIMITS.shortParagraph);
const notes = z.string().max(TEXT_LIMITS.notes);
/** The form offers 1–5; the writer ignores anything else, so only the type is checked here. */
const rating = z.number().finite();

/** `logRecruiter`: the log form, or logging an existing directory entry by id. */
export const logRecruiterInputSchema = z
  .object({
    fullName: field,
    firm: field.optional(),
    roleInterviewingFor: field.optional(),
    specialty: z.array(z.string().max(TEXT_LIMITS.listItem)).max(100).optional(),
    email: field.optional(),
    linkedinUrl: field.optional(),
    phone: field.optional(),
    status: status.optional(),
    notes: notes.optional(),
    personalRating: rating.optional(),
    /** Only "manual" crosses from a browser; the other sources are written by server code. */
    source: z.literal("manual").optional(),
    recruiterId: z.string().refine(isUuid, { message: "Not an id" }).optional(),
  })
  .strict();

/** `updateMyLink`: the link editor's status, notes and rating. */
export const recruiterLinkPatchSchema = z
  .object({
    status: status.optional(),
    notes: notes.nullable().optional(),
    personalRating: rating.nullable().optional(),
  })
  .strict();

/** `updateRecruiterDraft`: the compose workspace saves the subject or the body as it is edited. */
export const recruiterDraftPatchSchema = z
  .object({
    subject: z.string().max(TEXT_LIMITS.shortParagraph).optional(),
    body: z.string().max(TEXT_LIMITS.rawNotes).optional(),
  })
  .strict();
