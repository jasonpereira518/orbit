/**
 * The reasons of the person's Radar finds, which are the AI's, in what saving a find copied them into.
 * They come from a prompt that can have held mail, so they are left out where there is any.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db";
import { radarOpportunities } from "@/db/schema";
import { askMail, type AskMail } from "@/lib/assistants/account-mail";
import { cleanText } from "@/lib/input/text";

/** A letter, with its accents, or a digit. An apostrophe or a hyphen between two of them is part of the word. */
const IN_WORD = "[\\p{L}\\p{M}\\p{N}]";
/** Finds a reason wherever it stands by itself, and not as part of a longer word: "Founder" isn't in "Founders". */
function wholeWords(reason: string): RegExp {
  const at = (edge: string) => new RegExp(edge, "u").test(reason);
  const [before, after] = [at(`^${IN_WORD}`) ? `(?<!${IN_WORD}['’-]?)` : "", at(`${IN_WORD}$`) ? `(?!['’-]?${IN_WORD})` : ""];
  return new RegExp(`${before}${reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${after}`, "gu");
}

/** Takes the reasons of the person's Radar finds out of a text. One that holds none comes back as it was. */
async function reasonCutter(userId: string): Promise<(text: string) => string> {
  const db = await getDb();
  const finds = await db.selectDistinct({ why: radarOpportunities.why }).from(radarOpportunities).where(and(eq(radarOpportunities.userId, userId), isNotNull(radarOpportunities.why)));
  // Cleaned as notes and reminders are when they are written. Longest first, since one can begin like another.
  const reasons = finds.map(({ why }) => cleanText(why ?? "", Infinity).trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  return (text) => reasons.reduce((rest, why) => (rest.includes(why) ? rest.replace(wholeWords(why), "") : rest), text);
}

/**
 * These texts without the reasons of the person's Radar finds, where there is mail on the account. A
 * reason is the AI's, and saving a find copies it into a contact's notes or a reminder. The words
 * around it stay. Only an exact copy is known again, whatever became of the find.
 */
export async function withoutFindReasons(userId: string, texts: readonly (string | null)[], hasMail: AskMail = askMail(userId)): Promise<Array<string | null>> {
  if (!texts.some((text) => text?.trim())) return [...texts];
  const cut = await reasonCutter(userId);
  const left = texts.map((text) => text && cut(text));
  if (left.every((text, i) => text === texts[i]) || !(await hasMail())) return [...texts];
  return left.map((text, i) => (text === null || text === texts[i] ? text : text.replace(/\n{3,}/g, "\n\n").trim() || null));
}

/**
 * Of these people, whoever was saved from a Radar find, or has a find's reason in their notes, where
 * there is mail on the account. Notes used to go into a description's prompt with the reason in them.
 */
export async function savedFromFinds(userId: string, people: ReadonlyArray<{ id: string; source: string | null; notes: string | null }>, hasMail: AskMail): Promise<Set<string>> {
  const cut = people.some((person) => person.source !== "radar" && person.notes?.trim()) ? await reasonCutter(userId) : null;
  const found = people.filter(({ source, notes }) => source === "radar" || (notes && cut && cut(notes) !== notes));
  return new Set(found.length && (await hasMail()) ? found.map((person) => person.id) : []);
}
