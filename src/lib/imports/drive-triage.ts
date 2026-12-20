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

const TEMPLATE: [RegExp, string][] = [[/\btemplate\b/i, "Looks like a template"]];

const STRONG: [RegExp, string][] = [
  [/\bnotes\s+by\s+(gemini|otter|fireflies|fathom|read)\b/i, "Named like AI meeting notes"],
  [/\bGMT\d{8}-\d{6}\b/, "Named like a Zoom recording"],
  [/\btranscript\b|\.vtt\b/i, "Named like a transcript"],
  [/\bwhatsapp\s+chat\b/i, "Named like a chat export"],
  [/\b(otter|fireflies)\b/i, "Named like a meeting tool export"],
  [/\b1\s*[:\-]\s*1\b|\b1on1\b|\bone[\s-]on[\s-]one\b/i, "Named like a 1:1"],
  [/\bmeeting\s+(notes|minutes|recap|summary)\b|\b(minutes|recap)\b/i, "Named like meeting notes"],
  [/\S\s*<>\s*\S/, "Named after two people"],
];

const OTHER_NEGATIVE: [RegExp, string][] = [
  [/\b(resume|résumé|cv)\b/i, "Looks like a résumé"],
  [/\b(invoice|receipt)\b/i, "Looks like finance, not notes"],
];

const BOT: [RegExp, string][] = [
  [/^untitled(\s+(document|presentation|spreadsheet|form))?(\s*\(\d+\))?$/i, "The name looks auto-generated"],
  [/^copy of\s+untitled\b/i, "The name looks auto-generated"],
  [/^(document|presentation|spreadsheet)\s*\d+$/i, "The name looks auto-generated"],
  [/^new\s+(document|presentation|spreadsheet)(\s*\(\d+\))?$/i, "The name looks auto-generated"],
  [/^(img|pxl|dsc|mvimg|vid)[_-]?\d/i, "The name looks like a camera file"],
  [/^scan\b/i, "The name looks like a scan"],
  [/^export[_-]?\d/i, "The name looks auto-generated"],
  [/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "The name looks auto-generated"],
  [/^[0-9a-f]{16,}$/i, "The name looks auto-generated"],
  [/^recording\s*\d*$/i, "The name looks auto-generated"],
  [/^[\d\s\-_.:/()]+$/, "The name is only digits"],
];

const WEAK: [RegExp, string][] = [
  [/\b(debrief|interview)\b/i, "Named like an interview debrief"],
  [/\b(standup|stand-up|sync|retro|meeting|call)\b/i, "Named like meeting notes"],
  [/\b(coffee|catch[\s-]?up|intro)\b/i, "Named like a conversation"],
  [/\bnotes?\b/i, "Named like notes"],
  [/\S\s*\/\s*\S/, "Named after two people"],
  [/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/, "Has a date in the name"],
];

/**
 * The name alone, in five tiers. Precedence: template (negative) > strong > other negatives
 * > bot > weak > neutral. Bot is checked before weak so "Scan 3 Oct 2026" and "2026-10-03"
 * are bot even though they contain dates.
 */
export function triageName(rawName: string): { tier: NameTier; why: string } {
  const name = rawName.trim();
  if (!name) return { tier: "bot", why: "The name looks auto-generated" };
  const lists: [NameTier, [RegExp, string][]][] = [
    ["negative", TEMPLATE],
    ["strong", STRONG],
    ["negative", OTHER_NEGATIVE],
    ["bot", BOT],
    ["weak", WEAK],
  ];
  for (const [tier, list] of lists) {
    for (const [re, why] of list) {
      if (re.test(name)) return { tier, why };
    }
  }
  return { tier: "neutral", why: "Nothing in the name says notes" };
}

export function triageDriveFile(
  file: PickedDriveFile,
  _now: Date,
): { likely: boolean; why: string } {
  const { tier, why } = triageName(file.name);
  return { likely: tier === "strong" || tier === "weak", why };
}
