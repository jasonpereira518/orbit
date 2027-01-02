/**
 * The real <App/> beside a pretend browser tab, with a pretend session and
 * server. Everything between a tab event and the words on screen is the
 * panel's own code, so a test here reads as what a person does and sees.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, vi } from "vitest";
import type {
  ContactSearchResponse,
  ContactSearchResult,
  ContactSnapshot,
  FollowUpResponse,
  HomeResponse,
  LogInteractionResponse,
  MeResponse,
  PageContext,
  ReminderActionRequest,
  ReminderActionResponse,
  ReminderCompletion,
  ResolveRequest,
  ResolveResponse,
} from "@contract";
import { ApiError } from "@/lib/api";
import { chromeBrowser, installBrowser, type ActiveTab } from "@/lib/browser";
import type { Intent } from "@/lib/intents";
import { App } from "@/panel/App";
import { createFakeBrowser } from "../../dev/fake-browser";

const session = {
  isLoaded: true,
  userId: "user-a" as string | null,
  getToken: async () => null,
  lookAgain: async () => {},
};
vi.mock("@/panel/state/useSession", () => ({ useSession: () => session }));

/**
 * A tab, and what the extractor finds on it. An empty `url` is a tab nobody has
 * clicked the icon on: Chrome hides the address until they do.
 */
export type TestTab = {
  id: number;
  url: string;
  page?: PageContext;
  /** Defaults to a page that has finished loading. */
  status?: ActiveTab["status"];
};

/**
 * Answers by route, "POST /resolve". One that throws an `ApiError` is the server
 * refusing with that code and message; any other throw is a server out of reach.
 */
export type TestApi = Record<string, (body: unknown, query?: URLSearchParams) => unknown | Promise<unknown>>;

export type TestPanel = {
  text(): string;
  field(placeholder: string): HTMLInputElement | HTMLTextAreaElement;
  /** By the words on it, its title, or the name a screen reader gives it. */
  button(label: string): HTMLButtonElement;
  click(label: string): Promise<void>;
  type(placeholder: string, value: string): Promise<void>;
  /** The same id again is the tab itself navigating or loading; another id is a switch. */
  moveTo(tab: TestTab): Promise<void>;
  clickIcon(): Promise<void>;
  /** Out, or in again as the same person. */
  setSignedIn(value: boolean): Promise<void>;
  /**
   * Null is signed out, and undefined is Clerk not knowing yet. Another id is another account,
   * with no signed-out moment between the two.
   */
  signInAs(userId: string | null | undefined): Promise<void>;
  /**
   * Who has signed in in another tab, which the panel only learns by looking. Null is nobody;
   * one that throws is a look that fails.
   */
  elsewhere(who: () => string | null): void;
  /** The session a panel opened with `sessionLoaded: false` was waiting for. */
  loadSession(): Promise<void>;
  /** The next answer on this route waits until the returned function runs. */
  hold(route: string): () => Promise<void>;
  /** `query` is what followed the "?", as it was sent, and `by` whoever was signed in then. */
  requests: { route: string; query: string; body: unknown; by: string | null }[];
  browser: ReturnType<typeof createFakeBrowser>;
};

/** What a person sees, or a screen reader reads: `text()` has the hidden parts of the screen too. */
export const seen = () => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[hidden]").forEach((part) => part.remove());
  return copy.textContent ?? "";
};

/** All there is to see while something typed is held for an account that isn't the one signed in. */
export const ONLY_OTHERS_TEXT =
  "OrbitUnsaved text from another Orbit account — sign in to that one to save itDiscard";

let unmount = async () => {};

afterEach(async () => {
  await unmount();
  installBrowser(chromeBrowser);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Do something, then wait past the quarter second the panel gives a navigation to settle. */
const settle = (change: () => void = () => {}) =>
  act(async () => {
    change();
    await vi.advanceTimersByTimeAsync(300);
  });

export async function mountPanel({
  tab: opened,
  api,
  granted,
  sessionLoaded = true,
  signedIn = true,
}: {
  tab: TestTab;
  api: TestApi;
  granted?: string[];
  /** False is Clerk with no network: it never says who is signed in. */
  sessionLoaded?: boolean;
  signedIn?: boolean;
}): Promise<TestPanel> {
  await unmount();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  session.userId = signedIn ? "user-a" : null;
  session.isLoaded = sessionLoaded;
  session.lookAgain = async () => {};

  let tab = opened;
  // More than one part of the panel listens to the tabs.
  const event = <T extends (...args: never[]) => void>() => {
    const heard = new Set<T>();
    return {
      addListener: (listener: T) => void heard.add(listener),
      removeListener: (listener: T) => void heard.delete(listener),
      fire: (...args: Parameters<T>) => heard.forEach((listener) => listener(...args)),
    };
  };
  const onUpdated = event<Parameters<typeof chrome.tabs.onUpdated.addListener>[0]>();
  const onActivated = event<() => void>();
  let iconClicked: (intent: Intent) => void = () => {};
  const requests: TestPanel["requests"] = [];
  const unanswered: string[] = [];
  const held = new Map<string, Promise<void>>();

  // Like a real server, this one answers even when the panel has stopped listening.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const [path, query = ""] = url.split("/api/extension")[1].split("?");
    const route = `${init.method} ${path}`;
    const body: unknown = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ route, query, body, by: session.userId });
    if (!api[route]) unanswered.push(route);
    const wait = held.get(route);
    held.delete(route);
    try {
      const data = await api[route](body, new URLSearchParams(query));
      await wait;
      return { status: 200, json: async () => ({ ok: true, data }) };
    } catch (refusal) {
      if (!(refusal instanceof ApiError)) throw refusal;
      const { status, code, message } = refusal;
      return { status, json: async () => ({ ok: false, error: { code, message } }) };
    }
  });

  // The real tab listener, so a test hears only what Chrome's own events let through.
  vi.stubGlobal("chrome", { tabs: { onUpdated, onActivated } });
  const browser = createFakeBrowser({
    granted,
    activeTab: async () => ({ id: tab.id, url: tab.url, status: tab.status ?? "complete" }),
    // Every read hands over a new object, even for the same page.
    runExtractor: async () => ({ page: structuredClone(tab.page) }),
    onTabChange: chromeBrowser.onTabChange,
    onIntent: (listener) => {
      iconClicked = listener;
      return () => {};
    },
  });
  installBrowser(browser);

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  unmount = async () => {
    await act(async () => root.unmount());
    container.remove();
    unmount = async () => {};
  };

  const after = async (change?: () => void) => {
    await settle(change);
    if (unanswered.length) throw new Error(`This test's server has no answer for ${unanswered.join(", ")}`);
  };
  const find = <T extends Element>(kind: string, name: string, matches: (element: T) => boolean) => {
    const found = [...container.querySelectorAll<T>(kind)].find(matches);
    if (!found) throw new Error(`No ${kind} "${name}" in: ${container.textContent}`);
    return found;
  };
  /** Nobody can click or type in an `inert` or hidden part of the screen; scripted events would get through. */
  const reachable = <T extends Element>(element: T, name: string) => {
    if (element.closest("[inert], [hidden]")) {
      throw new Error(`"${name}" can't be reached: that part of the screen is inert or hidden`);
    }
    return element;
  };

  const panel: TestPanel = {
    text: () => container.textContent ?? "",
    field: (placeholder) =>
      find<HTMLInputElement | HTMLTextAreaElement>("input, textarea", placeholder, (f) => f.placeholder === placeholder),
    button: (label) =>
      find<HTMLButtonElement>(
        "button",
        label,
        (b) => b.textContent?.trim() === label || b.title === label || b.getAttribute("aria-label") === label
      ),
    click: (label) => after(() => reachable(panel.button(label), label).click()),
    type: (placeholder, value) =>
      after(() => {
        const field = reachable(panel.field(placeholder), placeholder);
        // React ignores a value set on the element itself; this is how a keystroke reaches it.
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    moveTo: (next) =>
      after(() => {
        const last = tab;
        tab = next;
        if (next.id !== last.id) return onActivated.fire();
        const url = next.url && next.url !== last.url ? { url: next.url } : {};
        onUpdated.fire(next.id, { status: next.status ?? "complete", ...url }, { active: true } as chrome.tabs.Tab);
      }),
    clickIcon: () =>
      after(() => {
        // The click is what lets Orbit see the address.
        tab = { ...tab, url: tab.url || (tab.page?.url ?? "") };
        iconClicked({ id: crypto.randomUUID(), at: Date.now(), kind: "action", tabId: tab.id, windowId: 1 });
      }),
    setSignedIn: (value) => panel.signInAs(value ? "user-a" : null),
    signInAs: (userId) =>
      after(() => {
        session.isLoaded = userId !== undefined;
        session.userId = userId ?? null;
        root.render(<App />);
      }),
    elsewhere: (who) => {
      session.lookAgain = async () => {
        const found = who();
        if (!found) return;
        session.userId = found;
        root.render(<App />);
      };
    },
    loadSession: () =>
      after(() => {
        session.isLoaded = true;
        root.render(<App />);
      }),
    hold: (route) => {
      let answer = () => {};
      held.set(route, new Promise((resolve) => (answer = resolve)));
      return () => after(answer);
    },
    requests,
    browser,
  };
  await after(() => root.render(<App />));
  return panel;
}

/* -------------------------------------------------------------------------- */
/* Two people Orbit knows, and a page about nobody                            */
/* -------------------------------------------------------------------------- */

const tabAt = (id: number, path: string, name: string | null): TestTab => {
  const url = `https://example.com/${path}`;
  return {
    id,
    url,
    page: {
      schemaVersion: 1,
      site: "generic",
      adapterVersion: "test-1",
      kind: name ? "person" : "unknown",
      url,
      sourceUrl: url,
      capturedAt: "2026-12-30T09:00:00.000Z",
      identity: {
        name: name ? { value: name, source: "h1", confidence: "high" } : null,
        headline: null,
        title: null,
        company: null,
        location: null,
        school: null,
        email: null,
        handle: null,
        profileUrl: null,
        photoUrl: null,
      },
      text: { blob: "", truncated: false, charCount: 0, fromSelection: false },
      warnings: [],
    },
  };
};

const contact = (id: string, fullName: string, aiSummary: string): ContactSnapshot => ({
  id,
  fullName,
  preferredName: null,
  company: null,
  title: null,
  location: null,
  linkedinUrl: null,
  xHandle: null,
  photoUrl: null,
  relationshipScore: 3,
  priorityLevel: 1,
  closeness: 0.5,
  closenessTier: "mid",
  lastInteractionAt: null,
  daysSinceLastInteraction: null,
  nextFollowUpAt: null,
  followUpStatus: null,
  isFollowUpOverdue: false,
  tags: [],
  keyFacts: [],
  sharedInterests: [],
  opportunities: [],
  openActionItems: [],
  aiSummary,
  notesPreview: null,
  recentInteractions: [],
  openReminders: [],
});

export const AMARA_ID = "contact-amara";
export const AMARA = tabAt(1, "amara-osei", "Amara Osei");
export const BEN = tabAt(2, "ben-adeyemi", "Ben Adeyemi");
export const NEWS = tabAt(3, "news", null);

const KNOWN: Record<string, ContactSnapshot | undefined> = {
  [AMARA.url]: contact(AMARA_ID, "Amara Osei", "Amara rebuilds billing systems."),
  [BEN.url]: contact("contact-ben", "Ben Adeyemi", "Ben runs a data team."),
};

const found = (id: string, fullName: string): ContactSearchResult => ({
  id,
  fullName,
  company: null,
  title: null,
  photoUrl: null,
});
/** On Home's recent list. Not Amara or Ben: their names appearing there would hide a stale record. */
export const CHLOE = found("contact-chloe", "Chloe Park");

/** What Done on Home's one reminder, "Send the deck", returns for its Undo. */
export const COMPLETION: ReminderCompletion = {
  reminderId: "reminder-deck",
  previousStatus: "pending",
  closedActionItemIds: ["action-1"],
  clearedFollowUp: {
    contactId: CHLOE.id,
    previousNextFollowUpAt: "2026-12-30T09:00:00.000Z",
    previousFollowUpStatus: "scheduled",
  },
};

export const SERVER: TestApi = {
  "GET /home": (): HomeResponse => ({
    today: "2026-12-30",
    dueReminders: [
      {
        id: COMPLETION.reminderId,
        title: "Send the deck",
        dueDate: "2026-12-30T09:00:00.000Z",
        overdue: false,
        contact: { id: CHLOE.id, fullName: CHLOE.fullName, photoUrl: null },
      },
    ],
    dueReminderTotal: 1,
    recentContacts: [CHLOE],
  }),
  "GET /contacts": (_, query): ContactSearchResponse => {
    const q = query!.get("q")!.toLowerCase();
    const everyone = [found(AMARA_ID, "Amara Osei"), found("contact-ben", "Ben Adeyemi"), CHLOE];
    return { results: everyone.filter((person) => person.fullName.toLowerCase().includes(q)) };
  },
  "POST /reminders": (body): ReminderActionResponse => {
    const asked = body as ReminderActionRequest;
    return asked.action === "complete"
      ? { reminderId: asked.reminderId, completion: { ...COMPLETION, reminderId: asked.reminderId }, restored: false }
      : { reminderId: asked.completion.reminderId, completion: null, restored: true };
  },
  "GET /me": (): MeResponse => ({
    contractVersion: 1,
    user: { name: "Test Person", email: null, imageUrl: null },
    capabilities: {
      hasAiKey: false,
      hasApolloKey: false,
      aiProvider: "none",
      radarCaptureLinkedinActivity: false,
    },
    stats: { contactCount: 2, dueFollowUpCount: 0 },
  }),
  "POST /resolve": (body): ResolveResponse => {
    const known = KNOWN[(body as ResolveRequest).page.url] ?? null;
    return {
      status: known ? "confident" : "none",
      contact: known,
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
        howMet: null,
      },
      changes: [],
      startersSeed: [],
    };
  },
  "POST /interactions": (body): LogInteractionResponse => ({
    interaction: { id: "interaction-1", interactionDate: null },
    contact: {
      id: (body as { contactId: string }).contactId,
      lastInteractionAt: null,
      nextFollowUpAt: null,
    },
    warnings: [],
  }),
  "POST /follow-ups": (body): FollowUpResponse => ({
    contactId: (body as { contactId: string }).contactId,
    nextFollowUpAt: null,
    reminderId: null,
  }),
};

const answersWith = (status: number, code: string, message: string) => (): never => {
  throw new ApiError(status, code, message);
};
/** An Orbit that can be reached and doesn't do what it was asked, and what the panel says of it. */
export const FAILURES = [
  {
    does: "refuses the sign-in",
    answer: answersWith(401, "unauthorized", "This Orbit account is suspended."),
    says: "Orbit didn't accept your sign-in",
    words: "Orbit answered: “This Orbit account is suspended.”",
  },
  {
    does: "has a problem",
    answer: answersWith(500, "server_error", "Something broke at Orbit."),
    says: "Orbit couldn't check this page",
    words: "Something broke at Orbit.",
  },
  {
    does: "is asked too often",
    answer: answersWith(429, "rate_limited", "Too many requests just now."),
    says: "Orbit couldn't check this page",
    words: "Too many requests just now.",
  },
];

/** Beside Amara, half way through a note about her. */
export async function typing(): Promise<TestPanel> {
  const panel = await mountPanel({ tab: AMARA, api: SERVER });
  await panel.click("Note");
  await panel.type("What happened?", "Owes me the RFC");
  return panel;
}
