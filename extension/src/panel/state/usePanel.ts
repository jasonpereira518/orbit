import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ConversationStarter,
  ParseResponse,
  MeResponse,
  PageContext,
  ResolveResponse,
  SaveContactResponse,
  StartersDegradedReason,
} from "@contract";
import { ApiError, createApi, type Asked } from "@/lib/api";
import { browser } from "@/lib/browser";
import { shouldAccept, targetKey, type Intent } from "@/lib/intents";
import { isPersonPage, readActivePage, type PageReadReason, type PageReadResult } from "@/lib/page";
import { decideFollow } from "./follow";
import { pageKey } from "./page-scope";
import { useSession } from "./useSession";

export type PanelPhase =
  | "loading"
  | "signed-out"
  | "unsupported"
  | "needs-permission"
  | "error"
  | "ready";

export type PanelState = {
  phase: PanelPhase;
  /** Who was signed in when this was read. While something typed holds the screen, they may have gone since. */
  account: string | null;
  page: PageContext | null;
  pageError: string | null;
  /** Why the read failed, discriminated — so the panel can branch on the
   *  actual cause instead of pattern-matching the display copy. */
  pageErrorReason: PageReadReason | null;
  me: MeResponse | null;
  /** Who `me` is about. With no `me`, the server refused their session. */
  meAccount: string | null;
  /** What the server said when it last refused someone who is signed in. */
  refusal: string | null;
  /** Which contract the server speaks, whoever it is that asked. */
  contractVersion: number | null;
  resolved: Asked<ResolveResponse> | null;
  resolving: boolean;
  /** A quiet re-read after a save: the body stays and dims instead of going to skeletons. */
  settling: boolean;
  starters: ConversationStarter[];
  /** Fields a model read from the page; fills rows the adapter left empty. */
  parsed: ParseResponse | null;
  parsing: boolean;
  startersLoading: boolean;
  startersDegraded: boolean;
  startersDegradedReason: StartersDegradedReason | null;
  error: string | null;
  /** The failure's machine-readable cause. The panel branches on this; matching
   *  on `error` copy meant rewording a sentence silently changed behaviour. */
  errorCode: string | null;
  /** Set when the user navigated away while holding unsaved work. */
  pendingUrl: string | null;
  /** Who this page is about changed in Orbit while something typed here isn't saved. */
  changedInOrbit: boolean;
  /** Someone just added from this page, whom something typed in the add form since keeps off screen. */
  added: Known | null;
};

/** What Orbit said about a page (see `pageKey`). */
type Known = { key: string; resolved: Asked<ResolveResponse> };

const INITIAL: PanelState = {
  phase: "loading",
  account: null,
  page: null,
  pageError: null,
  pageErrorReason: null,
  me: null,
  meAccount: null,
  refusal: null,
  contractVersion: null,
  resolved: null,
  resolving: true,
  settling: false,
  starters: [],
  parsed: null,
  parsing: false,
  startersLoading: false,
  startersDegraded: false,
  startersDegradedReason: null,
  error: null,
  errorCode: null,
  pendingUrl: null,
  changedInOrbit: false,
  added: null,
};

/**
 * How long a `/me` response stays good for.
 *
 * It answers "who am I, what can I do" — which does not change while the user
 * browses. Re-fetching it on every navigation made each profile cost four calls
 * against a 60/minute budget, so roughly fifteen profiles a minute rate-limited
 * the people who use the extension most.
 */
const ME_TTL_MS = 5 * 60_000;

/** How long the session may take to load before the panel says Orbit can't be reached. */
const SESSION_WAIT_MS = 5000;

const CANT_REACH = "Orbit can't be reached. Check your connection, then try again.";

export function usePanel() {
  const session = useSession();
  const { isLoaded, userId } = session;
  const [state, setState] = useState<PanelState>(INITIAL);
  const abortRef = useRef<AbortController | null>(null);
  // Something typed here isn't saved yet. Nothing may redraw the screen under it.
  const dirtyRef = useRef(false);
  /** The same, for what has to be drawn differently meanwhile. */
  const [unsaved, setUnsaved] = useState(false);
  // The session changed while something was typed, or a read failed, so there is one still to come.
  const readOwedRef = useRef(false);
  // The page on screen; null while the next one is being read. An answer about
  // any other page has come too late to show.
  const shownRef = useRef<PageContext | null>(null);
  // The last page Orbit actually resolved, kept independent of `state` so a
  // failed re-resolve of that *same* page can fall back to it (the "showing
  // what it had" promise) without ever showing it under a *different* page's
  // identity zone.
  const lastResolvedRef = useRef<Known | null>(null);
  // Counts `refresh`es, so that only the answer to the latest one is shown.
  const askedRef = useRef(0);
  // The phase now: a `refresh` can be asked for by a save that began in another one.
  const phaseRef = useRef(state.phase);
  phaseRef.current = state.phase;

  // Clerk hands back a new getToken identity on every render. Closing over it
  // directly made `api` -> `run` -> the mount effect all unstable, so the effect
  // re-ran on every render, called setState, and looped forever — which renders
  // as a blank panel. Read it through a ref so the api object is created once.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const api = useMemo(() => createApi(() => sessionRef.current.getToken()), []);

  const meCacheRef = useRef<{ at: number; value: MeResponse } | null>(null);
  const loadMe = useCallback(
    async (signal?: AbortSignal) => {
      const cached = meCacheRef.current;
      if (cached && Date.now() - cached.at < ME_TTL_MS) return cached.value;
      const meAccount = sessionRef.current.userId;
      const answered = (now: (s: PanelState) => Partial<PanelState>) => {
        signal?.throwIfAborted(); // whoever this is about may be gone
        setState((s) => ({ ...s, ...now(s) }));
      };
      try {
        const value = await api.me(signal);
        answered(() => ({ me: value, meAccount, contractVersion: value.contractVersion }));
        meCacheRef.current = { at: Date.now(), value };
        return value;
      } catch (error) {
        const { code, message } = error as ApiError;
        if (code === "unauthorized") {
          meCacheRef.current = null;
          answered(() => ({ me: null, meAccount, refusal: message }));
        } else {
          // It was refused before. Whether it still is, nobody has said.
          answered((s) => (s.me ? {} : { meAccount: null }));
        }
        throw error;
      }
    },
    [api]
  );

  /**
   * Ask who is signed in, for Settings, or `afresh` where the server has just refused them
   * something else. What is typed, and a read still owed, stay as they are.
   */
  const askMe = useCallback(
    async (afresh = false) => {
      if (afresh) meCacheRef.current = null;
      await loadMe(abortRef.current?.signal).catch(() => undefined);
    },
    [loadMe]
  );

  // A session that ended must leave nothing behind for the next sign-in, which
  // may be someone else's, to read as still current.
  const forgetAccount = useCallback(() => {
    meCacheRef.current = null;
    lastResolvedRef.current = null;
  }, []);

  const loadStarters = useCallback(
    async (page: PageContext, contactId: string | null) => {
      setState((s) => ({ ...s, startersLoading: true }));
      try {
        const result = await api.starters({ page, contactId, limit: 3 });
        if (page !== shownRef.current) return;
        setState((s) => ({
          ...s,
          starters: result.starters,
          startersDegraded: result.degraded,
          startersDegradedReason: result.degradedReason ?? null,
          startersLoading: false,
        }));
      } catch {
        // Suggestions are a nice-to-have: on failure the seed stays and the
        // section quietly stops loading rather than showing an error.
        if (page === shownRef.current) setState((s) => ({ ...s, startersLoading: false }));
      }
    },
    [api]
  );

  /** What to say, once Orbit has answered about a page: what came with the answer, then the AI's. */
  const suggest = useCallback(
    (page: PageContext, resolved: ResolveResponse, { capabilities: { hasAiKey } }: MeResponse) => {
      setState((s) => ({
        ...s,
        starters: resolved.startersSeed,
        // Only `loadStarters` (below) can confirm a *real* AI degradation
        // reason; but absent an AI key at all, it's never called, so without
        // this the panel would silently show undegraded seed starters with no
        // "from your notes" credit and no explanation.
        startersDegraded: !hasAiKey,
        startersDegradedReason: hasAiKey ? null : "no_api_key",
      }));
      // Beside a page about no one they would be written and never shown.
      if (hasAiKey && (isPersonPage(page) || resolved.contact)) {
        void loadStarters(page, resolved.contact?.id ?? null);
      }
    },
    [loadStarters]
  );

  /**
   * Read the page with a model in parallel with resolution. Nothing waits on it: the record is
   * already complete and submittable from the adapter's fields, and these only fill the gaps. On
   * a page about no one there is no record to fill, so what is on it goes nowhere.
   */
  const parse = useCallback(
    (page: PageContext, signal?: AbortSignal) => {
      if (!page.text.blob || !isPersonPage(page)) return;
      setState((s) => ({ ...s, parsing: true }));
      void api
        .parseProfile(page, signal)
        .then((parsed) => {
          if (signal?.aborted) return;
          setState((s) => ({ ...s, parsed, parsing: false }));
        })
        .catch(() => setState((s) => ({ ...s, parsing: false })));
    },
    [api]
  );

  /**
   * Where a read that failed ends. Something typed keeps the screen it is on, whatever went
   * wrong (see `stale` in App), and the page is read again once it is let go of.
   */
  const fail = useCallback(
    (error: unknown) => {
      const { code, message } = error as ApiError;
      const offline = code === "offline";
      const refused = code === "unauthorized";
      const typed = dirtyRef.current;
      if (refused) forgetAccount();
      if (typed && !offline) readOwedRef.current = true;
      const meAccount = sessionRef.current.userId;
      setState((s) => ({
        ...s,
        phase: refused && !typed ? "signed-out" : "error",
        error: offline ? CANT_REACH : message,
        errorCode: code ?? "server_error",
        // As `loadMe` has it, so that Settings says the same.
        ...(refused ? { me: null, meAccount, refusal: message } : {}),
        resolving: false,
        // Otherwise untouched: either it's the same page's last-known
        // data (kept by `run`) or it was already cleared for a new page.
        resolved: refused && !typed ? null : s.resolved,
      }));
    },
    [forgetAccount]
  );

  const run = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    shownRef.current = null;
    // Not `userId`: a save begun under the last account may be what called this.
    const account = sessionRef.current.userId;

    // Reset the data slices but keep the shell — in a persistent panel,
    // blanking to INITIAL on every navigation is a full-panel flash several
    // times a minute. The identity zone holds the previous person until the
    // new local read lands ~40ms later, which reads as a cut, not a teardown.
    // `resolved` is deliberately NOT cleared here, unless another account was told
    // it — see below, once we know whether this run is for the same page as last time.
    setState((s) => ({
      ...s,
      account,
      // What the last read ended on is over before Orbit answers about this one: it failed, or
      // nobody was signed in and now someone is.
      phase:
        s.phase === "error" || (s.phase === "signed-out" && s.account !== account) ? "loading" : s.phase,
      resolved: s.account === account ? s.resolved : null,
      pendingUrl: null,
      changedInOrbit: false,
      added: null,
      resolving: true,
      settling: false,
      starters: [],
      parsed: null,
      parsing: false,
      startersLoading: false,
      startersDegraded: false,
      startersDegradedReason: null,
      error: null,
      errorCode: null,
      pageError: null,
      pageErrorReason: null,
    }));

    // Read the page first and paint it immediately — it's local, so this lands
    // in tens of milliseconds while the network work is still in flight.
    const read: PageReadResult = await readActivePage();
    // A newer run owns the panel: this page is no longer the one beside it.
    if (controller.signal.aborted) return;
    // Home stays up while a tab is being read, so a note may have been begun on it
    // since. Then this page waits, like any other the tab moves to mid-note.
    if (dirtyRef.current) {
      lastTargetRef.current = null;
      setState((s) => ({ ...s, pendingUrl: "another tab" }));
      return;
    }
    if (!read.ok) {
      setState((s) => ({
        ...s,
        phase: read.reason === "no-permission" ? "needs-permission" : "unsupported",
        pageError: read.message,
        pageErrorReason: read.reason,
        resolving: false,
        // The panel is now beside a tab it cannot read. Whatever it showed
        // before belongs to a different page, and leaving it up would put the
        // previous person beside someone else's profile.
        page: null,
        resolved: null,
      }));
      // Settings and the update notice are there beside any tab.
      if (userId) await loadMe(controller.signal).catch(() => undefined);
      return;
    }
    const page = read.page;
    shownRef.current = page;
    // Same page as the last successful resolve → put that record back, even if
    // a tab Orbit can't read came between (so a failed re-resolve still has it
    // to fall back on). A genuinely different page, or someone else at the same
    // address → clear it, so a resolve failure there can't surface a *previous*
    // person's record under the new identity zone.
    const last = lastResolvedRef.current;
    const same = last?.key === pageKey(page) ? last.resolved : null;
    setState((s) => ({
      ...s,
      page,
      resolved: same,
      // The tab has just been read, so stop asking for a click now rather than
      // when the server answers.
      phase: s.phase === "needs-permission" || s.phase === "unsupported" ? "loading" : s.phase,
    }));

    // Paint-first: everything above depends only on the local DOM read, so the
    // identity zone is on screen at ~40ms whether or not Clerk has finished
    // initialising. Gating this behind auth made the panel's first paint wait
    // on 1.3MB of SDK parse plus a session sync — the exact opposite of the
    // staged-arrival design. When the session resolves, `run` re-fires.
    if (!isLoaded) return;

    if (!userId) {
      setState((s) => ({ ...s, phase: "signed-out", resolving: false }));
      return;
    }

    // Best-effort passive LinkedIn avatar sync (strictly per-account, never blocks panel resolve).
    if (read.linkedinAvatars && read.linkedinAvatars.length > 0) {
      void api.syncAvatars(read.linkedinAvatars).catch(() => undefined);
    }

    parse(page, controller.signal);

    try {
      const [me, answer] = await Promise.all([
        loadMe(controller.signal),
        api.resolve(page, { contactId: same?.contact?.id, signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      // A write that finished meanwhile asked again (see `refresh`), and that
      // answer knows about it. This one may not.
      const newer = lastResolvedRef.current;
      const resolved = newer && newer !== last ? newer.resolved : answer;
      lastResolvedRef.current = { key: pageKey(page), resolved };

      setState((s) => ({ ...s, phase: "ready", resolved, resolving: false }));
      suggest(page, resolved, me);
    } catch (error) {
      if (!controller.signal.aborted) fail(error);
    }
  }, [api, fail, loadMe, parse, suggest, isLoaded, userId]);

  useEffect(() => {
    // A session that ends mid-sentence changes nothing on screen until the text
    // is saved or cancelled (see `setDirty`).
    if (dirtyRef.current) {
      readOwedRef.current = true;
      abortRef.current = new AbortController(); // for `askMe`, until that read
    } else void run();
    return () => {
      abortRef.current?.abort();
      if (!userId) return;
      // Whoever that was is gone, whether nobody is signed in now or someone else is.
      forgetAccount();
      if (!dirtyRef.current) setState(INITIAL);
    };
  }, [run, forgetAccount, userId]);

  /**
   * Has someone signed in in another tab since? Finding them changes the session, and the effect
   * above does the rest: it reads the page, or leaves what is typed on screen and owes it that
   * read. If it can't be asked, they are still signed out, as the screen says.
   */
  const lookAgain = useCallback(() => sessionRef.current.lookAgain().catch(() => undefined), []);

  /**
   * Follow the tab.
   *
   * Unlike a popup, the panel stays open while the user browses profile after
   * profile — so it has to keep up or it is lying. LinkedIn is an SPA and fires
   * onUpdated repeatedly during a single navigation, hence the debounce.
   *
   * What counts as "moved" is the tab AND its URL (`targetKey`), not the URL
   * alone. Under activeTab most tabs' URLs are invisible, and following by URL
   * skipped every one of them — so switching to an unclicked tab left the
   * previous person on screen. Now that switch re-reads, finds nothing it may
   * read, and says so.
   *
   * What keeps a grant (measured, extension/docs/permission-spike.md): SPA
   * route changes and full navigations within the same origin keep it; a
   * cross-origin navigation drops it; another tab needs its own click.
   */
  const lastTargetRef = useRef<string | null>(null);
  const lastIntentRef = useRef<string | null>(null);
  const windowIdRef = useRef<number | null>(null);
  /**
   * The tab a click or the mount read while its page was still loading. A site
   * built by script may have shown nothing yet, so it gets one more read when
   * it finishes. Only those two: doing it for every page someone browses to
   * would double the resolve and model calls.
   */
  const unfinishedTabRef = useRef<number | null>(null);

  /** Re-read if the panel is now beside something else — or `force` it, for a click. */
  const follow = useCallback(
    async (force = false) => {
      const tab = await browser().activeTab();
      const loading = tab?.status === "loading";
      const finished = !loading && tab?.id === unfinishedTabRef.current;
      if (force) {
        // The panel sends people to turn settings on, so a click asks again.
        meCacheRef.current = null;
        unfinishedTabRef.current = loading ? (tab?.id ?? null) : null;
      } else if (finished) {
        unfinishedTabRef.current = null;
      }

      const nextKey = targetKey(tab);
      const decision = decideFollow({
        servedKey: lastTargetRef.current,
        nextKey,
        dirty: dirtyRef.current,
        forced: force || finished,
      });
      if (decision === "read") {
        lastTargetRef.current = nextKey;
        void run();
        return;
      }
      const pendingUrl = decision === "hold" ? tab?.url || "another tab" : null;
      setState((s) => (s.pendingUrl === pendingUrl ? s : { ...s, pendingUrl }));
    },
    [run]
  );

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void follow(), 250);
    };
    const unsubscribe = browser().onTabChange(schedule);
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [follow]);

  /**
   * Hear toolbar clicks (see lib/intents). A click while the panel is open
   * just granted the tab beside it — same tab, often the same URL, so nothing
   * above fires. It is always a re-read, even if the target looks unchanged:
   * the page may have been unreadable a moment ago and readable now.
   */
  useEffect(() => {
    let cancelled = false;
    const accept = (value: unknown): value is Intent => {
      if (
        !shouldAccept(value, {
          now: Date.now(),
          windowId: windowIdRef.current,
          lastAcceptedId: lastIntentRef.current,
        })
      ) {
        return false;
      }
      lastIntentRef.current = value.id;
      void browser().clearIntent();
      return true;
    };

    void (async () => {
      // Asked in the same tick as the mount read above, so both see one tab.
      const tab = await browser().activeTab();
      // A session that changed mid-sentence read nothing, so what is served hasn't changed.
      if (!dirtyRef.current) {
        lastTargetRef.current = targetKey(tab);
        unfinishedTabRef.current = tab?.status === "loading" ? (tab.id ?? null) : null;
      }
      windowIdRef.current = await browser().currentWindowId();
      // The click that OPENED the panel is already being served by the mount
      // read; consume it so the change event below doesn't run it again.
      const pending = await browser().readIntent();
      if (!cancelled) accept(pending);
    })();

    const unsubscribe = browser().onIntent((value) => {
      if (!accept(value)) return;
      // With nobody signed in, this is also what someone does who has just signed in in another
      // tab. The tab is read first: finding them reads it again, as them.
      void follow(true).then(() => {
        const { isLoaded, userId } = sessionRef.current;
        if (isLoaded && !userId) return lookAgain();
      });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [follow, lookAgain]);

  /**
   * Re-run resolve after a write, so the panel reflects the new state. `quiet` (after a save)
   * keeps the body on screen, dimmed, rather than dropping it to skeletons. While something is
   * typed, or when asked for `inPlace`, the body stays exactly as it is: skeletons would take
   * the text, or the message just shown there, with them. If it fails, that is only said where
   * the read before it failed too: otherwise what is on screen still holds.
   */
  const refresh = useCallback(async (options?: { quiet?: boolean; inPlace?: boolean }) => {
    // Something typed keeps one account's page here after another has signed in, and the page is
    // nothing to that one.
    if (state.account !== sessionRef.current.userId) return;
    const page = shownRef.current;
    const key = state.page && pageKey(state.page);
    // A write can finish after the panel has moved on: nothing here to update.
    // The same page read again meanwhile still needs it.
    if (!page || pageKey(page) !== key) return;
    /** What Orbit last said about this page. */
    const known = () => {
      const last = lastResolvedRef.current;
      return last?.key === key ? last.resolved : null;
    };
    const flag = options?.quiet ? "settling" : dirtyRef.current || options?.inPlace ? null : "resolving";
    const done = flag ? { [flag]: false } : {};
    if (flag) setState((s) => ({ ...s, [flag]: true }));
    // After a read that failed, who is signed in may be missing too, and what AI read on the page.
    const signal = abortRef.current?.signal;
    const failed = phaseRef.current === "error";
    const me = failed ? loadMe(signal).catch(() => null) : null;
    if (failed) parse(page, signal);
    const asked = ++askedRef.current;
    const account = sessionRef.current.userId;
    /** The page has changed since, or who is signed in: what Orbit tells one is nothing to the next. */
    const over = () => page !== shownRef.current || account !== sessionRef.current.userId;
    try {
      const resolved = await api.resolve(page, { contactId: known()?.contact?.id });
      if (over()) return;
      // Asked again since, after another write: this answer may not know about it.
      if (asked !== askedRef.current) return setState((s) => ({ ...s, ...done }));
      const answered = { ...done, phase: "ready" as const, error: null, errorCode: null };
      const typed = dirtyRef.current;
      // Who the typed text is about was removed, merged or matched in Orbit, which is another
      // screen. This one stays until the text is dealt with.
      const last = known();
      if (typed && (resolved.contact?.id !== last?.contact?.id || resolved.status !== last?.status)) {
        readOwedRef.current = true;
        // After a sign-out there is nothing left to compare with, so nothing to say.
        return setState((s) => ({ ...s, ...answered, changedInOrbit: Boolean(last) }));
      }
      lastResolvedRef.current = { key, resolved };
      readOwedRef.current = false; // this was it
      setState((s) => ({ ...s, ...answered, resolved, changedInOrbit: false, added: typed ? s.added : null }));
      // The read that failed took the suggestions off the screen.
      const who = await me;
      if (who && !over()) suggest(page, resolved, who);
    } catch (error) {
      if (over()) return;
      setState((s) => ({ ...s, ...done, resolved: known() ?? s.resolved }));
      if (phaseRef.current === "error") fail(error);
    }
  }, [api, fail, loadMe, parse, suggest, state.account, state.page]);

  /** "Try again", or "I've signed in": read the page again, once there is someone to read it for. */
  const reload = useCallback(async () => {
    if (isLoaded && !userId) return lookAgain();
    const failed = state.phase === "error";
    // What is typed, or what Orbit had, is on screen, and stays there until it has answered.
    if (dirtyRef.current || (failed && state.resolved)) {
      // After an error `refresh` asks both, unless this is another account's page: then neither.
      const both = failed && state.account === userId;
      await Promise.all([both || askMe(), refresh({ inPlace: true })]);
      return;
    }
    // Clerk gives up for good when it can't load. Only opening the panel afresh asks again.
    if (!isLoaded) return window.location.reload();
    return run();
  }, [lookAgain, askMe, refresh, run, isLoaded, userId, state.account, state.phase, state.resolved]);

  /**
   * A view says whether it holds something typed and unsaved. Letting go of it
   * does at once whatever it was holding up: the next page, or a sign-out.
   */
  const setDirty = useCallback(
    (value: boolean) => {
      // From a page since left, such as a save that finished late: not its call.
      if (state.page !== shownRef.current) return;
      const letGo = dirtyRef.current && !value;
      dirtyRef.current = value;
      setUnsaved(value);
      if (!letGo) return;
      const readOwed = readOwedRef.current;
      readOwedRef.current = false;
      // What went wrong was said beside the text. That read is about to be made again.
      if (readOwed) setState((s) => (s.phase === "error" ? { ...s, phase: "loading", resolving: true } : s));
      void follow(readOwed);
    },
    [follow, state.page]
  );

  /**
   * Someone was just added. This is where it is decided whether the panel goes on to show them,
   * and the answer is whether it does. What was typed in the form they were added with is saved,
   * so that holds nothing up any more.
   */
  const showAdded = useCallback(
    (saved: Asked<SaveContactResponse>): boolean => {
      setDirty(false);
      const page = shownRef.current;
      const key = state.page && pageKey(state.page);
      if (!key || !state.resolved) return false;
      // The panel has moved on, or the save was made by someone who isn't signed in any more.
      if ((page && pageKey(page) !== key) || sessionRef.current.userId !== userId) return false;
      // From here on this page is about them, even if it is only now being read again. Orbit is
      // told so when it is asked, and if it can't answer, they are shown as they were saved.
      const { contact, askedAt } = saved;
      const resolved = { ...state.resolved, status: "confident" as const, contact, candidates: [], changes: [], askedAt };
      // Unless the page was read again meanwhile and something is typed in the form that came
      // back. That stays, and they wait until it is discarded.
      const held = dirtyRef.current;
      setState((s) => ({
        ...s,
        added: held ? { key, resolved } : null,
        // Back to the guess, "add as new" could be pressed for them again.
        resolved: !held && s.resolved?.status === "ambiguous" ? resolved : s.resolved,
      }));
      if (held) return false;
      lastResolvedRef.current = { key, resolved };
      void refresh({ quiet: true });
      return true;
    },
    [refresh, setDirty, state.page, state.resolved, userId]
  );

  /** Discard the held draft and move to the page the user is actually on. */
  const followPending = useCallback(() => {
    dirtyRef.current = false;
    setUnsaved(false);
    readOwedRef.current = false;
    // Whoever discards it may not be the one who added them, nor the one who was on that page.
    const own = state.account === userId;
    if (state.added && own) lastResolvedRef.current = state.added;
    // Nothing of the draft may stay up meanwhile, nor Home with it between two tabs Orbit can't read.
    setState((s) => ({
      ...s,
      phase: "loading",
      resolving: true,
      added: null,
      ...(own ? { resolved: s.added?.resolved ?? s.resolved } : { resolved: null, page: null, pendingUrl: null }),
    }));
    void follow(true);
  }, [follow, state.added, state.account, userId]);

  // With no connection the session never loads, and everything that waits for it would wait
  // for good. It is only said over `state`, which is ready to go on if the session does load.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (isLoaded) return;
    const timer = window.setTimeout(() => setWaited(true), SESSION_WAIT_MS);
    return () => {
      window.clearTimeout(timer);
      setWaited(false);
    };
  }, [isLoaded]);
  const unreachable = waited && !isLoaded;
  // What Orbit told one account is nothing to the next. Only something typed keeps it after them
  // (out of the next one's sight, see App), and once that is let go of, the tab is still to be
  // found and read. "loading" takes Home away too, with whatever it was saying to them.
  const theirs: PanelState =
    unsaved || state.account === userId
      ? state
      : { ...state, phase: state.account ? "loading" : state.phase, resolved: null };
  const shown: PanelState =
    // Not over Home, which says so itself and may have words in its search.
    unreachable && state.phase === "loading"
      ? {
          ...theirs,
          phase: "error",
          error: CANT_REACH,
          errorCode: "unreachable",
          resolving: false,
        }
      : theirs;

  return {
    state: shown,
    setState,
    api,
    /** Who is signed in: null is nobody, and undefined is not known while the session is still loading. */
    userId: isLoaded ? userId : undefined,
    unreachable,
    /** Something typed here isn't saved yet. */
    unsaved,
    askMe,
    reload,
    refresh,
    setDirty,
    showAdded,
    follow,
    followPending,
  };
}
