/**
 * The real <App/> beside a pretend browser tab, with a pretend session and
 * server. Everything between a tab event and the words on screen is the
 * panel's own code, so a test here reads as what a person does and sees.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, vi } from "vitest";
import type {
  ContactSnapshot,
  FollowUpResponse,
  LogInteractionResponse,
  MeResponse,
  PageContext,
  ResolveRequest,
  ResolveResponse,
} from "@contract";
import { chromeBrowser, installBrowser, type ActiveTab } from "@/lib/browser";
import type { Intent } from "@/lib/intents";
import { App } from "@/panel/App";
import { createFakeBrowser } from "../../dev/fake-browser";

const session = { isLoaded: true, isSignedIn: true, getToken: async () => null };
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

/** Answers by route, "POST /resolve". One that throws is a server out of reach. */
export type TestApi = Record<string, (body: unknown) => unknown | Promise<unknown>>;

export type TestPanel = {
  text(): string;
  field(placeholder: string): HTMLInputElement | HTMLTextAreaElement;
  /** By the words on it, or by its title when it is only an icon. */
  button(label: string): HTMLButtonElement;
  click(label: string): Promise<void>;
  type(placeholder: string, value: string): Promise<void>;
  /** The same id again is the tab itself navigating or loading; another id is a switch. */
  moveTo(tab: TestTab): Promise<void>;
  clickIcon(): Promise<void>;
  setSignedIn(value: boolean): Promise<void>;
  /** The next answer on this route waits until the returned function runs. */
  hold(route: string): () => Promise<void>;
  requests: { route: string; body: unknown }[];
  browser: ReturnType<typeof createFakeBrowser>;
};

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
}: {
  tab: TestTab;
  api: TestApi;
  granted?: string[];
}): Promise<TestPanel> {
  await unmount();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  session.isSignedIn = true;

  let tab = opened;
  let tabUpdated: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = () => {};
  let tabActivated = () => {};
  let iconClicked: (intent: Intent) => void = () => {};
  const requests: TestPanel["requests"] = [];
  const unanswered: string[] = [];
  const held = new Map<string, Promise<void>>();

  // Like a real server, this one answers even when the panel has stopped listening.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const route = `${init.method} ${url.split("/api/extension")[1].split("?")[0]}`;
    const body: unknown = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ route, body });
    if (!api[route]) unanswered.push(route);
    const wait = held.get(route);
    held.delete(route);
    const data = await api[route](body);
    await wait;
    return { json: async () => ({ ok: true, data }) };
  });

  // The real tab listener, so a test hears only what Chrome's own events let through.
  vi.stubGlobal("chrome", {
    tabs: {
      onUpdated: { addListener: (heard: typeof tabUpdated) => void (tabUpdated = heard), removeListener() {} },
      onActivated: { addListener: (heard: typeof tabActivated) => void (tabActivated = heard), removeListener() {} },
    },
  });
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
  /** Nobody can click or type in an `inert` part of the screen; scripted events would get through. */
  const reachable = <T extends Element>(element: T, name: string) => {
    if (element.closest("[inert]")) throw new Error(`"${name}" can't be reached: that part of the screen is inert`);
    return element;
  };

  const panel: TestPanel = {
    text: () => container.textContent ?? "",
    field: (placeholder) =>
      find<HTMLInputElement | HTMLTextAreaElement>("input, textarea", placeholder, (f) => f.placeholder === placeholder),
    button: (label) =>
      find<HTMLButtonElement>("button", label, (b) => b.textContent?.trim() === label || b.title === label),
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
        if (next.id !== last.id) return tabActivated();
        const url = next.url && next.url !== last.url ? { url: next.url } : {};
        tabUpdated(next.id, { status: next.status ?? "complete", ...url }, { active: true } as chrome.tabs.Tab);
      }),
    clickIcon: () =>
      after(() => {
        // The click is what lets Orbit see the address.
        tab = { ...tab, url: tab.url || (tab.page?.url ?? "") };
        iconClicked({ id: crypto.randomUUID(), at: Date.now(), kind: "action", tabId: tab.id, windowId: 1 });
      }),
    setSignedIn: (value) =>
      after(() => {
        session.isSignedIn = value;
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

export const SERVER: TestApi = {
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

/** Beside Amara, half way through a note about her. */
export async function typing(): Promise<TestPanel> {
  const panel = await mountPanel({ tab: AMARA, api: SERVER });
  await panel.click("Note");
  await panel.type("What happened?", "Owes me the RFC");
  return panel;
}
