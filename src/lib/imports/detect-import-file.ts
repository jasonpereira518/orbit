/**
 * What is this file, and which importer should it go to?
 *
 * The page's promise is "drop anything here" — a LinkedIn ZIP, a folder, a loose CSV, a
 * calendar. That promise is only keepable if something downstream can answer this question
 * without asking the person, so this module is the routing table that replaces the three tabs
 * a user used to have to choose between.
 *
 * ## Routing, not refusing
 *
 * The importers already know how to say "this looks like a Messages export, not Connections".
 * Those refusals stay where they are as a backstop for the per-card pickers, but reaching one
 * from a drop is a failure of this module: the right answer to a mislabelled file is to send
 * it to the importer that wants it, not to hand the person an error about a card they did not
 * pick. That is why `head` beats `name` on conflict.
 *
 * ## Pure enough to test
 *
 * `classifyByName` and `classifyByHead` are pure string functions, and the orchestrator's only
 * impurities are `File.slice().text()` and a dynamic `jszip` import. Nothing here reaches
 * `@/db`, so `scripts/smoke-import-detect.ts` runs in the pure tier with plain fixtures.
 */
import {
  looksLikeConnectionsExport,
  looksLikeMessagesExport,
  stripLinkedInConnectionsPreamble,
} from "@/lib/linkedin-connections";
import { looksLikeContactsCsv } from "@/lib/contacts-file";
import { headerFields } from "@/lib/imports/csv-header";
import { isIgnorableFile, type DroppedFile } from "@/lib/capture/file-drop";
import { RUN_ORDER } from "@/lib/imports/import-constants";
import {
  looksLikeLinkedInAlerts,
  looksLikeLinkedInPositions,
  looksLikeLinkedInProfile,
  looksLikeLinkedInSkills,
  looksLikeLinkedInEducation,
} from "@/lib/linkedin-you-shape";
import {
  detectChatSource,
  pickChatMember,
} from "@/lib/conversations/read-files";
import {
  exportRelativePath,
  isInsideExport,
  linkedInExportRole,
} from "@/lib/imports/linkedin-export-files";

/**
 * Deliberately the same strings as `imports.import_type`.
 *
 * The runner has its own shorter vocabulary (`ImportJobKind`: "connections", "messages", …).
 * Two vocabularies is already one too many; three would be unmaintainable, so this aliases the
 * database's and the queue owns the single bridge to the runner's.
 * `scripts/smoke-import-sources.ts` asserts these literals still match the adapter constants.
 */
export type ImportTarget =
  | "linkedin_connections"
  | "linkedin_messages"
  // The four members that describe YOU, not other people. Not contact imports: they fill in
  // `user_settings.career_profile`.
  | "linkedin_profile"
  | "linkedin_positions"
  | "linkedin_skills"
  | "linkedin_alerts"
  | "linkedin_education"
  // The whole export folder or ZIP, kept as files and read for the extras (invitations,
  // notes, recommendations, job targets, background). Never a single file's classification:
  // built from `DetectionResult.exportFiles` by the queue.
  | "linkedin_export"
  | "contacts_file"
  | "calendar_ics"
  | "calendar_csv"
  | "unknown";

/**
 * How sure we are, which decides whether a later signal may overrule an earlier one.
 * `certain` comes from a name LinkedIn controls or a format's own magic line; `likely` from a
 * header sniff; `guess` from a filename pattern anyone could have typed.
 */
export type DetectConfidence = "certain" | "likely" | "guess";

export type Detected = {
  file: File;
  /** Folder path relative to what was dropped, or the ZIP member path. "" at the top level. */
  path: string;
  target: ImportTarget;
  confidence: DetectConfidence;
  /** One clause, written to be shown to the person as-is. Never a file path. */
  reason: string;
  /**
   * What to call this file on screen.
   *
   * Carried rather than derived from `path`, because `path` means two different things: for a
   * dropped folder it is the directory the file sits in, and for a ZIP member it is the path
   * inside the archive. Deriving a name from it showed folder drops as
   * "Basic_LinkedInDataExport_01-01-2024" instead of "Connections.csv".
   */
  displayName: string;
  /**
   * Text already in hand. Set for ZIP members, which had to be decompressed to be identified
   * and must not be read a second time — a `File` cannot be recovered from a ZIP entry anyway.
   */
  text?: string;
  bytes: number;
};

/** One CSV of a LinkedIn export that will be kept server-side. */
export type ExportMember = {
  /** Path inside the export: `Connections.csv`, `Jobs/Saved Jobs.csv`. */
  path: string;
  role: "parsed" | "stored";
  bytes: number;
  /** A folder member. */
  file?: File;
  /** A ZIP member, already decompressed. */
  text?: string;
};

export type DetectionResult = {
  /** One per target, in run order. What the queue will actually import. */
  staged: Detected[];
  /** Not recognised. Never an error — a LinkedIn archive is mostly files nobody asked for. */
  ignored: Detected[];
  /** Recognised, but a better file already claimed that target, or it was too big. */
  skipped: Detected[];
  /** The drop hit a cap and there was more on disk. */
  truncated: boolean;
  /**
   * Chat exports (a WhatsApp/iMessage `.txt`, or a zip holding one) set aside for the Chat
   * messages card. Always empty unless `chatImports` was on. They are neither targets nor
   * ignored: the card reads, parses and previews them itself.
   */
  chatFiles: File[];
  /**
   * Every recognised file that fit, including the ones `staged` set aside for a bigger file of
   * the same kind. What a folder review lists so the person can choose among them.
   */
  candidates: Detected[];
  /**
   * Every CSV of a LinkedIn export in the drop that Orbit keeps, parsed or not. Separate from
   * `staged` so the folder review, which rebuilds `staged` from what the person ticks, cannot
   * drop it. Private members are not here: they are in `ignored` with `LINKEDIN_PRIVATE`.
   */
  exportFiles: ExportMember[];
};

/**
 * The order imports run in, regardless of the order files were dropped. Lives in the
 * dependency-free `import-constants` so the queue can read it without this module's parsers.
 */
export { RUN_ORDER };

/** Enough to hold a header row and a few data rows of even a very wide export. */
const HEAD_BYTES = 65_536;
/** Header plus a little context; more than this and we are parsing the file, not sniffing it. */
const HEAD_LINES = 20;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

/** The file's own name, ignoring the folder it arrived in. */
function baseName(name: string): string {
  return name.split("/").pop() ?? name;
}

type Classification = {
  target: ImportTarget;
  confidence: DetectConfidence;
  reason: string;
};

/**
 * What the filename alone says.
 *
 * LinkedIn's archive member names are stable and have been for years, so `Connections.csv` is
 * worth treating as certain — it saves reading the file at all in the common case. Everything
 * else here is a `guess` that a header sniff is expected to confirm or overrule.
 */
export function classifyByName(name: string): Classification | null {
  const base = baseName(name).toLowerCase();
  const ext = extensionOf(base);

  if (ext === ".ics" || ext === ".ical" || ext === ".ifb") {
    return {
      target: "calendar_ics",
      confidence: "certain",
      reason: "a calendar file",
    };
  }
  if (ext === ".vcf" || ext === ".vcard") {
    return {
      target: "contacts_file",
      confidence: "certain",
      reason: "a contact card file",
    };
  }
  if (ext !== ".csv") return null;

  if (/^connections\.csv$/.test(base)) {
    return {
      target: "linkedin_connections",
      confidence: "certain",
      reason: "your LinkedIn connections",
    };
  }
  if (/^messages\.csv$/.test(base)) {
    return {
      target: "linkedin_messages",
      confidence: "certain",
      reason: "your LinkedIn messages",
    };
  }
  if (
    /contacts?\.csv$/.test(base) ||
    /^(google|outlook|icloud|apple)[ _-]/.test(base)
  ) {
    return {
      target: "contacts_file",
      confidence: "guess",
      reason: "a contacts file",
    };
  }
  return null;
}

/** Calendar CSVs name the event and when it starts; nothing else does both. */
function looksLikeCalendarCsv(fields: string[]): boolean {
  const lower = fields.map((f) => f.trim().toLowerCase());
  const has = (...keys: string[]) => keys.some((k) => lower.includes(k));
  // "Title" is also a job title: beside a person's name it describes them, not an event.
  const people = has("name", "full name", "display name", "contact name", "first name", "given name", "last name", "family name", "surname");
  const titled = has("subject", "summary", "event") || (has("title") && !people);
  const timed = has(
    "start",
    "start date",
    "starts",
    "dtstart",
    "date",
    "start time",
  );
  if (titled && timed) return true;
  // Outlook's export leads with attendee columns; a file with those and a start is a calendar
  // even when its title column is named something we do not list.
  return (
    timed && has("attendees", "required attendees", "organizer", "organiser", "meeting organizer")
  );
}

/**
 * What the first few KB say. `head` is raw file text, not lowercased — the vCard and iCalendar
 * checks want the real casing, and the CSV predicates lowercase their own fields.
 */
export function classifyByHead(head: string, name = ""): Classification | null {
  const trimmed = head.replace(/^﻿/, "").trimStart();

  if (/^BEGIN:VCALENDAR/i.test(trimmed) || /^BEGIN:VEVENT/im.test(trimmed)) {
    return {
      target: "calendar_ics",
      confidence: "certain",
      reason: "a calendar file",
    };
  }
  if (/^BEGIN:VCARD/i.test(trimmed)) {
    return {
      target: "contacts_file",
      confidence: "certain",
      reason: "contact cards",
    };
  }

  // The preamble strip is load-bearing: a real Connections.csv opens with three `Notes:` lines,
  // so parsing it unstripped yields the preamble as the header and matches nothing at all.
  const fields = headerFields(stripLinkedInConnectionsPreamble(trimmed));
  if (!fields.length) return null;

  if (looksLikeConnectionsExport(fields)) {
    return {
      target: "linkedin_connections",
      confidence: "likely",
      reason: "your LinkedIn connections",
    };
  }
  if (looksLikeMessagesExport(fields)) {
    return {
      target: "linkedin_messages",
      confidence: "likely",
      reason: "your LinkedIn messages",
    };
  }
  // The files about YOU. Distinctive headers, checked before the permissive contacts and
  // calendar predicates. `Skills.csv` is a lone `Name` column, which says nothing on its own, so
  // it also has to be called that.
  if (looksLikeLinkedInProfile(fields)) {
    return { target: "linkedin_profile", confidence: "likely", reason: "your LinkedIn profile" };
  }
  if (looksLikeLinkedInPositions(fields)) {
    return { target: "linkedin_positions", confidence: "likely", reason: "your LinkedIn positions" };
  }
  if (looksLikeLinkedInAlerts(fields)) {
    return { target: "linkedin_alerts", confidence: "likely", reason: "your LinkedIn job alerts" };
  }
  if (looksLikeLinkedInEducation(fields)) {
    return { target: "linkedin_education", confidence: "likely", reason: "your LinkedIn education" };
  }
  if (looksLikeLinkedInSkills(fields) && /^skills\.csv$/i.test(baseName(name))) {
    return { target: "linkedin_skills", confidence: "likely", reason: "your LinkedIn skills" };
  }
  // Calendar before contacts: a calendar CSV often carries an organizer email, which the
  // contacts recogniser is permissive enough to accept.
  if (looksLikeCalendarCsv(fields)) {
    return {
      target: "calendar_csv",
      confidence: "likely",
      reason: "a calendar export",
    };
  }
  if (looksLikeContactsCsv(fields)) {
    return {
      target: "contacts_file",
      confidence: "likely",
      reason: "a contacts file",
    };
  }
  return null;
}

/** Read only as much of a file as identifying it needs. */
async function readHead(file: File): Promise<string> {
  const slice = file.slice(0, HEAD_BYTES);
  const text = await slice.text();
  const lines = text.split(/\r?\n/);
  return lines.length > HEAD_LINES
    ? lines.slice(0, HEAD_LINES).join("\n")
    : text;
}

/** A `.txt` the chat card's own reader would accept; anything else stays "not something Orbit reads". */
async function isChatText(file: File): Promise<boolean> {
  try {
    return detectChatSource(file.name, (await file.slice(0, 4096).text())) !== null;
  } catch {
    return false;
  }
}

/**
 * Decide one file.
 *
 * The header is ground truth and the name is a label anyone can change, so the head wins
 * outright whenever it says anything at all — that is what turns a `Connections.csv` full of
 * messages from a refusal into a routing decision. The name is the fallback for files whose
 * head is inconclusive (a vCard-less .vcf) or unreadable (a binary named .csv).
 */
async function classifyFile(entry: DroppedFile): Promise<Detected> {
  const { file, path } = entry;
  const base = { file, path, bytes: file.size, displayName: file.name };

  let byHead: Classification | null = null;
  try {
    byHead = classifyByHead(await readHead(file), file.name);
  } catch {
    // Unreadable as text — a binary that happens to end in .csv. The name is all we have.
    byHead = null;
  }

  const best = byHead ?? classifyByName(file.name);
  if (!best) {
    return {
      ...base,
      target: "unknown",
      confidence: "guess",
      reason: "not something Orbit reads",
    };
  }
  return { ...base, ...best };
}

/**
 * The only two members of a LinkedIn export that describe people.
 *
 * Everything else in the archive is either not people at all (`Ad_Targeting.csv`,
 * `Rich_Media.csv`) or people in a shape Orbit has no importer for — and two of them are
 * actively dangerous to sniff, because they classify as something they are not:
 *
 *   - `Invitations.csv` has From / To / Message columns, so the messages predicate matches it.
 *   - `Contacts.csv` has name and email columns, so the contacts predicate matches it.
 *
 * Which means that without this gate, dropping the export FOLDER could stage `Invitations.csv`
 * *instead of* `messages.csv` — the one-file-per-target rule keeps the larger of the two — and
 * stage a `Contacts.csv` import nobody asked for. The ZIP path was already name-gated this
 * way; this is the folder path catching up.
 */
const LINKEDIN_EXPORT_MEMBER = /^(connections|messages)\.csv$/i;

/**
 * The members about the user. They are taken from a LinkedIn folder but never make a folder
 * count as one: `Profile.csv` and `Skills.csv` are names a résumé folder has, and treating that
 * folder as an export would throw away everything else in it.
 */
const LINKEDIN_YOU_MEMBER = /^(profile|positions|skills|savedjobalerts|education)\.csv$/i;

function isLinkedInYouMember(name: string): boolean {
  return LINKEDIN_YOU_MEMBER.test(baseName(name));
}

/** Why a non-CSV in a LinkedIn export folder is set aside — also how the hub counts them. */
export const LINKEDIN_LEFT_OUT = "not needed from a LinkedIn export";

/** Why a private export member (receipts, ID verification…) is never read or uploaded. */
export const LINKEDIN_PRIVATE = "private — stays on your device";

const EXPORT_ROOT_MEMBER = /(^|\/)(connections|messages)\.csv$/i;

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function isLinkedInExportMember(name: string): boolean {
  return LINKEDIN_EXPORT_MEMBER.test(baseName(name));
}

/** Names inside a LinkedIn archive worth extracting. Everything else in it is noise. */
const ZIP_MEMBERS: {
  pattern: RegExp;
  target: ImportTarget;
  reason: string;
  /** Generic names: only taken when the header agrees, so a résumé zip's Profile.csv is not. */
  verify?: boolean;
}[] =
  [
    { pattern: /(^|\/)profile\.csv$/i, target: "linkedin_profile", reason: "your LinkedIn profile", verify: true },
    { pattern: /(^|\/)positions\.csv$/i, target: "linkedin_positions", reason: "your LinkedIn positions", verify: true },
    { pattern: /(^|\/)skills\.csv$/i, target: "linkedin_skills", reason: "your LinkedIn skills", verify: true },
    { pattern: /(^|\/)savedjobalerts\.csv$/i, target: "linkedin_alerts", reason: "your LinkedIn job alerts", verify: true },
    { pattern: /(^|\/)education\.csv$/i, target: "linkedin_education", reason: "your LinkedIn education", verify: true },
    {
      pattern: /(^|\/)connections\.csv$/i,
      target: "linkedin_connections",
      reason: "your LinkedIn connections",
    },
    {
      pattern: /(^|\/)messages\.csv$/i,
      target: "linkedin_messages",
      reason: "your LinkedIn messages",
    },
  ];

/**
 * Pull the parts of a ZIP worth importing.
 *
 * Extracts only matched members. A LinkedIn archive is mostly `Invitations.csv`,
 * `Ad_Targeting.csv` and `Rich_Media.csv` — dozens of files that must cost nothing and appear
 * nowhere, so decompressing them to find that out would be the wrong trade.
 */
async function expandZip(
  entry: DroppedFile,
  chatImports: boolean,
): Promise<{ detected: Detected[]; chat: boolean; exportFiles: ExportMember[] }> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(await entry.file.arrayBuffer());
  const members = Object.values(zip.files).filter(
    (f) => !f.dir && !isIgnorableFile(baseName(f.name)),
  );
  // Each member is decompressed at most once, whether it is staged, kept, or both.
  const texts = new Map<string, Promise<string>>();
  const textOf = (m: (typeof members)[number]) => {
    let t = texts.get(m.name);
    if (!t) texts.set(m.name, (t = m.async("string")));
    return t;
  };

  const out: Detected[] = [];
  for (const known of ZIP_MEMBERS) {
    const member = members.find((m) => known.pattern.test(m.name));
    if (!member) continue;
    const text = await textOf(member);
    if (known.verify && classifyByHead(text.slice(0, HEAD_BYTES), member.name)?.target !== known.target) continue;
    out.push({
      file: entry.file,
      path: member.name,
      target: known.target,
      confidence: "certain",
      reason: known.reason,
      text,
      bytes: text.length,
      displayName: baseName(member.name),
    });
  }

  // A ZIP holding exactly one CSV and none of LinkedIn's names: sniff it, since somebody
  // zipped a single export rather than downloading an archive.
  if (!out.length) {
    const csvs = members.filter(
      (m) => extensionOf(baseName(m.name)) === ".csv",
    );
    const ics = members.filter((m) =>
      [".ics", ".ical"].includes(extensionOf(baseName(m.name))),
    );
    const only = csvs.length === 1 ? csvs[0] : ics.length === 1 ? ics[0] : null;
    if (only) {
      const text = await only.async("string");
      const byHead = classifyByHead(text.slice(0, HEAD_BYTES));
      if (byHead) {
        out.push({
          file: entry.file,
          path: only.name,
          target: byHead.target,
          confidence: byHead.confidence,
          reason: byHead.reason,
          text,
          bytes: text.length,
          displayName: baseName(only.name),
        });
      }
    }
  }

  // A zip whose chat member is a chat export (WhatsApp's "Export chat" share, media and all)
  // belongs to the chat card. Classified by the same `detectChatSource` the card's reader
  // uses, on the same member it would pick, so the two cannot disagree. Only the chosen
  // `.txt` is decompressed.
  if (!out.length && chatImports) {
    const member = pickChatMember(members);
    if (member) {
      const head = (await member.async("string")).slice(0, 4096);
      if (detectChatSource(entry.file.name, head)) {
        return { detected: [], chat: true, exportFiles: [] };
      }
    }
  }

  // A LinkedIn archive: keep every CSV under the folder its Connections/messages sit in, and
  // list the private ones instead of opening them. Only now are the other members decompressed.
  const exportFiles: ExportMember[] = [];
  const anchor = members.find((m) => EXPORT_ROOT_MEMBER.test(m.name));
  if (anchor) {
    const root = dirOf(anchor.name);
    for (const m of members) {
      if (!isInsideExport(root, dirOf(m.name))) continue;
      const rel = exportRelativePath(root, dirOf(m.name), baseName(m.name));
      const role = linkedInExportRole(rel);
      if (!role) continue;
      if (role === "private") {
        out.push({
          file: entry.file,
          path: m.name,
          target: "unknown",
          confidence: "certain",
          reason: LINKEDIN_PRIVATE,
          bytes: 0,
          displayName: baseName(m.name),
        });
        continue;
      }
      const text = await textOf(m);
      exportFiles.push({ path: rel, role, bytes: text.length, text });
    }
  }

  if (!out.some((d) => d.target !== "unknown") && !exportFiles.length) {
    out.push({
      file: entry.file,
      path: entry.path,
      target: "unknown",
      confidence: "guess",
      reason: "a ZIP with nothing Orbit reads inside",
      bytes: entry.file.size,
      displayName: entry.file.name,
    });
  }
  return { detected: out, chat: false, exportFiles };
}

export type DetectOptions = {
  /** Bytes past which a single file is refused rather than staged; a function sets it per kind. */
  maxBytes?: number | ((target: ImportTarget) => number);
  /** Set when the drop itself was capped, so the caller can say so. */
  truncated?: boolean;
  /**
   * Route chat exports to `chatFiles`. Off, a `.txt` is ignored and a chat zip reports as
   * "nothing Orbit reads", exactly as before the Chat messages card existed.
   */
  chatImports?: boolean;
};

/**
 * Identify everything in one drop and decide what the queue will run.
 *
 * Returns three lists on purpose. `ignored` is not a failure — dropping a LinkedIn archive
 * means dropping thirty files nobody asked about — and conflating it with `skipped` would make
 * a normal drop look like it went wrong.
 */
export async function detectImportFiles(
  files: readonly DroppedFile[],
  options: DetectOptions = {},
): Promise<DetectionResult> {
  const { maxBytes, truncated = false, chatImports = false } = options;

  // A LinkedIn export folder is ~30 CSVs and only two of them are people. Recognising one lets
  // every other member be dismissed WITHOUT being read: nothing else is staged, so nothing
  // else is uploaded or written to `import_job_rows`, and 28 files' heads are never opened.
  // See `LINKEDIN_EXPORT_MEMBER` for why sniffing them is unsafe as well as merely wasteful.
  //
  // A FOLDER holding Connections.csv or messages.csv IS a LinkedIn export, whatever it is
  // called and however many files it has: from such a folder only the six with importers of
  // their own are staged, and every other CSV is kept as a file (`exportFiles`). This
  // used to ask the folder to also LOOK like an archive (LinkedIn in its name, an archive-only
  // member, six or more CSVs) so that a hand-assembled Downloads folder was left alone; that
  // let the rest of a renamed or trimmed export through to be sniffed — including the
  // lookalikes above. The person who wanted other files from a folder can drop those loose.
  //
  // Scoped to the folder the member sits in, and never to loose files. Someone who drops a
  // Connections.csv and a calendar together has hand-picked both, and throwing the calendar
  // away because a LinkedIn file was in the same gesture would be its own bug.
  const linkedInFolders = new Set(
    files.filter((f) => f.path !== "" && isLinkedInExportMember(f.file.name)).map((f) => f.path),
  );
  // The export root a folder member belongs to, if any. LinkedIn nests `Jobs/` and
  // `Verifications/` one level down, and those are part of the export too.
  const exportRootOf = (dir: string) =>
    [...linkedInFolders].find((root) => isInsideExport(root, dir));

  const detected: Detected[] = [];
  const chatFiles: File[] = [];
  const exportFiles: ExportMember[] = [];
  for (const entry of files) {
    if (isIgnorableFile(baseName(entry.file.name))) continue;
    if (extensionOf(entry.file.name) === ".zip") {
      const expanded = await expandZip(entry, chatImports);
      if (expanded.chat) chatFiles.push(entry.file);
      detected.push(...expanded.detected);
      exportFiles.push(...expanded.exportFiles);
      continue;
    }
    const root = entry.path !== "" ? exportRootOf(entry.path) : undefined;
    if (root !== undefined) {
      const rel = exportRelativePath(root, entry.path, entry.file.name);
      const role = linkedInExportRole(rel);
      if (role === "private") {
        detected.push({
          file: entry.file,
          path: entry.path,
          target: "unknown",
          confidence: "certain",
          reason: LINKEDIN_PRIVATE,
          bytes: entry.file.size,
          displayName: entry.file.name,
        });
        continue;
      }
      if (!role) {
        detected.push({
          file: entry.file,
          path: entry.path,
          target: "unknown",
          confidence: "certain",
          reason: LINKEDIN_LEFT_OUT,
          bytes: entry.file.size,
          displayName: entry.file.name,
        });
        continue;
      }
      exportFiles.push({ path: rel, role, bytes: entry.file.size, file: entry.file });
      // Kept, and ALSO staged only when an importer of its own wants it — the six at the root,
      // as before. Everything else is never sniffed: see `LINKEDIN_EXPORT_MEMBER` for why.
      const ownImporter =
        entry.path === root &&
        (isLinkedInExportMember(entry.file.name) || isLinkedInYouMember(entry.file.name));
      if (!ownImporter) continue;
    }
    if (chatImports && extensionOf(entry.file.name) === ".txt") {
      if (await isChatText(entry.file)) {
        chatFiles.push(entry.file);
        continue;
      }
    }
    detected.push(await classifyFile(entry));
  }

  const ignored = detected.filter((d) => d.target === "unknown");
  const recognised = detected.filter((d) => d.target !== "unknown");
  const skipped: Detected[] = [];

  const oversize = recognised.filter(
    (d) =>
      maxBytes != null &&
      d.bytes > (typeof maxBytes === "function" ? maxBytes(d.target) : maxBytes),
  );
  for (const d of oversize) {
    skipped.push({ ...d, reason: "too big to import in one go" });
  }
  const usable = recognised.filter((d) => !oversize.includes(d));

  // One file per target. Two `Connections.csv` from a split archive is a real case; keeping the
  // larger and saying so is easier to explain than an N-deep sub-queue, and the engine
  // deduplicates contacts anyway.
  const staged: Detected[] = [];
  for (const target of RUN_ORDER) {
    const candidates = usable.filter((d) => d.target === target);
    if (!candidates.length) continue;
    const [winner, ...rest] = [...candidates].sort((a, b) => b.bytes - a.bytes);
    staged.push(winner);
    for (const other of rest) {
      skipped.push({
        ...other,
        reason: "a bigger file of the same kind was used instead",
      });
    }
  }

  return { staged, ignored, skipped, truncated, chatFiles, candidates: usable, exportFiles };
}
