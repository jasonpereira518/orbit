/**
 * Runtime validation for the extension API.
 *
 * Deliberate divergence from the rest of the codebase: server actions here are
 * not zod-validated, which is defensible because their only callers are the
 * app's own type-checked components. These endpoints are reachable over HTTP by
 * anything holding a session, so every field is validated at the boundary.
 * Please don't "clean this up" for consistency.
 *
 * Server-only — the extension imports `./contract.ts` (types) and never this.
 * Each schema's inferred type is asserted against the hand-written contract
 * type, so the two cannot drift silently.
 */

import { z } from "zod";
import type {
  ContactSearchResponse,
  EventRosterRequest,
  LogConnectionsRequest,
  ParseRequest,
  FollowUpRequest,
  LogInteractionRequest,
  PageContext,
  ReminderActionRequest,
  ResolveRequest,
  SaveActivityRequest,
  ScanMatchRequest,
  ScanSaveRequest,
  SaveContactRequest,
  StartersRequest,
} from "./contract";

/** Hard ceiling on a request body, checked before and after reading. */
export const MAX_BODY_BYTES = 64_000;
/** Page text is truncated to this before it ever reaches a prompt. */
export const MAX_RAW_TEXT_CHARS = 8_000;

/** Compile-time proof that a schema matches its contract type in both directions. */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

const httpsUrl = z
  .string()
  .trim()
  .max(2_048)
  .refine((value) => {
    try {
      // Only https — these URLs are stored, and photoUrl is later fetched
      // server-side by the avatar pipeline, so anything else is an SSRF vector.
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  }, "must be an https URL");

const shortText = z.string().trim().max(500);
const freeText = z.string().max(20_000);
const isoDate = z.string().trim().max(40);

const extractedField = z
  .object({
    value: z.string().max(2_048),
    source: z.string().max(64),
    confidence: z.enum(["high", "medium", "low"]),
  })
  .nullable();

const pageIdentitySchema = z.object({
  name: extractedField,
  headline: extractedField,
  title: extractedField,
  company: extractedField,
  location: extractedField,
  school: extractedField,
  email: extractedField,
  handle: extractedField,
  profileUrl: extractedField,
  photoUrl: extractedField,
});

/**
 * Sized to the body cap: a guest with a profile link is ~100 bytes on the wire, so 400 of them
 * leave room under MAX_BODY_BYTES. The adapter sends the first 400 and says it cut the rest.
 */
export const MAX_ROSTER_GUESTS = 400;

export const pageContextSchema = z.object({
  schemaVersion: z.literal(1),
  site: z.enum(["linkedin", "x", "gmail", "luma", "partiful", "generic"]),
  adapterVersion: z.string().max(32),
  kind: z.enum(["person", "thread", "list", "company", "post", "unknown"]),
  url: z.string().trim().max(2_048),
  sourceUrl: z.string().trim().max(2_048),
  capturedAt: isoDate,
  identity: pageIdentitySchema,
  candidates: z
    .array(
      z.object({
        name: z.string().max(200),
        profileUrl: z.string().max(2_048).optional(),
        subtitle: z.string().max(300).optional(),
      })
    )
    // 10 on a search or network list; 25 on Connections, for "Log at an event".
    .max(25)
    .optional(),
  roster: z
    .object({
      title: z.string().trim().max(300),
      guests: z
        .array(
          z.object({
            name: z.string().max(200),
            profileUrl: z.string().max(2_048).optional(),
            subtitle: z.string().max(300).optional(),
          })
        )
        .max(MAX_ROSTER_GUESTS),
    })
    .optional(),
  text: z.object({
    // The outer bound catches abuse; the transform handles the normal case of a
    // big-but-legitimate profile. Truncate rather than reject — a 200KB DOM
    // dump should still produce starters.
    blob: z
      .string()
      .max(200_000)
      .transform((value) => value.slice(0, MAX_RAW_TEXT_CHARS)),
    truncated: z.boolean(),
    charCount: z.number().int().nonnegative(),
    fromSelection: z.boolean(),
    postBody: z.string().max(4000).optional(),
  }),
  warnings: z.array(z.string().max(64)).max(20),
});

export const resolveRequestSchema = z.object({
  page: pageContextSchema,
  contactId: z.uuid().optional(),
});

export const parseRequestSchema = z.object({
  page: pageContextSchema,
});

export const eventRosterRequestSchema = z.object({
  page: pageContextSchema,
});

/** MAX_LOGGED_CONNECTIONS (lib/extension/log-connections.ts): the debrief's guest cap. */
export const logConnectionsRequestSchema = z.object({
  eventId: z.uuid(),
  people: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        profileUrl: z.string().max(2_048).optional(),
        subtitle: z.string().max(300).optional(),
      })
    )
    .min(1)
    .max(25),
});

export const startersRequestSchema = z.object({
  contactId: z.uuid().nullish(),
  page: pageContextSchema,
  limit: z.number().int().min(1).max(5).optional(),
  channel: z.enum(["linkedin", "email"]).optional(),
});

const followUpSchema = z.union([
  z.object({ at: isoDate.nullable() }),
  z.object({ inDays: z.number().int().min(0).max(3_650) }),
]);

const inlineNoteSchema = z.object({
  rawNotes: freeText,
  interactionType: z.string().trim().max(40).optional(),
  interactionDate: isoDate.optional(),
});

const saveContactFieldsSchema = z.object({
  fullName: z.string().trim().min(1).max(200),
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
  company: z.string().trim().max(200).optional(),
  title: z.string().trim().max(200).optional(),
  location: z.string().trim().max(200).optional(),
  school: z.string().trim().max(200).optional(),
  email: z.email().max(320).optional(),
  phone: z.string().trim().max(40).optional(),
  linkedinUrl: httpsUrl.optional(),
  xHandle: z.string().trim().max(64).optional(),
  website: httpsUrl.optional(),
  photoUrl: httpsUrl.optional(),
  relationshipScore: z.number().int().min(1).max(5).optional(),
  metContext: z.string().trim().max(40).optional(),
  howMet: z.string().trim().max(500).optional(),
  dateMet: isoDate.optional(),
  notes: freeText.optional(),
  aiSummary: z.string().trim().max(1200).optional(),
  tagNames: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  keyFacts: z.array(shortText).max(50).optional(),
  sharedInterests: z.array(shortText).max(50).optional(),
});

export const saveContactRequestSchema = z
  .object({
    mode: z.enum(["create", "merge"]),
    contactId: z.uuid().optional(),
    page: pageContextSchema,
    fields: saveContactFieldsSchema,
    note: inlineNoteSchema.optional(),
    followUp: followUpSchema.optional(),
    force: z.boolean().optional(),
  })
  .refine((body) => body.mode !== "merge" || Boolean(body.contactId), {
    message: "contactId is required when mode is 'merge'",
    path: ["contactId"],
  });

export const logInteractionRequestSchema = z.object({
  contactId: z.uuid(),
  rawNotes: freeText.refine((value) => value.trim().length > 0, "must not be empty"),
  interactionType: z.string().trim().max(40).optional(),
  interactionDate: isoDate.optional(),
  followUp: followUpSchema.optional(),
});

export const followUpRequestSchema = z.intersection(
  z.object({
    contactId: z.uuid(),
    reminderId: z.uuid().optional(),
    title: z.string().trim().max(200).optional(),
  }),
  followUpSchema
);

/**
 * An Undo comes back from the browser, so it may say only what Done can have said: the app's
 * own rules (`validCompletionSnapshot` in src/actions/reminders.ts), and "pending" alone,
 * because Done offers an Undo for nothing else. Whose rows it names is `reopenReminder`'s check.
 * (`: boolean` stops TypeScript narrowing the statuses below the contract's `string`.)
 */
const reminderCompletionSchema = z.strictObject({
  reminderId: z.uuid(),
  previousStatus: z.string().refine((status): boolean => status === "pending", "must be pending"),
  closedActionItemIds: z.array(z.uuid()).max(500),
  clearedFollowUp: z
    .strictObject({
      contactId: z.uuid(),
      previousNextFollowUpAt: z.iso.datetime(),
      previousFollowUpStatus: z
        .string()
        .nullable()
        .refine((status): boolean => status === null || status === "none" || status === "pending", "must be none or pending"),
    })
    .optional(),
});

export const reminderActionRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("complete"), reminderId: z.uuid() }),
  z.object({ action: z.literal("reopen"), completion: reminderCompletionSchema }),
]);

export const saveActivityRequestSchema = z.object({
  contactId: z.uuid(),
  excerpt: z.string().trim().min(1).max(4000),
  url: z.string().trim().max(2000).nullish(),
  seenAt: z.iso.datetime().nullish(),
});

export const scanMatchRequestSchema = z.object({
  authors: z.array(z.string().trim().min(1).max(500)).min(1).max(25),
});

export const scanSaveRequestSchema = z.object({
  posts: z
    .array(
      z.object({
        authorProfileUrl: z.string().trim().min(1).max(500),
        excerpt: z.string().trim().min(1).max(1000),
        url: z.string().trim().max(2000).nullish(),
      })
    )
    .min(1)
    .max(25),
});

/* Drift guards. If a schema and its contract type diverge, these stop compiling. */
const _resolve: Exact<z.infer<typeof resolveRequestSchema>, ResolveRequest> = true;
const _page: Exact<z.infer<typeof pageContextSchema>, PageContext> = true;
const _parse: Exact<z.infer<typeof parseRequestSchema>, ParseRequest> = true;
const _roster: Exact<z.infer<typeof eventRosterRequestSchema>, EventRosterRequest> = true;
const _connections: Exact<z.infer<typeof logConnectionsRequestSchema>, LogConnectionsRequest> = true;
const _starters: Exact<z.infer<typeof startersRequestSchema>, StartersRequest> = true;
const _save: Exact<z.infer<typeof saveContactRequestSchema>, SaveContactRequest> = true;
const _log: Exact<z.infer<typeof logInteractionRequestSchema>, LogInteractionRequest> = true;
const _followUp: Exact<z.infer<typeof followUpRequestSchema>, FollowUpRequest> = true;
const _reminder: Exact<z.infer<typeof reminderActionRequestSchema>, ReminderActionRequest> = true;
const _activity: Exact<z.infer<typeof saveActivityRequestSchema>, SaveActivityRequest> = true;
const _scanMatch: Exact<z.infer<typeof scanMatchRequestSchema>, ScanMatchRequest> = true;
const _scanSave: Exact<z.infer<typeof scanSaveRequestSchema>, ScanSaveRequest> = true;
void [_resolve, _page, _parse, _roster, _connections, _starters, _save, _log, _followUp, _reminder, _activity, _scanMatch, _scanSave];

export type { ContactSearchResponse };
