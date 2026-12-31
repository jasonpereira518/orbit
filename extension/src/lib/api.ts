import type {
  ContactSearchResponse,
  EventRosterResponse,
  ExtensionResponse,
  FollowUpRequest,
  FollowUpResponse,
  HomeResponse,
  LogConnectionsRequest,
  LogConnectionsResponse,
  LogInteractionRequest,
  LogInteractionResponse,
  MeResponse,
  PageContext,
  ParseResponse,
  RecentEventsResponse,
  ReminderActionRequest,
  ReminderActionResponse,
  ResolveResponse,
  SaveActivityRequest,
  SaveActivityResponse,
  SaveContactRequest,
  SaveContactResponse,
  ScanMatchRequest,
  ScanMatchResponse,
  ScanSaveRequest,
  ScanSaveResponse,
  StartersRequest,
  StartersResponse,
} from "@contract";
import { API_BASE, DEV_SECRET } from "./env";

export class ApiError extends Error {
  code: string;
  retryAfterSeconds?: number;
  candidates?: unknown;
  status: number;

  constructor(
    status: number,
    code: string,
    message: string,
    extra?: { retryAfterSeconds?: number; candidates?: unknown }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
    this.candidates = extra?.candidates;
  }
}

export type TokenGetter = () => Promise<string | null>;

/**
 * Which build is talking, so the server can tell installs and versions apart
 * (`extension_usage.version`, `extension_installed`). The manifest's own version, three plain
 * numbers; null where there is no extension runtime (the design preview in a normal tab), in
 * which case the header is simply not sent.
 */
export function extensionVersion(): string | null {
  try {
    const version = chrome.runtime.getManifest().version;
    return /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/**
 * Set by the service worker on install and cleared once the server has seen it. The first
 * `/me` after install carries `X-Orbit-Install: 1`, which is how the server learns this
 * account installed the extension; every later `/me` is just a session probe.
 */
export const INSTALL_PENDING_KEY = "orbitInstallPending";

async function installPending(): Promise<boolean> {
  try {
    const stored = await chrome.storage.local.get(INSTALL_PENDING_KEY);
    return stored[INSTALL_PENDING_KEY] === true;
  } catch {
    return false;
  }
}

async function clearInstallPending(): Promise<void> {
  try {
    await chrome.storage.local.remove(INSTALL_PENDING_KEY);
  } catch {
    // The marker stays and the next /me sends it again; the server counts an account once.
  }
}

/** With no network Clerk goes on trying for minutes, longer than anyone waits for an answer. */
const TOKEN_WAIT_MS = 10_000;

/** The code says "offline", but it can also be Clerk that refuses, or a server that never answers. */
const unreachable = () => new ApiError(0, "offline", "Orbit is unreachable.");

/** A call that can't get its token has not reached Orbit, and Clerk's own words for that are for developers. */
async function tokenFrom(getToken: TokenGetter, signal?: AbortSignal): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      getToken(),
      new Promise<never>((_, tooLate) => (timer = setTimeout(tooLate, TOKEN_WAIT_MS))),
    ]);
  } catch {
    signal?.throwIfAborted();
    throw unreachable();
  } finally {
    clearTimeout(timer);
  }
}

async function request<T>(
  path: string,
  init: RequestInit,
  getToken: TokenGetter,
  signal?: AbortSignal
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  const version = extensionVersion();
  if (version) headers.set("x-orbit-extension-version", version);

  const token = await tokenFrom(getToken, signal);
  if (token) headers.set("authorization", `Bearer ${token}`);
  else if (DEV_SECRET) headers.set("x-orbit-dev-secret", DEV_SECRET);

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers, signal });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw unreachable();
  }

  let payload: ExtensionResponse<T>;
  try {
    payload = (await res.json()) as ExtensionResponse<T>;
  } catch {
    throw new ApiError(res.status, "server_error", "Orbit sent an unreadable response.");
  }

  if (!payload.ok) {
    throw new ApiError(res.status, payload.error.code, payload.error.message, {
      retryAfterSeconds: payload.error.retryAfterSeconds,
      candidates: payload.error.candidates,
    });
  }
  return payload.data;
}

let ticks = 0;
/** Later than every tick before it. A count, not a time, since two moments can share a time. */
export const tick = () => ++ticks;

/**
 * An answer, and the `tick` it was asked for at. One asked for before something was
 * changed from here may not know about the change (see `useDone`).
 */
export type Asked<T> = T & { askedAt: number };

async function stamped<T>(ask: () => Promise<T>): Promise<Asked<T>> {
  const askedAt = tick();
  return { ...(await ask()), askedAt };
}

/** What follows "?" or "#" in the address the tab shows can be a token, and the server has no use for it. */
const withoutQuery = (page: PageContext): PageContext => ({ ...page, sourceUrl: page.sourceUrl.replace(/[?#].*/s, "") });

/**
 * The names an adapter listed (an event's guests, your connections, LinkedIn's people search) stay
 * in the browser. Only Save on a guest list sends them, and Log the ticked ones. A list on any
 * other page is part of `text`, and goes with it.
 */
const withoutLists = (page: PageContext): PageContext => ({
  ...withoutQuery(page),
  roster: undefined,
  candidates: undefined,
});

export function createApi(getToken: TokenGetter) {
  const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body) }, getToken, signal);

  return {
    me: async (signal?: AbortSignal) => {
      const install = await installPending();
      const me = await request<MeResponse>(
        "/me",
        { method: "GET", headers: install ? { "x-orbit-install": "1" } : undefined },
        getToken,
        signal
      );
      // Only after the server answered: a failed or signed-out probe must not eat the marker.
      if (install) void clearInstallPending();
      return me;
    },

    /**
     * `contactId` is who the panel already knows this page to be about, if it does. The lookup
     * goes by address and name, so the page's text stays here.
     */
    resolve: (page: PageContext, { contactId, signal }: { contactId?: string; signal?: AbortSignal } = {}) =>
      stamped(() => {
        const text = { blob: "", truncated: false, charCount: 0, fromSelection: false };
        return post<ResolveResponse>("/resolve", { page: { ...withoutLists(page), text }, contactId }, signal);
      }),

    parseProfile: (page: PageContext, signal?: AbortSignal) =>
      post<ParseResponse>("/parse", { page: withoutLists(page) }, signal),

    saveEventRoster: (page: PageContext, signal?: AbortSignal) =>
      post<EventRosterResponse>("/event-roster", { page: withoutQuery(page) }, signal),

    recentEvents: (signal?: AbortSignal) =>
      request<RecentEventsResponse>("/events", { method: "GET" }, getToken, signal),

    logConnections: (body: LogConnectionsRequest, signal?: AbortSignal) =>
      post<LogConnectionsResponse>("/log-connections", body, signal),

    starters: (body: StartersRequest, signal?: AbortSignal) =>
      post<StartersResponse>("/starters", { ...body, page: withoutLists(body.page) }, signal),

    saveContact: (body: SaveContactRequest, signal?: AbortSignal) =>
      stamped(() => post<SaveContactResponse>("/contacts", { ...body, page: withoutLists(body.page) }, signal)),

    logInteraction: (body: LogInteractionRequest, signal?: AbortSignal) =>
      post<LogInteractionResponse>("/interactions", body, signal),

    followUp: (body: FollowUpRequest, signal?: AbortSignal) =>
      post<FollowUpResponse>("/follow-ups", body, signal),

    saveActivity: (body: SaveActivityRequest, signal?: AbortSignal) =>
      post<SaveActivityResponse>("/signals", body, signal),

    /** "Scan this page", step one: which of these authors are contacts (profile links only). */
    scanMatch: (body: ScanMatchRequest, signal?: AbortSignal) =>
      post<ScanMatchResponse>("/signals/scan", body, signal),

    /** Step two: only the matched contacts' posts. */
    scanSave: (body: ScanSaveRequest, signal?: AbortSignal) =>
      post<ScanSaveResponse>("/signals/scan/save", body, signal),

    /** Per-account LinkedIn avatar sync (never enters the shared pool). */
    syncAvatars: (
      avatars: Array<{ slug: string; photoUrl: string }>,
      signal?: AbortSignal,
      opts?: { force?: boolean }
    ) =>
      post<{ matched: number; saved: number }>(
        "/avatars",
        opts?.force ? { avatars, force: true } : { avatars },
        signal
      ),

    /** What Home shows. `tz` decides which reminders count as due today. */
    home: (tz: string, signal?: AbortSignal) =>
      stamped(() =>
        request<HomeResponse>(`/home?tz=${encodeURIComponent(tz)}`, { method: "GET" }, getToken, signal)
      ),

    /** Mark a reminder done, or take that back with what it returned. */
    reminder: (body: ReminderActionRequest, signal?: AbortSignal) =>
      post<ReminderActionResponse>("/reminders", body, signal),

    searchContacts: (q: string, signal?: AbortSignal) =>
      request<ContactSearchResponse>(
        `/contacts?q=${encodeURIComponent(q)}`,
        { method: "GET" },
        getToken,
        signal
      ),
  };
}

export type OrbitApi = ReturnType<typeof createApi>;
