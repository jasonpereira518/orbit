/**
 * File detection — which importer a dropped file belongs to.
 *
 * The fixtures are written the way each exporter actually writes them, because every one of
 * these was a way for "drop anything here" to quietly not work: LinkedIn's three-line `Notes:`
 * preamble (parse it unstripped and the header is the preamble, so a real Connections.csv
 * matches nothing), an archive that is mostly files nobody asked about, and a CSV whose name
 * says one thing and whose header says another.
 *
 * Pure tier: no database, no DOM. `File` and `Blob.text()` are Node globals.
 *
 * Run: npx tsx scripts/smoke-import-detect.ts
 */
import JSZip from "jszip";
import {
  LINKEDIN_LEFT_OUT,
  LINKEDIN_PRIVATE,
  classifyByHead,
  classifyByName,
  detectImportFiles,
  RUN_ORDER,
  type ImportTarget,
} from "../src/lib/imports/detect-import-file";
import type { DroppedFile } from "../src/lib/capture/file-drop";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function drop(name: string, body: string, path = ""): DroppedFile {
  return { file: new File([body], name, { type: "text/plain" }), path };
}

// ---------------------------------------------------------------------------- fixtures

/** A real Connections.csv: three `Notes:` lines, a blank, then the header. */
const CONNECTIONS_WITH_PREAMBLE = [
  "Notes:",
  '"When exporting your connection data, you may notice that some of the email addresses are missing."',
  '"You will only see email addresses for connections who have allowed their connections to see it."',
  "",
  "First Name,Last Name,URL,Email Address,Company,Position,Connected On",
  "Jane,Doe,https://www.linkedin.com/in/jane-doe,jane@acme.example,Acme,Engineer,15 Jan 2024",
  "Raj,Patel,https://www.linkedin.com/in/raj-patel,,Globex,Designer,02 Feb 2024",
].join("\n");

const MESSAGES_CSV = [
  "CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,TO,DATE,SUBJECT,CONTENT",
  "c1,Jane Doe,Jane Doe,https://www.linkedin.com/in/jane-doe,Me,2024-03-01 10:00:00 UTC,,Hey there",
].join("\n");

const GOOGLE_CSV = [
  "Name,Given Name,Family Name,E-mail 1 - Value,Organization Name,Phone 1 - Value",
  "Jane Doe,Jane,Doe,jane@acme.example,Acme,555-0100",
].join("\n");

const OUTLOOK_CSV = [
  "First Name,Last Name,E-mail Address,Company,Job Title,Business Phone",
  "Jane,Doe,jane@acme.example,Acme,Engineer,555-0100",
].join("\n");

const VCARD = [
  "BEGIN:VCARD",
  "VERSION:3.0",
  "FN:Jane Doe",
  "EMAIL:jane@acme.example",
  "END:VCARD",
].join("\n");

const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:abc-123",
  "SUMMARY:Coffee with Jane",
  "DTSTART:20240301T100000Z",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\n");

const CALENDAR_CSV = [
  "Subject,Start Date,Start Time,End Date,End Time,Required Attendees,Organizer",
  "Coffee with Jane,03/01/2024,10:00 AM,03/01/2024,10:30 AM,jane@acme.example,me@self.example",
].join("\n");

/** What LinkedIn actually puts in the archive alongside the two files that matter. */
const ARCHIVE_NOISE = [
  "Ad_Targeting.csv",
  "Invitations.csv",
  "Rich_Media.csv",
  "Registration.csv",
  "Profile Summary.csv",
  "Endorsement_Received_Info.csv",
];

/** The four members about the user, with the real header rows and made-up values. */
const YOU_PROFILE =
  "First Name,Last Name,Maiden Name,Address,Birth Date,Headline,Summary,Industry,Zip Code,Geo Location,Twitter Handles,Websites,Instant Messengers\nAda,T,,,,Engineer,,Technology,,Arlington,,,\n";
const YOU_POSITIONS = "Company Name,Title,Description,Location,Started On,Finished On\nAcme,Engineer,,,May 2026,\n";
const YOU_SKILLS = "Name\nGo\nPython\n";
const YOU_EDUCATION = "School Name,Start Date,End Date,Notes,Degree Name,Activities\nState University,2020,2024,,BS,\n";
const YOU_ALERTS =
  "ALERT_PARAMETERS,QUERY_CONTEXT,SAVED_SEARCH_ID\n\"{frequency=DAILY}\",\"{keywords=Software Engineer, spellCheckEnabled=true}\",1\n";

/**
 * The two archive members that are not merely noise but actively misleading: each one
 * classifies as an importer it does not belong to, so a folder drop that sniffed everything
 * could stage the wrong file.
 */
const INVITATIONS = [
  "From,To,Sent At,Message,Direction",
  "Ada Lovelace,Me,3/1/24 10:00 AM, ,INCOMING",
  "Grace Hopper,Me,3/2/24 11:00 AM,Hi there,INCOMING",
].join("\n");

const ARCHIVE_CONTACTS = [
  "First Name,Last Name,Email,Company",
  "Ada,Lovelace,ada@analytical.example,Acme",
].join("\n");

// ---------------------------------------------------------------- name and head, in isolation

console.log("Filename alone");
check(
  "Connections.csv is certain",
  classifyByName("Connections.csv")?.target === "linkedin_connections" &&
    classifyByName("Connections.csv")?.confidence === "certain"
);
check("messages.csv is certain", classifyByName("messages.csv")?.target === "linkedin_messages");
check("a .ics is certain", classifyByName("work.ics")?.target === "calendar_ics");
check("a .vcf is certain", classifyByName("cards.vcf")?.target === "contacts_file");
check("an unrelated name says nothing", classifyByName("notes.txt") === null);
check("a bare my-export.csv says nothing", classifyByName("my-export.csv") === null);

console.log("Header alone");
check(
  "Connections.csv WITH its Notes: preamble is still recognised",
  classifyByHead(CONNECTIONS_WITH_PREAMBLE)?.target === "linkedin_connections",
  String(classifyByHead(CONNECTIONS_WITH_PREAMBLE)?.target)
);
check("a messages header", classifyByHead(MESSAGES_CSV)?.target === "linkedin_messages");
check("a Google contacts CSV", classifyByHead(GOOGLE_CSV)?.target === "contacts_file");
check("an Outlook contacts CSV", classifyByHead(OUTLOOK_CSV)?.target === "contacts_file");
check("a vCard by its BEGIN line", classifyByHead(VCARD)?.target === "contacts_file");
check("an iCalendar by its BEGIN line", classifyByHead(ICS)?.target === "calendar_ics");
check(
  "a calendar CSV beats the contacts recogniser despite its organizer column",
  classifyByHead(CALENDAR_CSV)?.target === "calendar_csv",
  String(classifyByHead(CALENDAR_CSV)?.target)
);
const PEOPLE_WITH_DATES = "Name,Title,Company,Email,Start Date\nJane Doe,Engineer,Acme,jane@acme.example,03/01/2024";
check(
  "a list of people with a job title and a start date is people, not a calendar",
  classifyByHead(PEOPLE_WITH_DATES)?.target === "contacts_file",
  String(classifyByHead(PEOPLE_WITH_DATES)?.target)
);
check(
  "so is one with split names and a date",
  classifyByHead("First Name,Last Name,Title,Date\nJane,Doe,Engineer,03/01/2024")?.target === "contacts_file"
);
check("Title and Start alone are still a calendar", classifyByHead("Title,Start,Guests\nCoffee,03/01/2024,jane@acme.example")?.target === "calendar_csv");
check("prose is nothing", classifyByHead("lorem ipsum dolor sit amet\n") === null);

// ------------------------------------------------------------------------ end to end

async function main() {
  console.log("A whole drop");

  const mixed = await detectImportFiles([
    drop("messages.csv", MESSAGES_CSV),
    drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE),
    drop("work.ics", ICS),
    drop("readme.txt", "hello"),
  ]);
  check(
    "connections runs before messages regardless of drop order",
    mixed.staged.map((d) => d.target).join(",") ===
      "linkedin_connections,linkedin_messages,calendar_ics",
    mixed.staged.map((d) => d.target).join(",")
  );
  check("an unreadable file is ignored, not failed", mixed.ignored.length === 1);
  check("nothing was skipped", mixed.skipped.length === 0);

  const mislabelled = await detectImportFiles([drop("my-export.csv", MESSAGES_CSV)]);
  check(
    "a mislabelled CSV routes on its header instead of being refused",
    mislabelled.staged[0]?.target === "linkedin_messages",
    String(mislabelled.staged[0]?.target)
  );

  const renamed = await detectImportFiles([drop("Connections.csv", MESSAGES_CSV)]);
  check(
    "a header beats even a name LinkedIn controls",
    renamed.staged[0]?.target === "linkedin_messages",
    String(renamed.staged[0]?.target)
  );

  const twins = await detectImportFiles([
    drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE),
    drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE + "\nAmy,Lee,,,Initech,PM,03 Mar 2024"),
  ]);
  check("two files of one kind stage only one", twins.staged.length === 1);
  check("…the larger one", (twins.staged[0]?.bytes ?? 0) > (twins.skipped[0]?.bytes ?? 0));
  check("…and the other is skipped, with a reason", twins.skipped.length === 1);

  const nothing = await detectImportFiles([drop("holiday.jpg", "\xff\xd8\xff")]);
  check("a drop with nothing in it stages nothing", nothing.staged.length === 0);
  check("…and reports it as ignored, not an error", nothing.ignored.length === 1);

  const noise = await detectImportFiles([drop(".DS_Store", "junk"), drop("work.ics", ICS)]);
  check("platform noise never appears at all", noise.ignored.length === 0 && noise.staged.length === 1);

  const big = await detectImportFiles([drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE)], {
    maxBytes: 10,
  });
  check("an oversize file is skipped, not staged", big.staged.length === 0 && big.skipped.length === 1);
  check("…and says why", /too big/.test(big.skipped[0]?.reason ?? ""));

  console.log("A LinkedIn archive");
  const zip = new JSZip();
  zip.file("Connections.csv", CONNECTIONS_WITH_PREAMBLE);
  zip.file("messages.csv", MESSAGES_CSV);
  for (const name of ARCHIVE_NOISE) zip.file(name, "Header\nrow\n");
  const zipBlob = await zip.generateAsync({ type: "arraybuffer" });
  const archive: DroppedFile = {
    file: new File([zipBlob], "Basic_LinkedInDataExport_01-01-2024.zip"),
    path: "",
  };

  const fromZip = await detectImportFiles([archive]);
  check(
    "the two files that matter are staged, in run order",
    fromZip.staged.map((d) => d.target).join(",") === "linkedin_connections,linkedin_messages",
    fromZip.staged.map((d) => d.target).join(",")
  );
  // Every CSV is kept except the private one (Registration.csv: the sign-up IP), which is
  // listed and never decompressed. Nothing else is staged or skipped.
  check(
    "every other CSV member is kept, by its path inside the export",
    fromZip.exportFiles.map((f) => `${f.path}:${f.role}`).sort().join(",") ===
      "Connections.csv:parsed,Endorsement_Received_Info.csv:stored,Invitations.csv:parsed,Profile Summary.csv:stored,Rich_Media.csv:stored,messages.csv:parsed",
    fromZip.exportFiles.map((f) => `${f.path}:${f.role}`).sort().join(",")
  );
  check(
    "the private members are listed as staying on the device, and nothing is skipped",
    fromZip.ignored.map((d) => `${d.displayName}=${d.reason}`).sort().join("|") ===
      `Ad_Targeting.csv=${LINKEDIN_PRIVATE}|Registration.csv=${LINKEDIN_PRIVATE}` &&
      fromZip.skipped.length === 0,
    fromZip.ignored.map((d) => `${d.displayName}=${d.reason}`).join("|")
  );
  check(
    "kept members carry their text, so nothing is decompressed twice",
    fromZip.exportFiles.every((f) => typeof f.text === "string" && f.bytes === f.text.length)
  );
  check(
    "their text is carried, so nothing is read twice",
    fromZip.staged.every((d) => (d.text ?? "").length > 0)
  );
  check(
    "the connections text kept its preamble for the parser to strip",
    (fromZip.staged[0]?.text ?? "").startsWith("Notes:")
  );

  const soloZip = new JSZip();
  soloZip.file("export/whatever.csv", GOOGLE_CSV);
  const soloBlob = await soloZip.generateAsync({ type: "arraybuffer" });
  const solo = await detectImportFiles([
    { file: new File([soloBlob], "backup.zip"), path: "" },
  ]);
  check(
    "a ZIP holding one unrecognised-by-name CSV is sniffed",
    solo.staged[0]?.target === "contacts_file",
    String(solo.staged[0]?.target)
  );

  const emptyZip = new JSZip();
  emptyZip.file("photo.png", "binary");
  const emptyBlob = await emptyZip.generateAsync({ type: "arraybuffer" });
  const nothingInside = await detectImportFiles([
    { file: new File([emptyBlob], "photos.zip"), path: "" },
  ]);
  check(
    "a ZIP with nothing importable is ignored, not an error",
    nothingInside.staged.length === 0 && nothingInside.ignored.length === 1
  );

  console.log("Chat exports");
  const WA_CHAT = [
    "[13/03/2024, 09:15:02] Messages and calls are end-to-end encrypted. No one outside of this chat can read them.",
    "[13/03/2024, 09:15:02] Maya Chen: Hey! Are you free next Tuesday?",
    "[13/03/2024, 09:16:40] Jason Pereira: Yes, lunch at 1?",
  ].join("\n");
  const chatZip = new JSZip();
  chatZip.file("_chat.txt", WA_CHAT);
  chatZip.file("IMG-0001.jpg", "binary");
  const chatZipFile = {
    file: new File([await chatZip.generateAsync({ type: "arraybuffer" })], "WhatsApp Chat - Maya.zip"),
    path: "",
  };
  const chatDrop = () => [
    drop("WhatsApp Chat - Maya.txt", WA_CHAT),
    chatZipFile,
    drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE),
    drop("messages.csv", MESSAGES_CSV),
  ];

  const on = await detectImportFiles(chatDrop(), { chatImports: true });
  check(
    "chatImports: a WhatsApp .txt and a chat-only zip land in chatFiles",
    on.chatFiles.map((f) => f.name).sort().join("|") === "WhatsApp Chat - Maya.txt|WhatsApp Chat - Maya.zip",
    on.chatFiles.map((f) => f.name).join("|"),
  );
  check(
    "chatImports: neither is a target or an error",
    on.staged.map((d) => d.target).join(",") === "linkedin_connections,linkedin_messages" &&
      on.ignored.length === 0 &&
      on.skipped.length === 0,
    `${on.staged.length} staged, ${on.ignored.length} ignored, ${on.skipped.length} skipped`,
  );

  const off = await detectImportFiles(chatDrop());
  const offExplicit = await detectImportFiles(chatDrop(), { chatImports: false });
  for (const [label, r] of [["default", off], ["false", offExplicit]] as const) {
    check(`chatImports ${label}: chatFiles stays empty`, r.chatFiles.length === 0);
    check(
      `chatImports ${label}: the .txt is ignored and the zip reports what it always did`,
      r.ignored.map((d) => `${d.displayName}=${d.reason}`).sort().join("|") ===
        "WhatsApp Chat - Maya.txt=not something Orbit reads|WhatsApp Chat - Maya.zip=a ZIP with nothing Orbit reads inside",
      r.ignored.map((d) => `${d.displayName}=${d.reason}`).join("|"),
    );
    check(
      `chatImports ${label}: the CSVs still classify`,
      r.staged.map((d) => d.target).join(",") === "linkedin_connections,linkedin_messages",
    );
  }

  const notChat = await detectImportFiles(
    [drop("readme.txt", "hello"), drop("messages.csv", MESSAGES_CSV)],
    { chatImports: true },
  );
  check(
    "chatImports: a .txt that is not a chat is ignored as before",
    notChat.chatFiles.length === 0 && notChat.ignored.length === 1,
  );

  const mixedZip = new JSZip();
  mixedZip.file("_chat.txt", WA_CHAT);
  mixedZip.file("Connections.csv", CONNECTIONS_WITH_PREAMBLE);
  const withCsv = await detectImportFiles(
    [{ file: new File([await mixedZip.generateAsync({ type: "arraybuffer" })], "both.zip"), path: "" }],
    { chatImports: true },
  );
  check(
    "chatImports: a zip with a LinkedIn CSV stays a CSV import",
    withCsv.chatFiles.length === 0 && withCsv.staged[0]?.target === "linkedin_connections",
  );

  console.log("A whole LinkedIn export folder");
  // Named the way the archive actually unzips: everything under one folder.
  const folder = (name: string, body: string) =>
    drop(name, body, "Basic_LinkedInDataExport_01-01-2024");
  const exportFolder = await detectImportFiles([
    folder("Connections.csv", CONNECTIONS_WITH_PREAMBLE),
    folder("messages.csv", MESSAGES_CSV),
    folder("Invitations.csv", INVITATIONS),
    folder("Contacts.csv", ARCHIVE_CONTACTS),
    ...ARCHIVE_NOISE.filter((n) => n !== "Invitations.csv").map((n) =>
      folder(n, "Header,Row\na,b\n")
    ),
  ]);
  check(
    "only Connections.csv and messages.csv are staged",
    exportFolder.staged.map((d) => d.target).join(",") ===
      "linkedin_connections,linkedin_messages",
    exportFolder.staged.map((d) => `${d.file.name}:${d.target}`).join(" | ")
  );
  check(
    "Invitations.csv is not staged, though its From/To columns sniff as messages",
    classifyByHead(INVITATIONS)?.target === "linkedin_messages" &&
      !exportFolder.staged.some((d) => d.file.name === "Invitations.csv"),
    String(classifyByHead(INVITATIONS)?.target)
  );
  check(
    "the archive's own Contacts.csv is not staged either",
    classifyByHead(ARCHIVE_CONTACTS)?.target === "contacts_file" &&
      !exportFolder.staged.some((d) => d.file.name === "Contacts.csv")
  );
  check(
    "nothing is silently lost — every CSV is kept, the private ones are listed",
    exportFolder.exportFiles.length === ARCHIVE_NOISE.length + 1 &&
      exportFolder.ignored.length === 2 &&
      exportFolder.ignored.every((d) => d.reason === LINKEDIN_PRIVATE),
    `${exportFolder.exportFiles.length} kept, ${exportFolder.ignored.map((d) => d.file.name).join(",")} private`
  );
  check(
    "...and kept members are never staged on a header sniff",
    exportFolder.exportFiles.some((f) => f.path === "Contacts.csv" && f.role === "stored")
  );
  check("nothing is skipped", exportFolder.skipped.length === 0);

  console.log("The files about you");
  const withYou = await detectImportFiles([
    folder("Connections.csv", CONNECTIONS_WITH_PREAMBLE),
    folder("messages.csv", MESSAGES_CSV),
    folder("Profile.csv", YOU_PROFILE),
    folder("Positions.csv", YOU_POSITIONS),
    folder("Skills.csv", YOU_SKILLS),
    folder("SavedJobAlerts.csv", YOU_ALERTS),
    folder("Profile Summary.csv", "Profile Summary\n\n"),
    folder("Invitations.csv", INVITATIONS),
  ]);
  check(
    "from an export folder: the two people files and the four about you, in run order",
    withYou.staged.map((d) => d.target).join(",") ===
      "linkedin_connections,linkedin_messages,linkedin_profile,linkedin_positions,linkedin_skills,linkedin_alerts",
    withYou.staged.map((d) => `${d.file.name}:${d.target}`).join(" | ")
  );
  check(
    "Profile Summary.csv and Invitations.csv are kept, not staged",
    withYou.ignored.length === 0 &&
      withYou.exportFiles.find((f) => f.path === "Profile Summary.csv")?.role === "stored" &&
      withYou.exportFiles.find((f) => f.path === "Invitations.csv")?.role === "parsed",
    withYou.exportFiles.map((f) => `${f.path}:${f.role}`).join(",")
  );

  // LinkedIn nests Jobs/ and Verifications/ one level down. Both belong to the export; the
  // second is private, and a nested file is never sniffed (Saved Jobs has Title/Date columns).
  const nestedExport = await detectImportFiles([
    folder("Connections.csv", CONNECTIONS_WITH_PREAMBLE),
    drop("Saved Jobs.csv", "Saved Date,Job Url,Job Title,Company Name\n1/1/26,u,Engineer,Acme\n", "Basic_LinkedInDataExport_01-01-2024/Jobs"),
    drop("Job Applicant Saved Answers.csv", "Question,Answer\nVisa?,No\n", "Basic_LinkedInDataExport_01-01-2024/Jobs"),
    drop("Verifications.csv", "First name,Year of birth\nA,1999\n", "Basic_LinkedInDataExport_01-01-2024/Verifications"),
  ]);
  check(
    "nested Jobs/ members are kept by their path; screening answers and Verifications stay private",
    nestedExport.exportFiles.map((f) => `${f.path}:${f.role}`).sort().join(",") ===
      "Connections.csv:parsed,Jobs/Saved Jobs.csv:parsed" &&
      nestedExport.ignored.map((d) => d.file.name).sort().join(",") ===
        "Job Applicant Saved Answers.csv,Verifications.csv" &&
      nestedExport.staged.map((d) => d.target).join(",") === "linkedin_connections",
    `${nestedExport.exportFiles.map((f) => f.path).join(",")} / ${nestedExport.ignored.map((d) => d.file.name).join(",")}`
  );

  // Generic names must not turn an ordinary folder into a "LinkedIn export": only Connections
  // or messages do that. A résumé folder with a Profile.csv keeps everything else it holds.
  const resumeFolder = await detectImportFiles([
    drop("Profile.csv", "Role,Years\nEngineer,5\n", "resume-kit"),
    drop("Skills.csv", YOU_SKILLS, "resume-kit"),
    drop("friends.ics", ICS, "resume-kit"),
  ]);
  check(
    "a folder with no Connections/messages is not treated as an export — nothing is 'left out'",
    resumeFolder.ignored.every((d) => d.reason !== LINKEDIN_LEFT_OUT) && resumeFolder.staged.some((d) => d.target === "calendar_ics"),
    resumeFolder.ignored.map((d) => `${d.file.name}:${d.reason}`).join(" | ")
  );
  check("…and a Profile.csv without LinkedIn's headers is not staged as one", !resumeFolder.staged.some((d) => d.target === "linkedin_profile"));

  const loose = await detectImportFiles([
    drop("Profile.csv", YOU_PROFILE),
    drop("SavedJobAlerts.csv", YOU_ALERTS),
    drop("Skills.csv", YOU_SKILLS),
    drop("other.csv", YOU_SKILLS),
    drop("Education.csv", YOU_EDUCATION),
  ]);
  check(
    "loose files are recognised by their headers; a lone Name column is skills only when the file is called Skills.csv",
    ["linkedin_profile", "linkedin_skills", "linkedin_alerts", "linkedin_education"].every((t) =>
      loose.staged.some((d) => d.target === t)
    ) && !loose.staged.some((d) => d.file.name === "other.csv" && d.target === "linkedin_skills"),
    loose.staged.map((d) => `${d.file.name}:${d.target}`).join(" | ")
  );

  const youZip = new JSZip();
  youZip.file("Connections.csv", CONNECTIONS_WITH_PREAMBLE);
  youZip.file("Profile.csv", YOU_PROFILE);
  youZip.file("Positions.csv", YOU_POSITIONS);
  youZip.file("Skills.csv", YOU_SKILLS);
  youZip.file("SavedJobAlerts.csv", YOU_ALERTS);
  const fromYouZip = await detectImportFiles([
    { file: new File([await youZip.generateAsync({ type: "arraybuffer" })], "export.zip"), path: "" },
  ]);
  check(
    "inside a ZIP they are extracted too",
    fromYouZip.staged.map((d) => d.target).join(",") ===
      "linkedin_connections,linkedin_profile,linkedin_positions,linkedin_skills,linkedin_alerts",
    fromYouZip.staged.map((d) => d.target).join(",")
  );
  const junkZip = new JSZip();
  junkZip.file("Profile.csv", "Role,Years\nEngineer,5\n");
  junkZip.file("Connections.csv", CONNECTIONS_WITH_PREAMBLE);
  const fromJunkZip = await detectImportFiles([
    { file: new File([await junkZip.generateAsync({ type: "arraybuffer" })], "stuff.zip"), path: "" },
  ]);
  check(
    "a ZIP's Profile.csv is only taken when its header agrees",
    fromJunkZip.staged.map((d) => d.target).join(",") === "linkedin_connections",
    fromJunkZip.staged.map((d) => d.target).join(",")
  );

  // A bigger Invitations.csv would otherwise WIN the messages slot outright.
  const lopsided = await detectImportFiles([
    folder("messages.csv", MESSAGES_CSV),
    folder("Invitations.csv", INVITATIONS + "\n" + "x,y,z,w,v\n".repeat(400)),
  ]);
  check(
    "a large Invitations.csv cannot displace the real messages.csv",
    lopsided.staged.length === 1 && lopsided.staged[0].file.name === "messages.csv",
    lopsided.staged.map((d) => d.file.name).join(",")
  );

  // Loose files are hand-picked, so a Connections.csv among them must not bin the others.
  const handPicked = await detectImportFiles([
    drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE),
    drop("work.ics", ICS),
    drop("my-contacts.csv", GOOGLE_CSV),
  ]);
  check(
    "a loose Connections.csv does not discard the other files dropped with it",
    handPicked.staged.map((d) => d.target).join(",") ===
      "linkedin_connections,contacts_file,calendar_ics",
    handPicked.staged.map((d) => d.target).join(",")
  );

  // ...but the same three INSIDE an export folder are gated.
  const insideFolder = await detectImportFiles([
    drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE, "LinkedInExport"),
    drop("work.ics", ICS, "LinkedInExport"),
    drop("my-contacts.csv", GOOGLE_CSV, "LinkedInExport"),
  ]);
  check(
    "the same files inside an export folder are gated to the members",
    insideFolder.staged.map((d) => d.target).join(",") === "linkedin_connections",
    insideFolder.staged.map((d) => d.target).join(",")
  );

  // The gate keys on the export's own member names, so an ordinary folder is unaffected.
  const ordinary = await detectImportFiles([
    drop("my-contacts.csv", GOOGLE_CSV, "exports"),
    drop("team.ics", ICS, "exports"),
  ]);
  check(
    "a folder that is not a LinkedIn export still sniffs normally",
    ordinary.staged.map((d) => d.target).sort().join(",") === "calendar_ics,contacts_file",
    ordinary.staged.map((d) => d.target).join(",")
  );

  // A folder holding either member IS a LinkedIn export, however it is named or trimmed: only
  // those two are taken. (A heuristic used to ask it to also LOOK like an archive, which let
  // the rest of a renamed or pared-down export through to be sniffed.)
  console.log("Any folder with a LinkedIn member");
  const renamedExport = await detectImportFiles([
    drop("Connections.csv", CONNECTIONS_WITH_PREAMBLE, "my-export"),
    drop("messages.csv", MESSAGES_CSV, "my-export"),
    drop("work.ics", ICS, "my-export"),
    drop("my-contacts.csv", GOOGLE_CSV, "my-export"),
  ]);
  check(
    "a renamed, trimmed export keeps only Connections.csv and messages.csv",
    renamedExport.staged.map((d) => d.target).join(",") === "linkedin_connections,linkedin_messages",
    renamedExport.staged.map((d) => `${d.file.name}:${d.target}`).join(" | ")
  );
  check(
    "a non-CSV is left out and says why; the other CSV is kept",
    renamedExport.ignored.length === 1 &&
      renamedExport.ignored[0].reason === LINKEDIN_LEFT_OUT &&
      renamedExport.exportFiles.some((f) => f.path === "my-contacts.csv" && f.role === "stored"),
    renamedExport.ignored.map((d) => `${d.file.name}:${d.reason}`).join(" | ")
  );
  const onlyMessages = await detectImportFiles([
    drop("messages.csv", MESSAGES_CSV, "Downloads"),
    drop("my-contacts.csv", GOOGLE_CSV, "Downloads"),
  ]);
  check(
    "a messages.csv alone makes it an export folder too",
    onlyMessages.staged.map((d) => d.file.name).join(",") === "messages.csv" &&
      onlyMessages.exportFiles.map((f) => f.path).sort().join(",") === "messages.csv,my-contacts.csv",
    onlyMessages.staged.map((d) => d.file.name).join(",")
  );
  const nested = await detectImportFiles([
    drop("CONNECTIONS.CSV", CONNECTIONS_WITH_PREAMBLE, "Takeout/linkedin/data"),
    drop("notes.csv", GOOGLE_CSV, "Takeout/linkedin/data"),
    drop("my-contacts.csv", GOOGLE_CSV, "Takeout/other"),
  ]);
  check(
    "any depth, any case — and only the folder the member sits in is gated",
    nested.staged.map((d) => d.file.name).sort().join(",") === "CONNECTIONS.CSV,my-contacts.csv" &&
      nested.exportFiles.map((f) => f.path).sort().join(",") === "CONNECTIONS.CSV,notes.csv",
    `${nested.staged.map((d) => d.file.name).join(",")} / ${nested.exportFiles.map((f) => f.path).join(",")}`
  );

  console.log("Contracts");
  const targets: ImportTarget[] = [
    "linkedin_connections",
    "contacts_file",
    "linkedin_messages",
    "linkedin_profile",
    "linkedin_positions",
    "linkedin_skills",
    "linkedin_alerts",
    "linkedin_education",
    "calendar_ics",
    "calendar_csv",
    "linkedin_export",
  ];
  check(
    "RUN_ORDER covers every importable target exactly once",
    targets.every((t) => RUN_ORDER.filter((r) => r === t).length === 1) &&
      RUN_ORDER.length === targets.length
  );
  check(
    "no reason reads like a file path or an error code",
    [...mixed.staged, ...mixed.ignored, ...twins.skipped].every(
      (d) => !/[/\\]|Error|undefined|null/.test(d.reason)
    )
  );

  if (failures) {
    console.error(`\n${failures} detection check${failures === 1 ? "" : "s"} failed`);
    process.exit(1);
  }
  console.log("\nimport detection smoke tests passed");
  process.exit(0);
}

void main();
