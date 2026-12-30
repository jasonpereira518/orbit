import { z } from "zod";
import { MAX_APPEND_ROWS, SESSION_MAX_CHARS, type ChatSource } from "@/lib/conversations/types";

/**
 * What the browser may send to the chat-import actions (`src/actions/chat-imports.ts`), and the
 * schemas `src/lib/chat-import-preview.ts` re-checks the same data with.
 *
 * The action schemas are strict (`strictObject`): a key the app never sends is refused at the
 * boundary rather than carried along, the audit H-01 lesson. The library keeps its own checks
 * and messages behind them ("that upload chunk was the wrong size", the per-source row schema).
 */

/** What the browser may send to `beginChatImport`. */
export const beginChatImportSchema = z.object({
  source: z.enum(["whatsapp", "imessage"]),
  fileName: z.string(),
  selfNames: z.array(z.string()),
});

const isoDate = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)), "not a date");

/** Generous: preview labels are raw export text; `conversationToRows` trims them for staging. */
const previewParticipantShape = {
  key: z.string().max(1_000),
  displayName: z.string().max(1_000),
  phoneE164: z.string().max(20).nullable(),
  email: z.string().max(254).nullable(),
};
const previewConversationShape = {
  key: z.string().max(300),
  source: z.enum(["whatsapp", "imessage"]),
  title: z.string().max(1_000),
  titleFromFile: z.boolean().optional(),
  isGroup: z.boolean(),
  messageCount: z.number().int().nonnegative(),
  chars: z.number().int().nonnegative(),
  firstAt: z.string().max(40),
  lastAt: z.string().max(40),
};
const MAX_PREVIEW_CONVERSATIONS = 5_000;
const MAX_PREVIEW_PARTICIPANTS = 1_100;

/** The library's check (`buildChatPreview`): unknown keys are dropped, as they always were. */
export const chatPreviewSchema = z
  .array(
    z.object({
      ...previewConversationShape,
      participants: z.array(z.object(previewParticipantShape)).max(MAX_PREVIEW_PARTICIPANTS),
    }),
  )
  .max(MAX_PREVIEW_CONVERSATIONS);

/** `previewChatConversations`: the same shape, strict. */
export const chatPreviewInputSchema = z
  .array(
    z.strictObject({
      ...previewConversationShape,
      participants: z.array(z.strictObject(previewParticipantShape)).max(MAX_PREVIEW_PARTICIPANTS),
    }),
  )
  .max(MAX_PREVIEW_CONVERSATIONS);

/**
 * Rule: mirrors `ChatConversationRowPayload`. Strict, so nothing beyond the payload's own
 * fields is stored in the job row's jsonb.
 */
export function chatRowSchema(source: ChatSource) {
  return z.strictObject({
    kind: z.literal("chat_conversation"),
    source: z.literal(source),
    conversationKey: z.string().min(1).max(300),
    isGroup: z.boolean(),
    title: z.string().max(200),
    participant: z.strictObject({
      key: z.string().min(1).max(300),
      displayName: z.string().max(200),
      phoneE164: z.string().regex(/^\+\d{7,15}$/).nullable(),
      email: z.string().max(254).nullable(),
    }),
    resolvedContactId: z.uuid().nullable().optional(),
    createIfUnmatched: z.boolean(),
    sessions: z
      .array(
        z.strictObject({
          startAt: isoDate,
          endAt: isoDate,
          messageCount: z.number().int().nonnegative(),
          direction: z.enum(["in", "out"]).nullable(),
          transcript: z.string().max(SESSION_MAX_CHARS),
        }),
      )
      .max(5_000),
  });
}

/**
 * `appendChatRows`: one chunk of staged rows, of either source. Which source the import is
 * comes from its row, so the library checks each row again against that one.
 */
export const chatAppendRowsInputSchema = z
  .array(z.union([chatRowSchema("whatsapp"), chatRowSchema("imessage")]))
  .min(1)
  .max(MAX_APPEND_ROWS);
