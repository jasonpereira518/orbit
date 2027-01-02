/**
 * Design harness — every panel state, side by side, on a plain web page.
 *
 * Chrome refuses browser automation on chrome-extension:// URLs, so the only
 * way to look at the panel has been to install it and squint. That is how a
 * completely unstyled build reached the user twice. This runs the *real*
 * <App/> beside a pretend tab and server on localhost, where it can be
 * screenshotted and iterated on — and it's also the only practical way to see
 * the states that are hard to produce on demand, like a sparse contact or a
 * failed save.
 *
 * Fixtures only, and nobody in them is real. Nothing is forked for the harness;
 * if it looks right here it looks right in the panel.
 *
 * The page lists every state. `?state=known` is one of them alone, filling the
 * window as the panel would; add `&dark` for the dark theme.
 */
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  ContactSnapshot,
  ConversationStarter,
  EventRoster,
  HomeResponse,
  MatchCandidate,
  MeResponse,
  PageCandidate,
  PageContext,
  ResolveResponse,
  SaveContactResponse,
} from "@contract";
import { installBrowser } from "@/lib/browser";
import { App } from "@/panel/App";
import { createFakeBrowser } from "./fake-browser";
import "@/styles/panel.css";

/* -------------------------------------------------------------------------- */
/* People                                                                     */
/* -------------------------------------------------------------------------- */

/** A drawn stand-in for a photo. */
const face = (back: string, skin: string, hair: string, shirt: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 76 76"><path fill="${back}" d="M0 0h76v76H0z"/><circle cx="38" cy="29" r="20" fill="${hair}"/><path fill="${shirt}" d="M10 76c2-17 14-22 28-22s26 5 28 22z"/><path fill="${skin}" d="M32 44h12v12a6 6 0 0 1-12 0z"/><circle cx="38" cy="34" r="14" fill="${skin}"/><path d="M33 40q5 4 10 0" fill="none" stroke="#2b1a14" stroke-width="1.6" stroke-linecap="round"/><circle cx="33" cy="33" r="1.5" fill="#2b1a14"/><circle cx="43" cy="33" r="1.5" fill="#2b1a14"/></svg>`
  )}`;

const AMARA_FACE = face("#e6c89c", "#7d4a2d", "#1d120d", "#1f5f5b");
const LUIS_FACE = face("#c9dccb", "#c98d62", "#1c1614", "#2b5487");
const PRIYA_FACE = face("#e8cad1", "#a86f4a", "#1a1212", "#8b3a55");
const BEN_FACE = face("#bcd0de", "#e8b48f", "#7b4a24", "#33465b");
const HANA_FACE = face("#cfe3da", "#eec39c", "#17130f", "#2f6f5b");

const DAY = 864e5;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const LONG = "Maximiliana Featherstonehaugh-Oyelaran";

type Read = { name: string | null; title?: string; company?: string; photo?: string };
const f = (value: string | null | undefined) =>
  value ? { value, source: "headline", confidence: "medium" as const } : null;

/** What the extractor hands over for a page. */
function pageOf(person: Read | null, url: string, over: Partial<PageContext> = {}): PageContext {
  return {
    schemaVersion: 1,
    site: "linkedin",
    adapterVersion: "linkedin-1",
    kind: person ? "person" : "unknown",
    url,
    sourceUrl: url,
    capturedAt: new Date().toISOString(),
    identity: {
      name: f(person?.name),
      headline: null,
      title: f(person?.title),
      company: f(person?.company),
      location: null,
      school: null,
      email: null,
      handle: null,
      profileUrl: person ? f(url) : null,
      photoUrl: f(person?.photo),
    },
    text: { blob: "profile text", truncated: false, charCount: 12, fromSelection: false },
    warnings: [],
    ...over,
  };
}

const profile = "https://www.linkedin.com/in/someone";
const amara = pageOf(
  { name: "Amara Osei", title: "VP Engineering", company: "Stripe", photo: AMARA_FACE },
  profile
);
const luis = pageOf({ name: "Luis Marte", title: "Partnerships", company: "Plaid", photo: LUIS_FACE }, profile);
const long = pageOf(
  { name: LONG, title: "Principal Distributed Systems Engineer", company: "Pemberton & Associates Holdings" },
  profile
);
const news = pageOf(null, "https://example.com/news", { site: "generic" });

const starters: ConversationStarter[] = [
  {
    id: "a0",
    text: "It was great grabbing coffee in Berlin. Did you ever end up writing that RFC on the billing migration?",
    kind: "reconnect",
    basis: "Berlin conversation about the billing migration",
    source: "ai",
  },
  {
    id: "a1",
    text: "Congrats on the move to Stripe. How's the VP Engineering role treating you?",
    kind: "congrats",
    basis: "Their profile now says VP Engineering at Stripe",
    source: "ai",
  },
];

const contact = (over: Partial<ContactSnapshot> = {}): ContactSnapshot => ({
  id: "c1",
  fullName: "Amara Osei",
  preferredName: null,
  company: "Stripe",
  title: "VP Engineering",
  location: "San Francisco",
  linkedinUrl: profile,
  xHandle: null,
  photoUrl: null,
  relationshipScore: 4,
  priorityLevel: 1,
  closeness: 0.72,
  closenessTier: "inner",
  lastInteractionAt: ago(150),
  daysSinceLastInteraction: 150,
  nextFollowUpAt: null,
  followUpStatus: "none",
  isFollowUpOverdue: false,
  tags: ["payments"],
  keyFacts: ["Rebuilding their billing stack", "Runs a payments newsletter"],
  sharedInterests: ["Distributed systems"],
  opportunities: ["Could intro to the infra team"],
  openActionItems: ["Send the intro to Priya on design"],
  aiSummary: "Runs payments engineering. You met in Berlin, over a billing migration.",
  notesPreview: null,
  recentInteractions: [
    {
      id: "i1",
      interactionType: "meeting",
      interactionDate: ago(150),
      summary: "Coffee in Berlin. Walked through their billing migration and the vendor lock-in problem.",
    },
  ],
  openReminders: [],
  ...over,
});
const DUE = ago(21);
const overdue = contact({
  isFollowUpOverdue: true,
  nextFollowUpAt: DUE,
  openReminders: [{ id: "r1", title: "Follow up", dueDate: DUE }],
});
/** The common one: imported, and nothing logged since. */
const sparse = contact({
  closenessTier: "outer",
  lastInteractionAt: null,
  daysSinceLastInteraction: null,
  keyFacts: [],
  sharedInterests: [],
  opportunities: [],
  openActionItems: [],
  aiSummary: null,
  recentInteractions: [],
});

/* -------------------------------------------------------------------------- */
/* The pretend server                                                         */
/* -------------------------------------------------------------------------- */

type Api = Record<string, (body: never) => unknown>;
const offline = () => {
  throw new TypeError("Failed to fetch");
};
const never = () => new Promise(() => {});

const resolved = (over: Partial<ResolveResponse> = {}): ResolveResponse => ({
  status: "none",
  contact: null,
  candidates: [],
  suggested: {
    fullName: null,
    firstName: null,
    lastName: null,
    company: null,
    title: null,
    location: null,
    school: null,
    email: null,
    linkedinUrl: null,
    xHandle: null,
    website: null,
    photoUrl: null,
    tagNames: [],
    howMet: "Found on LinkedIn",
  },
  changes: [],
  startersSeed: [],
  ...over,
});
const knows = (who: ContactSnapshot, over: Partial<ResolveResponse> = {}): Api => ({
  "POST /resolve": () => resolved({ status: "confident", contact: who, startersSeed: starters, ...over }),
});

const candidates: MatchCandidate[] = [
  { id: "c1", fullName: "Amara Osei", company: "Stripe", title: "Senior Engineer", reason: "Same name + company", confidence: 0.9 },
  { id: "c2", fullName: "A. Osei", company: "Stripe", title: "Product Manager", reason: "Same company", confidence: 0.6 },
];

const me: MeResponse = {
  contractVersion: 1,
  user: { name: "Test Person", email: "test@example.com", imageUrl: null },
  capabilities: { hasAiKey: true, hasApolloKey: false, aiProvider: "gemini", radarCaptureLinkedinActivity: true },
  stats: { contactCount: 412, dueFollowUpCount: 3 },
  plan: { id: "orbit", label: "Orbit Pro", paid: true },
};
const outdated: Api = { "GET /me": () => ({ ...me, contractVersion: 99 }) };

const found = (id: string, fullName: string, title: string, company: string, photoUrl: string | null) => ({
  id,
  fullName,
  title,
  company,
  photoUrl,
});
const home: HomeResponse = {
  today: new Date().toISOString().slice(0, 10),
  dueReminders: [
    { id: "r1", title: "Follow up about the payments RFC", dueDate: DUE, overdue: true, contact: { id: "c1", fullName: "Amara Osei", photoUrl: null } },
    { id: "r2", title: "Send the deck", dueDate: ago(2), overdue: true, contact: { id: "c3", fullName: "Priya Nair", photoUrl: null } },
    { id: "r3", title: "Book the venue", dueDate: ago(0), overdue: false, contact: null },
  ],
  dueReminderTotal: 3,
  recentContacts: [
    found("c1", "Amara Osei", "VP Engineering", "Stripe", AMARA_FACE),
    found("c3", "Priya Nair", "Design Lead", "Linear", PRIYA_FACE),
    found("c4", "Ben Adeyemi", "Data Engineer", "Ramp", BEN_FACE),
    found("c5", "Hana Kim", "Founder", "Mercury", HANA_FACE),
    found("c6", LONG, "Principal Distributed Systems Engineer", "Pemberton & Associates Holdings", null),
  ],
};
const atHome = (over: Partial<HomeResponse>): Api => ({ "GET /home": () => ({ ...home, ...over }) });

const SERVER: Api = {
  "GET /me": () => me,
  "GET /home": () => home,
  "GET /contacts": () => ({ results: home.recentContacts }),
  "GET /events": () => ({ events: [{ id: "e1", title: "Payments meetup", startsAt: ago(1) }, { id: "e2", title: "Demo night", startsAt: ago(8) }] }),
  "POST /resolve": () => resolved({ startersSeed: [starters[1]] }),
  "POST /starters": () => ({ mode: "reconnect", starters, degraded: false }),
  "POST /interactions": () => ({ interaction: { id: "i2", interactionDate: null }, contact: { id: "c1", lastInteractionAt: null, nextFollowUpAt: null }, warnings: [] }),
  "POST /follow-ups": () => ({ contactId: "c1", nextFollowUpAt: null, reminderId: null }),
  "POST /contacts": () => ({ contact: { ...sparse, fullName: "Luis Marte" }, created: true, warnings: [] }),
  "POST /reminders": (body: { reminderId?: string }) => ({
    reminderId: body.reminderId ?? "r1",
    completion: body.reminderId ? { reminderId: body.reminderId, previousStatus: "pending", closedActionItemIds: [], clearedFollowUp: null } : null,
    restored: !body.reminderId,
  }),
};

/* -------------------------------------------------------------------------- */
/* States                                                                     */
/* -------------------------------------------------------------------------- */

type Step = string | { type: string; into: string } | { answer: Api } | "icon";
type State = {
  label: string;
  /** Null is a tab nobody clicked the icon on; a string is a page Chrome won't let Orbit read. */
  page: PageContext | string | null;
  api?: Api;
  signedOut?: boolean;
  /** What to do once it is up: a button to press, by its name, or something to type. */
  steps?: Step[];
};

const roster = (guests: PageCandidate[]): EventRoster => ({ title: "Payments demo night", guests });
const guest = (name: string): PageCandidate => ({ name });
const connection = (name: string, subtitle: string): PageCandidate => ({
  name,
  profileUrl: `${profile}-${name.length}`,
  subtitle,
});
const connections = (people: PageCandidate[]) =>
  pageOf(null, "https://www.linkedin.com/mynetwork/invite-connect/connections/", { kind: "list", candidates: people });
const luma = (guests: PageCandidate[]) =>
  pageOf(null, "https://lu.ma/demo", { site: "luma", kind: "list", roster: roster(guests) });
const draft: Step = { type: "Met at the payments meetup", into: "Where does this person fit?" };

const STATES: Record<string, State> = {
  home: { label: "Home", page: news },
  "home-unclicked": { label: "Home, a tab nobody clicked", page: null },
  "home-unreadable": { label: "Home, a page Orbit can't read", page: "chrome://settings" },
  "home-nothing-due": { label: "Home, nothing due", page: news, api: atHome({ dueReminders: [], dueReminderTotal: 0 }) },
  "home-one": { label: "Home, one due", page: news, api: atHome({ dueReminders: home.dueReminders!.slice(2), dueReminderTotal: 1 }) },
  "home-more": { label: "Home, more than fit", page: news, api: atHome({ dueReminderTotal: 12 }) },
  "home-no-reminders": { label: "Home, a plan without Reminders", page: news, api: atHome({ dueReminders: null, dueReminderTotal: 0 }) },
  "home-failed": { label: "Home, couldn't load", page: news, api: { "GET /home": offline } },
  "home-loading": { label: "Home, loading", page: news, api: { "GET /home": never } },
  "home-done": {
    label: "Home, just marked done",
    page: news,
    steps: [
      { answer: atHome({ dueReminders: home.dueReminders!.filter((r) => r.id !== "r2"), dueReminderTotal: 2 }) },
      'Mark "Send the deck" done',
    ],
  },
  "home-note": { label: "Home, a note about someone", page: news, steps: ["PNPriya NairDesign Lead · Linear"] },
  "home-signed-out": { label: "Home, signed out", page: null, signedOut: true },
  known: { label: "Known, follow-up overdue", page: amara, api: knows(overdue) },
  "known-spoken": { label: "Known, spoken before", page: amara, api: knows(contact()) },
  "known-never": { label: "Known, never spoken", page: amara, api: knows(sparse) },
  "known-changed": {
    label: "Known, their role changed",
    page: amara,
    api: knows(contact(), {
      changes: [
        { field: "title", from: "Senior Engineer", to: "VP Engineering" },
        { field: "company", from: "Acme", to: "Stripe" },
      ],
    }),
  },
  "known-long": {
    label: "Known, a long name",
    page: long,
    api: knows({ ...overdue, fullName: LONG, closenessTier: "mid" }),
  },
  "known-post": { label: "Known, on their post", page: { ...amara, kind: "post" }, api: knows(sparse) },
  "known-note": {
    label: "Known, writing a note",
    page: amara,
    api: knows(overdue),
    steps: ["Note", { type: "Owes me the RFC", into: "What happened?" }],
  },
  "known-note-signed-out": {
    label: "Known, signed out while writing a note",
    page: amara,
    api: knows(overdue),
    steps: ["Note", { type: "Owes me the RFC", into: "What happened?" }, "sign-out"],
  },
  "known-note-other-account": {
    label: "Known, another account signed in while writing a note",
    page: amara,
    api: { ...knows(contact()), ...outdated },
    steps: ["Note", { type: "Owes me the RFC", into: "What happened?" }, "other-account"],
  },
  "known-done": {
    label: "Known, just marked done",
    page: amara,
    api: knows(overdue),
    steps: [{ answer: knows(contact()) }, "Done"],
  },
  "known-done-failed": {
    label: "Known, Done didn't work",
    page: amara,
    api: { ...knows(overdue), "POST /reminders": offline },
    steps: ["Done"],
  },
  "known-activity": {
    label: "Known, their activity page",
    page: { ...amara, sourceUrl: "https://www.linkedin.com/in/someone/recent-activity/all/" },
    api: knows(contact()),
  },
  new: { label: "New", page: luis },
  "new-thin": { label: "New, only a name", page: pageOf({ name: "Luis Marte" }, profile) },
  "new-nameless": { label: "New, no name", page: pageOf({ name: null }, profile) },
  "new-long": { label: "New, a long name", page: long },
  "new-saving": { label: "New, being saved", page: luis, api: { "POST /contacts": never }, steps: ["Add Luis to your orbit"] },
  ambiguous: {
    label: "Might be known",
    page: amara,
    api: { "POST /resolve": () => resolved({ status: "ambiguous", candidates }) },
  },
  roster: { label: "Guest list", page: luma(["Amara Osei", "Ben Adeyemi", "Hana Kim", LONG].map(guest)) },
  "roster-empty": { label: "Guest list, not open", page: luma([]) },
  connections: {
    label: "Your connections",
    page: connections([
      connection("Ben Adeyemi", "Data Engineer at Ramp"),
      connection("Hana Kim", "Founder at Mercury"),
      connection(LONG, "Principal Distributed Systems Engineer at Pemberton & Associates Holdings"),
    ]),
  },
  "connections-empty": { label: "Your connections, none showing", page: connections([]) },
  feed: { label: "The feed", page: pageOf(null, "https://www.linkedin.com/feed/", { kind: "list" }) },
  loading: { label: "Loading", page: amara, api: { "POST /resolve": never } },
  "signed-out": { label: "Signed out", page: amara, signedOut: true },
  "signed-out-waiting": { label: "Signed out, signing in", page: amara, signedOut: true, steps: ["Sign in to Orbit"] },
  error: {
    label: "Couldn't check",
    page: amara,
    api: { "POST /resolve": () => Promise.reject(new Error("Orbit had a problem answering.")) },
  },
  offline: { label: "Offline, nothing saved", page: amara, api: { "POST /resolve": offline } },
  "offline-saved": {
    label: "Offline, something saved",
    page: amara,
    api: knows(contact()),
    steps: [{ answer: { "POST /resolve": offline } }, "icon"],
  },
  update: { label: "A newer version", page: luis, api: outdated },
  strips: {
    label: "All four strips",
    page: luis,
    api: outdated,
    steps: [{ answer: { "POST /resolve": offline } }, "icon", draft, "move", "sign-out"],
  },
  settings: { label: "Settings", page: amara, api: { ...knows(overdue), ...outdated }, steps: ["Panel settings"] },
  "settings-signed-out": { label: "Settings, signed out", page: null, signedOut: true, steps: ["Panel settings"] },
};

/* -------------------------------------------------------------------------- */
/* One state, or all of them                                                  */
/* -------------------------------------------------------------------------- */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The panel's own code from the tab event up; only Chrome, the session and the server are pretend. */
async function show({ page, api = {}, signedOut, steps = [] }: State) {
  const server = { ...SERVER, ...api };
  window.fetch = async (input, init) => {
    const route = `${init?.method} ${String(input).split("/api/extension")[1]?.split("?")[0]}`;
    try {
      const data = await server[route]((init?.body ? JSON.parse(String(init.body)) : undefined) as never);
      // Someone added is known from then on.
      if (route === "POST /contacts") Object.assign(server, knows((data as SaveContactResponse).contact));
      return Response.json({ ok: true, data });
    } catch (error) {
      if (error instanceof TypeError) throw error; // out of reach, and any route not listed above
      return Response.json({ ok: false, error: { code: "server_error", message: (error as Error).message } }, { status: 500 });
    }
  };
  const session = { isLoaded: true, userId: signedOut ? null : "preview", getToken: async () => null };
  Object.assign(window, { previewSession: session });

  let tab = { id: 1, url: page === null ? "" : typeof page === "string" ? page : page.url, status: "complete" as const };
  let moved = () => {};
  let iconClicked: Parameters<ReturnType<typeof createFakeBrowser>["onIntent"]>[0] = () => {};
  installBrowser(
    createFakeBrowser({
      // What Chrome says about a copy loaded from a folder, and the longest answer.
      requestUpdateCheck: async () => "unsupported",
      activeTab: async () => tab,
      runExtractor: async () => (page && typeof page !== "string" ? { page } : undefined),
      onTabChange: (listener) => {
        moved = listener as () => void;
        return () => {};
      },
      onIntent: (listener) => {
        iconClicked = listener;
        return () => {};
      },
    })
  );

  const root = createRoot(document.getElementById("root")!);
  const render = () =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  render();

  for (const step of steps) {
    await wait(500);
    if (step === "icon") {
      iconClicked({ id: crypto.randomUUID(), at: Date.now(), kind: "action", tabId: 1, windowId: 1 });
    } else if (step === "move") {
      tab = { ...tab, id: 2, url: `${tab.url}-else` };
      moved();
    } else if (step === "sign-out" || step === "other-account") {
      session.userId = step === "sign-out" ? null : step;
      render();
    } else if (typeof step === "string") {
      const button = [...document.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === step || b.getAttribute("aria-label") === step
      );
      button?.focus();
      button?.click();
    } else if ("answer" in step) {
      Object.assign(server, step.answer);
    } else {
      const field = document.querySelector<HTMLTextAreaElement>(`[placeholder="${step.into}"]`)!;
      // React ignores a value set on the element itself; this is how a keystroke reaches it.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, step.type);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
}

function EveryState() {
  const [dark, setDark] = useState(false);
  const [width, setWidth] = useState(360);
  return (
    <div style={{ padding: 24, height: "100vh", overflow: "auto", boxSizing: "border-box" }}>
      <div style={{ display: "flex", gap: 12, marginBottom: 20 }}>
        <b>Orbit panel, every state</b>
        {[320, 360, 480].map((w) => (
          <button key={w} onClick={() => setWidth(w)} aria-pressed={w === width}>
            {w === width ? <u>{w}px</u> : `${w}px`}
          </button>
        ))}
        <button onClick={() => setDark(!dark)}>{dark ? "Light" : "Dark"}</button>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 24 }}>
        {Object.entries(STATES).map(([id, { label }]) => (
          <div key={id}>
            <a href={`?state=${id}${dark ? "&dark" : ""}`}>{label}</a>
            <iframe
              title={label}
              src={`?state=${id}${dark ? "&dark" : ""}`}
              style={{ display: "block", width, height: 700, marginTop: 6, border: "1px solid #8886" }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

const asked = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", asked.has("dark"));
const state = STATES[asked.get("state") ?? ""];
if (state) void show(state);
else createRoot(document.getElementById("root")!).render(<EveryState />);
