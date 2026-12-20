/**
 * Does a picked Drive file look like notes about people?
 *
 * Name and metadata only — the Picker hands us nothing else without reading the file, and
 * reading it before the person has chosen would mean spending their AI key on files they
 * are about to deselect. So this is deliberately simple, and wrong in the direction of
 * asking: a doc it isn't sure about is shown unticked, never hidden.
 */
export const DRIVE_MIME = {
  doc: "application/vnd.google-apps.document",
  slides: "application/vnd.google-apps.presentation",
} as const;

export type PickedDriveFile = {
  id: string;
  name: string;
  mimeType: string;
  /** ISO timestamp — the Picker's `lastEditedUtc`, converted. */
  modifiedTime: string;
};

export type NameTier = "strong" | "weak" | "negative" | "bot" | "neutral";

type Rule = [RegExp, string];

const AUTO = "The name looks auto-generated";

/** The text-file extensions OneDrive names carry (`cloud-files` admits only these). */
const FILE_EXTENSION = /\.(?:docx|txt|md|vtt)$/i;

const TEMPLATE: Rule[] = [[/\btemplate\b/i, "Looks like a template"]];

/** What a transcript has to be tied to before it is strong: a meeting, a call or the tool that took it down. */
const TRANSCRIPT_OF = "(?:meeting|call|interview|zoom|teams|meet|chat|otter(?:\\.ai)?|fireflies(?:\\.ai)?)";

const STRONG: Rule[] = [
  [/\bnotes\s+by\s+(gemini|otter|fireflies|fathom|read)\b/i, "Named like AI meeting notes"],
  [/\bGMT\d{8}-\d{6}(?!\d)/, "Named like a Zoom recording"],
  // Either order: "Zoom transcript", "Transcript - Teams call", "Transcript of my call with Ana".
  [
    new RegExp(`\\b${TRANSCRIPT_OF}[\\s_-]*transcript\\b|\\btranscript\\s*[-–—:_]?\\s*(?:of\\s+(?:the\\s+|a\\s+|my\\s+)?)?${TRANSCRIPT_OF}\\b|\\.transcript\\.vtt$`, "i"),
    "Named like a meeting transcript",
  ],
  [/\bwhatsapp\s+chat\b/i, "Named like a chat export"],
  [/\b1\s*:\s*1\b|\b1on1\b|\bone[\s-]on[\s-]one\b/i, "Named like a 1:1"],
  [/\bmeeting\s+(notes|minutes|recap|summary)\b/i, "Named like meeting notes"],
  [/\S\s*<>\s*\S/, "Named after two people"],
];

/**
 * A title that is only a date: "2026-10-03", "10/03/2026", "Oct 3", "Fri, Oct 3, 2026", with an
 * optional time. People name meeting notes this way, so it is weak, never bot.
 */
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
const DATE =
  `(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,?\\s+)?` +
  `(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|\\d{1,2}/\\d{1,2}|${MONTH}\\s+${DAY}(?:,?\\s+\\d{4})?|${DAY}\\s+${MONTH}(?:,?\\s+\\d{4})?)` +
  `(?:[\\s_T]+\\d{1,2}[:.]\\d{2}(?:[:.]\\d{2})?)?`;

const BOT: Rule[] = [
  [/^untitled(\s+(document|presentation|spreadsheet|form))?(\s*\(\d+\))?$/i, AUTO],
  [/^copy of\s+untitled\b/i, AUTO],
  [/^(document|presentation|spreadsheet)\s*\d*$/i, AUTO],
  [/^new\s+(?:microsoft\s+(?:word|powerpoint|excel)\s+|text\s+)?(document|presentation|spreadsheet|worksheet)(\s*\(\d+\))?$/i, AUTO],
  [/^(img|pxl|dsc|mvimg|vid)[_-]?\d{4,}([_-]\d+)*(\.\w+)?$/i, "The name looks like a camera file"],
  [/^scan\b/i, "The name looks like a scan"],
  [/^export[_-]?\d/i, AUTO],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, AUTO],
  [/^[0-9a-f]{16,}$/i, AUTO],
  [/^recording\s*\d*$/i, AUTO],
  // Digits and punctuation, unless that is a date or a "1-1" (both weak).
  [new RegExp(`^(?!(?:${DATE}|1\\s*-\\s*1)$)[\\d\\s\\-_.:/()]+$`, "i"), "The name is only digits"],
];

const WEAK: Rule[] = [
  [/\b(debrief|interview)\b/i, "Named like an interview debrief"],
  [/\b(standup|stand-up|sync|retro|meeting|call)\b/i, "Named like meeting notes"],
  [/\b(coffee|catch[\s-]?up|intro)\b/i, "Named like a conversation"],
  [/\bnotes?\b/i, "Named like notes"],
  // "1-1 with Priya", but not a run like "1-1-2026".
  [/(?<![\d-])1\s*-\s*1(?![\d-])/, "Named like a 1:1"],
  [/\btranscript\b/i, "Named like a transcript"],
  [/\b(?:[Ww]ith|[Ww]\/)\s*\p{Lu}/u, "Named after a person"],
  [/\S\s*\/\s*\S/, "Named after two people"],
  [new RegExp(`^${DATE}$`, "i"), "Has a date in the name"],
  [/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/, "Has a date in the name"],
];

/** Checked on the name with its extension: ".vtt" alone is a transcript format, not proof of a meeting. */
const WEAK_EXTENSION: Rule[] = [[/\.vtt$/i, "Named like a transcript"]];

const OTHER_NEGATIVE: Rule[] = [
  [/(?<!\p{L})(?:r[eé]sum[eé]|cv)(?!\p{L})/iu, "Looks like a résumé"],
  [/\b(invoice|receipt)\b/i, "Looks like finance, not notes"],
];

function firstWhy(rules: Rule[], text: string): string | undefined {
  return rules.find(([re]) => re.test(text))?.[1];
}

/** A bot name, or "Copy of" one ("Copy of Document1"). "Copy of Coffee w/ Marco" is not. */
function botWhy(name: string): string | undefined {
  const copy = /^copy of\s+(.+)$/i.exec(name);
  return firstWhy(BOT, name) ?? (copy ? botWhy(copy[1]) : undefined);
}

/**
 * The name alone, in five tiers. Precedence: template (negative) > strong > bot > weak > other
 * negatives (résumé, invoice, receipt) > neutral. Template and strong read the whole name, so
 * ".transcript.vtt" counts; the rest read it without a OneDrive extension, so "Document1.docx" is
 * bot. Bot comes before weak, so "Scan 3 Oct 2026" is bot; a title that is only a date is weak.
 * Weak comes before the other negatives, so "Resume review with Prof. Kim" goes to the AI.
 */
export function triageName(rawName: string): { tier: NameTier; why: string } {
  const raw = rawName.trim();
  const name = raw.replace(FILE_EXTENSION, "").trim();
  if (!name) return { tier: "bot", why: AUTO };
  const tiers: [NameTier, string | undefined][] = [
    ["negative", firstWhy(TEMPLATE, raw)],
    ["strong", firstWhy(STRONG, raw)],
    ["bot", botWhy(name)],
    ["weak", firstWhy(WEAK, name) ?? firstWhy(WEAK_EXTENSION, raw)],
    ["negative", firstWhy(OTHER_NEGATIVE, name)],
  ];
  for (const [tier, why] of tiers) if (why) return { tier, why };
  return { tier: "neutral", why: "Nothing in the name says notes" };
}

export function triageDriveFile(
  file: PickedDriveFile,
  _now: Date,
): { likely: boolean; why: string } {
  const { tier, why } = triageName(file.name);
  return { likely: tier === "strong" || tier === "weak", why };
}
