/**
 * The input boundary of the account-connection Server Actions: Gmail and Outlook
 * (`src/actions/gmail.ts`, `src/actions/outlook.ts`), Granola (`src/actions/granola.ts`) and
 * Notion (`src/actions/notion.ts`).
 *
 * A Server Action is a public POST endpoint, so its arguments are whatever got posted. These
 * schemas are the SHAPE gate `parseInput(schema, …)` runs before an action does anything: the
 * right keys (`.strict()`, so a key the app never sends is refused rather than carried along,
 * the audit H-01 lesson), the right types, bounded strings and lists, and the closed sets
 * (connection purposes, recruiting cycles, Notion person fields) taken from their own constants.
 *
 * Value-level rules stay where they were and still run after this: `returnTo` is still reduced
 * to a same-origin path by `safeReturnPath`, a purpose list still has to name at least one
 * purpose, and the Granola note, Notion page and batch ids are still matched against their own
 * patterns, which answer with a message a person can act on. Ceilings here sit well above those
 * patterns, so only what no screen produces gets the generic refusal.
 *
 * Pure (zod and constants only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import type { NotionPersonField } from "@/db/schema";
import { GOOGLE_PURPOSES } from "@/lib/google-scopes";
import { MICROSOFT_PURPOSES } from "@/lib/microsoft-scopes";
import type { RecruitingCycle } from "@/lib/recruiter-scan-state";

/** A same-origin path the person comes back to; `safeReturnPath` still checks it. */
const returnTo = z.string().max(2_048);
/** More purposes than any entry point asks for at once, with room to spare. */
const PURPOSES_MAX = 20;

export const startGmailOAuthInputSchema = z
  .object({
    purpose: z.enum(GOOGLE_PURPOSES).optional(),
    purposes: z.array(z.enum(GOOGLE_PURPOSES)).max(PURPOSES_MAX).optional(),
    returnTo: returnTo.optional(),
  })
  .strict();

export const startOutlookOAuthInputSchema = z
  .object({
    purpose: z.enum(MICROSOFT_PURPOSES).optional(),
    purposes: z.array(z.enum(MICROSOFT_PURPOSES)).max(PURPOSES_MAX).optional(),
    returnTo: returnTo.optional(),
  })
  .strict();

/** `disconnectGmail` / `disconnectOutlook`: whether to delete what the connection brought in. */
/** `startOpenRouterConnect`: where to come back to; `safeReturnPath` reduces it to a same-origin path. */
export const startOpenRouterConnectInputSchema = z.object({ returnTo: returnTo.optional() }).strict();

export const disconnectInputSchema = z.object({ alsoDelete: z.boolean().optional() }).strict();

/** Every recruiting cycle the scan can start from (`getRecruitingCycleStartDate`). */
export const RECRUITING_CYCLES = ["current", "july", "august", "january"] as const satisfies readonly RecruitingCycle[];
// Compile-time: a cycle added to `RecruitingCycle` without being listed here fails the build.
type MissingCycle = Exclude<RecruitingCycle, (typeof RECRUITING_CYCLES)[number]>;
const _everyCycleListed: [MissingCycle] extends [never] ? true : never = true;
void _everyCycleListed;

/** `startGmailRecruiterScan` / `startOutlookRecruiterScan`: optional, as the Scan button sends nothing. */
export const recruiterScanInputSchema = z
  .object({ cycle: z.enum(RECRUITING_CYCLES).optional() })
  .strict()
  .optional();

/** Ids the pickers send. The actions still match them against their own patterns. */
const pickedId = z.string().max(200);

export const queueGranolaCaptureInputSchema = z
  .object({ noteId: pickedId, batchGroupId: pickedId })
  .strict();

export const queueNotionPageInputSchema = z
  .object({ pageId: pickedId, batchGroupId: pickedId })
  .strict();

/** The contact fields a Notion database column can fill, in the order the settings form lists them. */
export const NOTION_PERSON_FIELDS = [
  "fullName",
  "email",
  "phone",
  "linkedinUrl",
  "company",
  "title",
  "location",
  "notes",
] as const satisfies readonly NotionPersonField[];
type MissingNotionField = Exclude<NotionPersonField, (typeof NOTION_PERSON_FIELDS)[number]>;
const _everyNotionFieldListed: [MissingNotionField] extends [never] ? true : never = true;
void _everyNotionFieldListed;

/** Notion property ids are short opaque strings; the action still drops any over 64 characters. */
const columnId = z.string().max(500);

/** `setNotionDatabase`: the database and its column mapping, or null to stop syncing. */
export const setNotionDatabaseInputSchema = z
  .object({
    dataSourceId: pickedId,
    title: z.string().max(2_000).optional(),
    mapping: z
      .object(
        Object.fromEntries(NOTION_PERSON_FIELDS.map((f) => [f, columnId.optional()])) as Record<
          NotionPersonField,
          z.ZodOptional<typeof columnId>
        >
      )
      .strict(),
  })
  .strict()
  .nullable();
