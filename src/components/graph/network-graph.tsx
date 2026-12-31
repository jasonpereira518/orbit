"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { emitTourEvent } from "@/lib/tour/tour-events";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  getFullGraphData,
  getGraphContactDetail,
  refreshGraphData,
  refreshConstellationBatch,
} from "@/actions/graph";
import { decodeGraphPayload } from "@/lib/graph-wire";
import type { GraphPayload } from "@/components/graph/graph-chart-types";
import { useCornerClearance } from "@/lib/corner-clearance";
import Link from "next/link";
import { searchDashboardContacts } from "@/actions/search";
import { GRAPH_DRAW_MAX } from "@/lib/graph/draw-cap";
import type { KeywordSearchHit } from "@/lib/keyword-search";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ContactInspectPanel,
  type InspectSelection,
} from "@/components/graph/contact-inspect-panel";
import { contactStarData, type GraphNodeData } from "@/lib/graph-layout";
import { selectionForContact } from "@/lib/graph/sky-selection";
import { Starfield } from "@/components/graph/constellation-starfield";
import { SolarSystem } from "@/components/brand/solar-system";
import { useSmallSky } from "@/components/graph/use-small-sky";
import { useSkyRenderer } from "@/components/graph/use-sky-renderer";
import { prepareSkyLayout } from "@/lib/graph/prepare-sky-layout";
import {
  buildContactHaystackIndex,
  findClusterMatch,
  matchGraphContacts,
} from "@/lib/graph/search-match";
import {
  getIntroRun,
  markGraphChunkLoaded,
  subscribe as subscribeIntro,
} from "@/lib/graph/intro-signal";
import {
  STAGE_CHART_LAYER,
  STAGE_GROUND,
} from "@/lib/graph/stage-layers";
import {
  publishGraphScope,
  registerGraphScopeController,
} from "@/lib/graph/scope-signal";
import { clusterBrandColor } from "@/lib/school-color";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { refusalWithRefill } from "@/lib/ai-access-copy";
import { useViewerPlan } from "@/components/viewer-plan";
import {
  dismissBackgroundJob,
  finishBackgroundJob,
  startBackgroundJob,
  updateBackgroundJob,
} from "@/lib/background-jobs";
import {
  Filter,
  Home,
  Info,
  KeyRound,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";

/**
 * Module scope, deliberately — not an effect.
 *
 * This file is a lazily-imported chunk, and whether it has EVALUATED is the only honest answer
 * to "did this document already pay for the graph bundle". The intro asks that question before
 * the chunk request can even start, to decide whether the coming wait is worth covering.
 */
markGraphChunkLoaded();

function introInFlight() {
  const status = getIntroRun().status;
  return status === "running" || status === "arriving";
}

const GRAPH_REFETCH_MIN_MS = 60_000;

/** How long typing must pause before the camera flies to what the search matches. */
const SEARCH_REFRAME_DELAY_MS = 260;
/** Matches past the draw cap listed under the search box: enough to find someone, not a page. */
/** The chart's always-dark overlay surfaces: controls float over the night sky in either theme. */
const CHART_GLASS = "bg-[#080b12]/92";
const CHART_MENU = "bg-[#0a0e16]/95";
const OFF_CHART_HITS_MAX = 8;
/** When scoring was left to the background, look again once after this long. */
const SCORES_PENDING_REFETCH_MS = 15_000;

/** At most this long between refresh batches, even on a completely idle app. */
const REFRESH_YIELD_TIMEOUT_MS = 300;

/** Resolve once the browser has a free moment, or after REFRESH_YIELD_TIMEOUT_MS regardless. */
function yieldToApp(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout: REFRESH_YIELD_TIMEOUT_MS });
      return;
    }
    setTimeout(resolve, REFRESH_YIELD_TIMEOUT_MS);
  });
}

export function NetworkGraph({
  initialData = null,
  compact = false,
}: {
  initialData?: GraphPayload | null;
  compact?: boolean;
}) {
  /**
   * Which renderer draws the sky.
   *
   * Safe during render because this component is only ever rendered once its chunk has
   * loaded in the browser (`constellation-modules.ts`; never on the server, never in
   * hydration), so the answer is right on frame one — no flash, no double mount. The dashboard
   * preview takes the same branch: a 300px sky on a phone is where the DOM chart's cost
   * is least justified.
   */
  const smallSky = useSmallSky();
  /**
   * The two renderers, each in its own chunk, and only the one this viewport draws with is ever
   * requested: a phone must not download, parse, or mount `@xyflow/react` and the per-contact
   * DOM nodes that come with it. See `use-small-sky.ts` for which device gets which, and
   * `constellation-modules.ts` for why this is not `next/dynamic`. Null until it has loaded,
   * which after `preloadConstellation()` is usually never.
   */
  const renderer = useSkyRenderer(smallSky);

  const [data, setData] = useState<GraphPayload | null>(initialData);
  const [company, setCompany] = useState("all");
  const [school, setSchool] = useState("all");
  const [keyword, setKeyword] = useState("");
  const [minScore, setMinScore] = useState("1");
  const [search, setSearch] = useState("");
  /**
   * The viewer's own override of the constellation filter, for this session.
   *
   * A chart that removes most of somebody's network without saying so is indistinguishable
   * from data loss, so the control that announces it also has to be able to undo it.
   * Deliberately not persisted: engaged-only is the product's default and every visit starts
   * there.
   *
   * The wider set is FETCHED, not merely unhidden — the default payload does not carry the
   * people it isn't drawing — and it is DROPPED again the moment the view leaves it, so the
   * engaged-only default costs engaged-only memory. See `setScope`.
   */
  const [showAllStars, setShowAllStars] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  // `loadData` is memoised with no deps and must not resubscribe on every toggle, so it reads
  // the current scope through a ref rather than closing over the state.
  const showAllStarsRef = useRef(false);
  /**
   * The payload for each scope. `engaged` is kept — it is the default view, and the one a
   * refresh writes back into. `all` is only ever populated while it is the view on screen;
   * `setScope` nulls it on the way out so the full network is not something this component
   * carries around between visits to it.
   */
  const scopeCache = useRef<{
    engaged: GraphPayload | null;
    all: GraphPayload | null;
  }>({ engaged: initialData, all: null });
  const [searchHitIds, setSearchHitIds] = useState<Set<string>>(new Set());
  /**
   * Search matches the chart does not draw — it is capped at `GRAPH_DRAW_MAX` stars, and the
   * server search reaches everyone. Listed under the search box so a person past the cap is
   * still one click away instead of silently unfindable from here.
   */
  const [offChartHits, setOffChartHits] = useState<KeywordSearchHit[]>([]);
  const [focusCluster, setFocusCluster] = useState<string | null>(null);
  const [zoomToken, setZoomToken] = useState(0);
  // Start at 1 so the map opens on the default full-map view (not RF's zoom-1 origin)
  const [homeToken, setHomeToken] = useState(1);
  const [peekPersonId, setPeekPersonId] = useState<string | null>(null);
  const [peekToken, setPeekToken] = useState(0);
  const [selection, setSelection] = useState<InspectSelection>(null);
  // How you met and contact details are not in the chart payload (see `loadGraphData`): they
  // are read for the one star the inspect panel opens, and merged in when they arrive.
  const selectedContactId = selection?.type === "contact" ? selection.id : null;
  useEffect(() => {
    if (!selectedContactId) return;
    let live = true;
    getGraphContactDetail(selectedContactId)
      .then((detail) => {
        if (!live || !detail) return;
        setSelection((prev) =>
          prev?.type === "contact" && prev.id === selectedContactId
            ? {
                ...prev,
                data: {
                  ...prev.data,
                  howMet: detail.howMet,
                  metContext: detail.metContext,
                  dateMet: detail.dateMet ? new Date(detail.dateMet).toISOString() : null,
                  email: detail.email,
                  phone: detail.phone,
                  linkedinUrl: detail.linkedinUrl,
                  website: detail.website,
                  lastInteractionAt: detail.lastInteractionAt ? new Date(detail.lastInteractionAt).toISOString() : null,
                },
              }
            : prev
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [selectedContactId]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [reengageOpen, setReengageOpen] = useState(false);
  const [clustersOpen, setClustersOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState({
    processed: 0,
    total: 0,
  });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cssFullscreen, setCssFullscreen] = useState(false);
  /**
   * Whether the warp intro is on screen behind this chart.
   *
   * A boolean off the same module-scope bus the intro runs on, so this re-renders exactly
   * twice a visit — once when a run starts and once when it ends — and never at all on the
   * fast path, where no run is ever started. `useSyncExternalStore` rather than an effect
   * because the answer is already known at first render: an intro begun before the chunk
   * landed is in flight by the time this mounts, and a frame of opaque ground over it would
   * be the flash this whole arrangement exists to avoid.
   */
  const introBehind = useSyncExternalStore(
    subscribeIntro,
    introInFlight,
    introInFlight
  );
  // Set from an effect rather than during render: `Date.now()` in the render body is an
  // impurity the compiler-era lint (rightly) flags, and "when did we last fetch" is a fact
  // about the commit, not the render.
  const lastFetchAt = useRef(0);

  /**
   * Swap in a payload that arrived while the chart is on screen, laid out first.
   *
   * `setData` straight away meant the chart's next render laid the new sky out synchronously
   * (`useGraphLayout`), one long task that froze a large chart every time the tab regained focus.
   * The layout is computed in slices first and `apply` runs once it is cached. At most one adoption
   * is pending: a newer payload, a scope switch or the Refresh loop cancels the older one, so a slow
   * precompute can never land a payload over a newer view.
   */
  const adoptAbort = useRef<AbortController | null>(null);
  const cancelAdopt = useCallback(() => {
    adoptAbort.current?.abort();
    adoptAbort.current = null;
  }, []);
  const adopt = useCallback(
    (payload: GraphPayload, apply: () => void) => {
      cancelAdopt();
      const ctrl = new AbortController();
      adoptAbort.current = ctrl;
      void prepareSkyLayout(payload, ctrl.signal).then(() => {
        if (ctrl.signal.aborted) return;
        adoptAbort.current = null;
        apply();
      });
    },
    [cancelAdopt]
  );
  useEffect(() => cancelAdopt, [cancelAdopt]);

  /**
   * The server re-rendered /graph (a write elsewhere called `revalidatePath("/graph")`) and handed
   * this mounted chart a new payload. Adopted in place, so selection, filters and camera survive;
   * `useState(initialData)` alone ignored it. In the "show all" view only the engaged cache is
   * refreshed: the view on screen is not swapped out from under the viewer.
   */
  const adoptedInitial = useRef(initialData);
  useEffect(() => {
    if (!initialData) return;
    lastFetchAt.current = Date.now();
    if (initialData === adoptedInitial.current) return;
    adoptedInitial.current = initialData;
    scopeCache.current.engaged = initialData;
    if (showAllStarsRef.current) return;
    adopt(initialData, () => setData(initialData));
  }, [initialData, adopt]);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reframeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (reframeTimer.current) clearTimeout(reframeTimer.current);
    },
    []
  );
  const searchInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const operationsStoppedRef = useRef(false);
  /**
   * Stops the Refresh loop alone, without stopping this mount's ordinary refetching the way
   * `operationsStoppedRef` does. Set when the viewer clicks a link, and on unmount.
   */
  const refreshStoppedRef = useRef(false);
  const refreshJobIdRef = useRef<string | null>(null);

  const fullscreenActive = isFullscreen || cssFullscreen;
  // In full screen the graph's own Fullscreen/Home pair is the only thing in the
  // bottom-right corner, and toasts are interactive now — lift the corner clear
  // of them. Embedded, those controls are absolute inside the card rather than
  // at the viewport corner, so nothing is needed. See lib/corner-clearance.ts.
  useCornerClearance(fullscreenActive ? 56 : null);
  const showIntroBehind = introBehind && !compact && !fullscreenActive;

  // ⌘/Ctrl+F → constellation search (instead of browser find)
  useEffect(() => {
    if (compact) return;
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      const el = searchInputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compact]);

  useEffect(() => {
    if (compact) return;
    function syncFullscreen() {
      setIsFullscreen(document.fullscreenElement === stageRef.current);
    }
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () =>
      document.removeEventListener("fullscreenchange", syncFullscreen);
  }, [compact]);

  useEffect(() => {
    if (!cssFullscreen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setCssFullscreen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cssFullscreen]);

  useEffect(() => {
    if (compact) return;

    const stopAll = () => {
      operationsStoppedRef.current = true;
      setRefreshing(false);
      setRefreshProgress({ processed: 0, total: 0 });
      if (refreshJobIdRef.current) {
        dismissBackgroundJob(refreshJobIdRef.current);
        refreshJobIdRef.current = null;
      }
    };

    window.addEventListener("orbit:stop-operations", stopAll);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== "orbit:stop-operations") return;
      stopAll();
    };
    window.addEventListener("storage", onStorage);

    return () => {
      window.removeEventListener("orbit:stop-operations", stopAll);
      window.removeEventListener("storage", onStorage);
    };
  }, [compact]);

  /**
   * Unmounting stops everything this mount started — the backstop, not the cure.
   *
   * The Refresh loop used to outlive the component entirely: navigate away mid-refresh and it
   * kept issuing batch after batch, each a server action with a 20s budget, for every contact
   * in the network. Next runs a client's server actions one at a time, so every OTHER page's
   * actions (and the app pulse) queued behind it, and each batch re-rendered the app shell's
   * job widgets. The whole app felt slower after a visit here, for as long as the refresh had
   * left to run.
   *
   * Stopping on unmount does NOT fix that on its own, and it is worth knowing why: Next keeps
   * this page mounted until the next route can commit, and the loop's own traffic is what
   * prevents it committing, so the unmount never arrives. What breaks the cycle is the click
   * listener in `runRefresh` plus the yield between batches. This effect is what catches
   * every other way of leaving.
   *
   * Reset on mount, stop on unmount — the reset is what keeps StrictMode's development
   * mount/unmount/mount from leaving a freshly mounted chart permanently "stopped".
   */
  useEffect(() => {
    operationsStoppedRef.current = false;
    return () => {
      operationsStoppedRef.current = true;
      refreshStoppedRef.current = true;
      if (refreshJobIdRef.current) {
        dismissBackgroundJob(refreshJobIdRef.current);
        refreshJobIdRef.current = null;
      }
    };
  }, []);

  const loadData = useCallback((force = false) => {
    if (operationsStoppedRef.current) return;
    if (!force && Date.now() - lastFetchAt.current < GRAPH_REFETCH_MIN_MS) {
      return;
    }
    // Sends the version this chart was built from, so an unchanged network comes back as
    // null for the price of one row instead of the whole drawn network (constellation-
    // version.ts). A forced fetch (scores still calculating) always takes the payload.
    const known = force ? null : (scopeCache.current.engaged?.summary.version ?? null);
    refreshGraphData(known)
      .then((wire) => {
        lastFetchAt.current = Date.now();
        if (!wire) return;
        const payload = decodeGraphPayload(wire);
        scopeCache.current.engaged = payload;
        // The wider set is now stale too, but re-fetching it here would defeat the point of
        // not loading it — drop it and let the next "show all" pay for a fresh one.
        scopeCache.current.all = null;
        if (!showAllStarsRef.current) {
          adopt(payload, () => setData(payload));
        }
      })
      .catch(console.error);
  }, [adopt]);

  /**
   * Switch between the people you know and everyone.
   *
   * The wider payload is fetched on demand and cached for the session; going back is free.
   * A failure leaves the toggle where it was rather than showing a half-empty chart.
   */
  const scopeSeq = useRef(0);
  const setScope = useCallback((wantAll: boolean) => {
    // Every switch supersedes what came before it: a pending adoption, and a "show all" fetch
    // still in flight, which used to land and switch the view back after the viewer had left it.
    const seq = ++scopeSeq.current;
    cancelAdopt();
    if (!wantAll) {
      setLoadingAll(false);
      // Drop the full network on the way out, rather than keeping it for a cheap trip back.
      //
      // That trip back was the point of caching it, and it is being given up deliberately: the
      // whole feature exists so a chart of everyone is not something the app is carrying around,
      // and a cache that outlives the view is exactly that — the payload is the largest thing
      // this component ever holds, and holding it means every render, refresh and layout pass
      // is working beside a copy of a network nobody is looking at. Nulling it here is what
      // makes the engaged-only default cost engaged-only memory. Going back to everyone is a
      // fresh fetch, which is the price and a fair one at the rate anybody toggles this.
      scopeCache.current.all = null;
      const engaged = scopeCache.current.engaged;
      if (!engaged) return;
      showAllStarsRef.current = false;
      setShowAllStars(false);
      setData(engaged);
      return;
    }
    // Only non-null when this is already the view — asking for the scope you are on is a no-op
    // rather than a second fetch.
    const cached = scopeCache.current.all;
    if (cached) {
      showAllStarsRef.current = true;
      setShowAllStars(true);
      setData(cached);
      return;
    }
    setLoadingAll(true);
    getFullGraphData()
      .then((wire) => {
        if (seq !== scopeSeq.current) return;
        const payload = decodeGraphPayload(wire);
        // The widest payload this chart ever draws, so the one most worth laying out in slices;
        // the toggle keeps showing its loading state until the sky is ready to swap.
        adopt(payload, () => {
          if (seq !== scopeSeq.current) return;
          scopeCache.current.all = payload;
          showAllStarsRef.current = true;
          setShowAllStars(true);
          setData(payload);
          setLoadingAll(false);
        });
      })
      .catch((err) => {
        if (seq !== scopeSeq.current) return;
        console.error(err);
        toast.error("Couldn’t load the rest of your network — try again?");
        setLoadingAll(false);
      });
  }, [adopt, cancelAdopt]);

  /**
   * Hand the scope control to the header toggle, which lives outside this tree.
   *
   * `NetworkGraph` stays the only thing that fetches or caches — the button just asks. The
   * compact dashboard preview deliberately opts out: it renders this same component with no
   * header above it, and letting it drive the bus would point the toggle at the wrong chart.
   */
  useEffect(() => {
    if (compact) return;
    return registerGraphScopeController((next) => setScope(next === "all"));
  }, [compact, setScope]);

  useEffect(() => {
    if (compact) return;
    const filter = data?.summary.constellationFilter;
    publishGraphScope({
      // Keyed on `enabled`, not `active`: in the "show all" view `active` is false by
      // definition, and dropping the control there would strand the viewer with no way back.
      available: Boolean(filter?.enabled),
      scope: showAllStars ? "all" : "engaged",
      loading: loadingAll,
      // `engaged`, not `shown` — `shown` means "what this payload draws", which in the wider
      // scope is everyone. The toggle needs the count it would go back to.
      shown: filter?.engaged ?? 0,
      total: data?.summary.total ?? 0,
      limit: filter?.limit ?? GRAPH_DRAW_MAX,
    });
  }, [compact, data, showAllStars, loadingAll]);

  useEffect(() => {
    if (!data) loadData(true);
  }, [initialData, data, loadData]);

  /*
   * The loader left scoring to a background recalibration (a large network with no scores
   * yet, or a burst of new contacts), so some or all of this sky sits on the outer ring for
   * now. Fetch once more after a moment rather than leave it that way until the next focus.
   * Once, not a poll: a recalibration that is still running then will be picked up by the
   * normal focus refresh.
   */
  const scoresPending = Boolean(data?.summary.scoresPending);
  const pendingRefetched = useRef(false);
  useEffect(() => {
    if (compact || !scoresPending || pendingRefetched.current) return;
    const timer = setTimeout(() => {
      pendingRefetched.current = true;
      loadData(true);
    }, SCORES_PENDING_REFETCH_MS);
    return () => clearTimeout(timer);
  }, [compact, scoresPending, loadData]);

  useEffect(() => {
    if (compact) return;
    let lastRefresh = 0;
    function refresh() {
      const now = Date.now();
      if (now - lastRefresh < 500) return;
      lastRefresh = now;
      loadData(false);
    }
    const onFocus = () => refresh();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadData, compact]);

  const lastSearchQuery = useRef("");
  const searchRequestId = useRef(0);
  const suppressSearchHomeRef = useRef(false);
  // Built once per data load instead of re-joined per contact on every
  // keystroke inside matchGraphContacts — and only on the first search, not
  // at mount: most visits never search, and at 10,000 contacts building it
  // was ~10ms of the render that opens the chart.
  const contactHaystackIndex = useMemo(() => {
    let index: ReturnType<typeof buildContactHaystackIndex> | null = null;
    return () =>
      (index ??= data ? buildContactHaystackIndex(data.contacts) : new Map());
  }, [data]);

  const requestDefaultView = useCallback(() => {
    setFocusCluster(null);
    setPeekPersonId(null);
    setHoveredId(null);
    setSearchHitIds(new Set());
    setHomeToken((t) => t + 1);
  }, []);

  useEffect(() => {
    if (compact) return;
    if (searchTimer.current) clearTimeout(searchTimer.current);

    const q = search.trim();

    /**
     * Move the camera once typing pauses, not per keystroke.
     *
     * Highlights still update on every key. The camera used to follow each one too, and a query
     * narrows as it is typed — "a" matches most of a network, "am" a little less, "amazon" one
     * company — so every letter flew somewhere new, swinging between the whole sky and a
     * close-up and mounting or unmounting hundreds of stars on each swing. Now it flies once, to
     * what the finished word matches.
     */
    const scheduleReframe = (clusterId: string | null) => {
      if (reframeTimer.current) clearTimeout(reframeTimer.current);
      reframeTimer.current = setTimeout(() => {
        reframeTimer.current = null;
        setFocusCluster(clusterId);
        setZoomToken((t) => t + 1);
      }, SEARCH_REFRAME_DELAY_MS);
    };
    const cancelReframe = () => {
      if (reframeTimer.current) clearTimeout(reframeTimer.current);
      reframeTimer.current = null;
    };

    // Empty search → clear highlights and return to the default full-map view
    if (!q) {
      cancelReframe();
      const wasSearching = lastSearchQuery.current.length > 0;
      lastSearchQuery.current = "";
      searchRequestId.current += 1;
      setSearchHitIds(new Set());
      setOffChartHits([]);
      setFocusCluster(null);
      setPeekPersonId(null);
      setHoveredId(null);

      if (suppressSearchHomeRef.current) {
        suppressSearchHomeRef.current = false;
        return;
      }

      if (wasSearching) {
        requestDefaultView();
      }
      return;
    }

    lastSearchQuery.current = q;

    if (!data) return;

    // Instant local match across name, role, school, tags, keywords, etc.
    // `reframe` moves the camera; semantic enrichment only updates highlights
    // so finishing a word doesn't yank the view back out to the full map.
    const localMatch = matchGraphContacts(data.contacts, q, contactHaystackIndex());
    const applySearchResults = (
      extraIds: string[] = [],
      reframe = true
    ) => {
      const personIds = new Set<string>([...localMatch.ids, ...extraIds]);
      const clusterByName = findClusterMatch(data.clusters, q);
      const qNorm = q.toLowerCase();
      const isExactClusterName =
        Boolean(clusterByName) &&
        clusterByName!.name.toLowerCase() === qNorm;

      // Searching a cluster name → highlight everyone in it
      if (isExactClusterName && clusterByName) {
        setSearchHitIds(new Set(clusterByName.contactIds));
        if (reframe) scheduleReframe(clusterByName.id);
        return;
      }

      // Cluster name with no person hits (partial cluster match)
      if (clusterByName && personIds.size === 0) {
        setSearchHitIds(new Set(clusterByName.contactIds));
        if (reframe) scheduleReframe(clusterByName.id);
        return;
      }

      // Person / keyword search — highlight matched people
      setSearchHitIds(personIds);

      if (!reframe) return;

      // Frame the matches themselves: every hit in view, or a single hit up
      // close. No hits — keep the current camera; don't snap home mid-typing.
      if (personIds.size === 0) {
        cancelReframe();
        setFocusCluster(null);
        return;
      }
      scheduleReframe(null);
    };

    applySearchResults([], true);

    // Enrich with semantic hits (debounced) without reframing the camera.
    // A name match is already the answer — enriching it would widen the hit
    // set and kill the solo spotlight mid-hover, so skip it entirely.
    // A capped chart asks the server even when a drawn name matched: the person typed for may
    // be one of the stars past the cap. Drawn hits only ever widen the highlight as before.
    const capped = Boolean(data.summary.constellationFilter.capped);
    setOffChartHits([]);
    if (!localMatch.nameTier || capped) {
      searchTimer.current = setTimeout(() => {
        const req = ++searchRequestId.current;
        searchDashboardContacts(q, { limit: 40 })
          .then((hits) => {
            if (req !== searchRequestId.current) return;
            if (lastSearchQuery.current !== q) return;
            if (capped) {
              const drawn = new Set(data.contacts.map((c) => c.id));
              setOffChartHits(hits.filter((h) => !drawn.has(h.id)).slice(0, OFF_CHART_HITS_MAX));
            }
            if (localMatch.nameTier) return;
            applySearchResults(
              hits.map((h) => h.id),
              false
            );
          })
          .catch(() => {
            /* local results already applied */
          });
      }, 280);
    }

    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [search, data, compact, requestDefaultView, contactHaystackIndex]);

  const focusClusterById = useCallback(
    (clusterId: string) => {
      if (search.trim()) {
        suppressSearchHomeRef.current = true;
        lastSearchQuery.current = "";
        setSearch("");
        setSearchHitIds(new Set());
      }
      setPeekPersonId(null);
      setHoveredId(null);
      setSelection(null);
      setCompany("all");
      setFocusCluster(clusterId);
      setZoomToken((t) => t + 1);
    },
    [search]
  );

  const handleShowAll = useCallback(() => {
    setScope(true);
  }, [setScope]);

  const handleSelect = useCallback(
    (picked: InspectSelection) => {
      setSelection(picked);
      if (picked) emitTourEvent("graph.star-selected");
    },
    []
  );

  // The card's network row: the selected star's cluster, and its closest neighbours in
  // it. Both read data the sky already has, so opening a star costs no request.
  const contactById = useMemo(
    () => new Map((data?.contacts ?? []).map((c) => [c.id, c])),
    [data]
  );
  const selectedContact = selection?.type === "contact" ? selection : null;
  const inspectCluster = useMemo(() => {
    const d = selectedContact?.data;
    if (!d?.clusterId || !d.clusterName) return null;
    return { id: d.clusterId, name: d.clusterName, color: d.clusterColor };
  }, [selectedContact]);
  const inspectNearby = useMemo(() => {
    if (!selectedContact || !inspectCluster || !data) return [];
    const members = data.clusters.find((c) => c.id === inspectCluster.id)?.contactIds ?? [];
    return members
      .filter((id) => id !== selectedContact.id)
      .map((id) => contactById.get(id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .sort((a, b) => (b.closeness ?? 0) - (a.closeness ?? 0))
      .slice(0, 5)
      .map((c) => ({
        id: c.id,
        data: {
          ...contactStarData(c),
          clusterId: inspectCluster.id,
          clusterName: inspectCluster.name,
          clusterColor: inspectCluster.color,
        },
      }));
  }, [selectedContact, inspectCluster, data, contactById]);

  /** A neighbour picked from the card: open it and swing the camera to its star. */
  const selectNeighbour = useCallback(
    (id: string, nodeData: GraphNodeData) => {
      setSelection(selectionForContact(id, nodeData));
      setPeekPersonId(id);
      setPeekToken((t) => t + 1);
    },
    []
  );

  const toggleFullscreen = useCallback(async () => {
    const el = stageRef.current;
    if (!el) return;

    if (document.fullscreenElement === el) {
      try {
        await document.exitFullscreen();
      } catch (err) {
        console.error("Exit fullscreen failed", err);
      }
      return;
    }

    if (cssFullscreen) {
      setCssFullscreen(false);
      return;
    }

    if (typeof el.requestFullscreen === "function") {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Fall through to CSS fullscreen (e.g. iOS Safari)
      }
    }

    setCssFullscreen(true);
  }, [cssFullscreen]);

  const goHome = useCallback(() => {
    if (search.trim()) {
      suppressSearchHomeRef.current = true;
    }
    lastSearchQuery.current = "";

    setSearch("");
    setCompany("all");
    setSchool("all");
    setKeyword("");
    setMinScore("1");
    setSelection(null);
    setFiltersOpen(false);
    setClustersOpen(false);
    setReengageOpen(false);
    setKeyOpen(false);

    // Always bump home after other state so the fitter runs on the settled map
    requestDefaultView();
  }, [search, requestDefaultView]);

  const { plan, creditsResetAt, planConfig } = useViewerPlan();
  const runRefresh = useCallback(async () => {
    if (refreshing) return;
    if (operationsStoppedRef.current) return;
    refreshStoppedRef.current = false;
    setRefreshing(true);
    setRefreshProgress({ processed: 0, total: 0 });
    const jobId = `graph-refresh-${Date.now()}`;
    refreshJobIdRef.current = jobId;
    startBackgroundJob({
      id: jobId,
      kind: "graph-refresh",
      label: "Refreshing constellation",
      done: 0,
      total: 0,
      startedAt: Date.now(),
    });
    /**
     * A click on any link stops the refresh.
     *
     * Unmounting is too late to be the only signal. Next keeps the current page mounted until
     * the next route is ready to commit, and this loop's own traffic is what stops it becoming
     * ready — so "stop on unmount" waits for an unmount that the loop itself is preventing.
     * Measured: pressing Refresh and leaving fired 261 server-action batches and left
     * /contacts unreachable for over two minutes. Listening for the intent to leave, rather
     * than for the leaving, is what breaks that cycle.
     */
    const leaving = new AbortController();
    document.addEventListener(
      "click",
      (e) => {
        const link = (e.target as Element | null)?.closest?.("a[href]");
        if (!link) return;
        const href = link.getAttribute("href") ?? "";
        if (href.startsWith("#") || link.getAttribute("target") === "_blank") return;
        refreshStoppedRef.current = true;
      },
      { capture: true, signal: leaving.signal }
    );

    try {
      // Keyset paging: each batch hands back the cursor to resume after, and the first
      // batch's total is carried forward so later ones need not count again.
      let cursor: string | null = null;
      let processed = 0;
      let total: number | undefined;
      let done = false;
      let anyFailed = false;
      while (!done) {
        if (operationsStoppedRef.current || refreshStoppedRef.current) return;
        const result = await refreshConstellationBatch({
          after: cursor,
          processed,
          total,
          limit: 8,
        });
        setRefreshProgress({
          processed: result.processed,
          total: result.total,
        });
        updateBackgroundJob(jobId, {
          done: result.processed,
          total: result.total,
        });
        cursor = result.cursor;
        processed = result.processed;
        total = result.total;
        done = result.done;
        anyFailed ||= result.failed > 0;
        if (result.aiError) {
          finishBackgroundJob(jobId, { status: "failed", error: refusalWithRefill(result.aiError, plan, creditsResetAt, planConfig) });
          return;
        }
        // Hand the app back to whatever else it was doing before asking for the next batch.
        // Server actions are issued one at a time, and each batch holds a 20s budget, so a
        // back-to-back loop starves every other request this client makes — including the
        // navigation away from here. `requestIdleCallback` returns immediately on an idle
        // app and defers while one is busy, so a refresh costs nothing when nothing else
        // wants the thread.
        if (!done) await yieldToApp();
        if (result.graph) {
          lastFetchAt.current = Date.now();
          // Updated in place: the chart keeps its camera and its mounted stars, and only the
          // people this batch changed re-render. It used to remount the whole sky per batch,
          // replaying every star's entrance and snapping the view home each time. A pending
          // adoption would otherwise land an older payload over this batch.
          cancelAdopt();
          setData(result.graph);
        }
        if (result.total === 0) break;
      }
      finishBackgroundJob(jobId, {
        status: "completed",
        resultMessage: anyFailed ? "Constellation refreshed, with some people skipped" : "Constellation refreshed",
      });
    } catch (err) {
      console.error(err);
      finishBackgroundJob(jobId, {
        status: "failed",
        error: "Constellation refresh failed",
      });
    } finally {
      leaving.abort();
      refreshJobIdRef.current = null;
      setRefreshing(false);
    }
  }, [refreshing, plan, creditsResetAt, planConfig, cancelAdopt]);

  const cometContacts = useMemo(() => {
    if (!data) return [];
    return data.contacts
      .filter((c) => c.dormant)
      .sort((a, b) => {
        const ta = a.lastInteractionAt
          ? new Date(a.lastInteractionAt).getTime()
          : 0;
        const tb = b.lastInteractionAt
          ? new Date(b.lastInteractionAt).getTime()
          : 0;
        return ta - tb;
      });
  }, [data]);

  const constellationFilter = data?.summary.constellationFilter;
  // The payload already contains only what should be drawn, so the client no longer filters
  // by `substantive` — this stays only so the empty state can explain WHY a sky is empty.
  const constellationFilterOn = Boolean(constellationFilter?.active);

  if (!data) {
    return (
      <div
        className={cn(
          "flex items-center justify-center rounded-2xl border border-white/10 bg-[#05070c] text-white/50",
          compact
            ? "h-[300px]"
            : "h-[calc(100dvh-15.125rem)] md:h-[calc(100dvh-10.5rem)]"
        )}
      >
        Loading constellation…
      </div>
    );
  }

  const progressPct =
    refreshProgress.total > 0
      ? Math.round((refreshProgress.processed / refreshProgress.total) * 100)
      : 0;

  return (
    <div className={compact ? "space-y-0" : "min-h-0 w-full"}>
      <div
        ref={stageRef}
        className={cn(
          // `@container`: the toolbar below keys off the STAGE's width, not the viewport's. The
          // feedback dock narrows the page without narrowing the screen, and a viewport `lg:` kept
          // the one-row toolbar on a stage too narrow for it.
          "@container relative overflow-hidden border border-white/10 shadow-[inset_0_0_120px_rgba(0,0,0,0.65)]",
          // Transparent only while the intro is behind it, and never in the dashboard's
          // preview or in fullscreen — both are cases where there is nothing behind to show
          // and a see-through stage would just be the page bleeding into the sky.
          // `STAGE_CHART_LAYER` also gives the stage a stacking context, so its own toolbars
          // ride above the intro with it instead of competing against it one by one.
          showIntroBehind ? `bg-transparent ${STAGE_CHART_LAYER}` : STAGE_GROUND,
          compact
            ? "h-[300px] rounded-2xl"
            : // Below md the app's floating bottom nav is a fixed pill ~4rem tall; a taller
            // box ran the canvas (and its Key / full-screen / home buttons) underneath it,
            // where they could not be tapped at all. 15.125rem, down from 18.5rem, because
            // the page's description is hidden on phones and the chart takes its height.
            // Keep in step with CONSTELLATION_STAGE_HEIGHT and the nav's height
            // (layout/mobile-nav.tsx).
            "h-[calc(100dvh-15.125rem)] max-h-[calc(100dvh-15.125rem)] rounded-2xl md:h-[calc(100dvh-10.5rem)] md:max-h-[calc(100dvh-10.5rem)]",
          // Under 500px tall (a landscape phone, 200% zoom) the page scrolls instead of
          // fitting the viewport (app-shell.tsx), and a viewport-relative stage was a sliver.
          !compact && "[@media(max-height:500px)]:h-[26rem] [@media(max-height:500px)]:max-h-none",
          fullscreenActive &&
            "rounded-none border-0 !h-dvh !max-h-none",
          cssFullscreen && "!fixed inset-0 z-[100] w-screen md:w-auto md:right-(--orbit-dock-w)"
        )}
      >
        <Starfield />

        {!compact && (
          <>
            {/* Top left — Clusters */}
            <div className="absolute left-3 top-3 z-20">
              <Popover open={clustersOpen} onOpenChange={setClustersOpen}>
                <PopoverTrigger
                  {...tourAnchor("graph.clusters")}
                  type="button"
                  className={cn(
                    buttonVariants({ size: "sm" }),
                    `rounded-full border border-white/15 ${CHART_GLASS} text-white hover:bg-[#0c1018]/90`
                  )}
                >
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                  Clusters
                  <span className="ml-1.5 rounded-full bg-white/10 px-1.5 text-3xs">
                    {data.clusters.length}
                  </span>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="max-h-72 w-64 overflow-y-auto border-white/10 bg-[#0a0e16] p-2 text-white"
                >
                  {data.clusters.length === 0 ? (
                    <p className="px-2 py-3 text-sm text-white/50">
                      No clusters yet
                    </p>
                  ) : (
                    <ul className="space-y-0.5">
                      {data.clusters.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-white/8"
                            onClick={() => {
                              // Clear search without triggering home — we zoom the cluster instead
                              if (search.trim()) {
                                suppressSearchHomeRef.current = true;
                                lastSearchQuery.current = "";
                                setSearch("");
                                setSearchHitIds(new Set());
                              }
                              setPeekPersonId(null);
                              setFocusCluster(c.id);
                              setCompany("all");
                              setZoomToken((t) => t + 1);
                              setClustersOpen(false);
                            }}
                          >
                            <span className="min-w-0 truncate">
                              <span className="mr-1.5 text-3xs uppercase tracking-wider text-white/35">
                                {c.kind}
                              </span>
                              <span
                                style={{
                                  color: clusterBrandColor(c.name, c.kind),
                                }}
                              >
                                {c.name}
                              </span>
                            </span>
                            <span className="ml-2 shrink-0 text-xs text-white/45">
                              {c.count}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </PopoverContent>
              </Popover>
            </div>

            {/* Top center — search + filters */}
            {/* Second row below md: at 375px the 92vw search box ran straight through the
                Clusters chip on the left and Re-engage / Refresh on the right, so all
                three were unreadable and partly untappable. */}
            <div className="absolute left-1/2 top-14 z-20 flex w-[min(92%,420px)] -translate-x-1/2 items-center gap-2 @3xl:top-3">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40" />
                <Input
                  {...tourAnchor("graph.search")}
                  ref={searchInputRef}
                  value={search}
                  onChange={(e) => {
                    const next = e.target.value;
                    // Clearing the bar should always return to the default map view
                    if (!next.trim() && search.trim()) {
                      suppressSearchHomeRef.current = false;
                    }
                    setSearch(next);
                  }}
                  placeholder="Search name, role, school, keywords…"
                  aria-label="Search your network"
                  className={`h-9 border-white/15 ${CHART_GLASS} pl-9 text-white placeholder:text-white/35`}
                />
                {offChartHits.length > 0 && (
                  <div className={`absolute inset-x-0 top-full mt-1.5 rounded-xl border border-white/10 ${CHART_MENU} p-1.5 text-white shadow-lg`}>
                    <p id="graph-off-chart-label" className="px-2 pb-1 pt-0.5 text-2xs uppercase tracking-wide text-white/45">
                      Not on the chart
                    </p>
                    <ul aria-labelledby="graph-off-chart-label">
                      {offChartHits.map((hit) => {
                        const detail = [hit.title, hit.company].filter(Boolean).join(" · ");
                        return (
                          <li key={hit.id}>
                            <Link
                              href={`/contacts/${hit.id}`}
                              className="flex items-baseline gap-2 rounded-lg px-2 py-1.5 text-sm outline-none hover:bg-white/5 focus-visible:bg-white/10"
                            >
                              <span className="truncate">{hit.preferredName || hit.fullName}</span>
                              {detail && <span className="truncate text-xs text-white/45">{detail}</span>}
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
              <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
                <PopoverTrigger
                  type="button"
                  aria-label="Filters"
                  className={cn(
                    buttonVariants({ size: "sm", variant: "outline" }),
                    `h-9 shrink-0 rounded-full border-white/15 ${CHART_GLASS} text-white`
                  )}
                >
                  <Filter className="h-3.5 w-3.5" />
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="w-72 space-y-3 border-white/10 bg-[#0a0e16] text-white"
                >
                  <div className="space-y-1.5">
                    <label
                      htmlFor="graph-filter-company"
                      className="block text-2xs uppercase tracking-wide text-white/45"
                    >
                      Company
                    </label>
                    <Select
                      value={company}
                      onValueChange={(v) => {
                        setCompany(v || "all");
                        setFocusCluster(null);
                      }}
                    >
                      <SelectTrigger id="graph-filter-company" className="w-full border-white/15 bg-white/5 text-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All companies</SelectItem>
                        {data.companies.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="graph-filter-school"
                      className="block text-2xs uppercase tracking-wide text-white/45"
                    >
                      School
                    </label>
                    <Select
                      value={school}
                      onValueChange={(v) => setSchool(v || "all")}
                    >
                      <SelectTrigger id="graph-filter-school" className="w-full border-white/15 bg-white/5 text-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All schools</SelectItem>
                        {data.schools.map((s) => (
                          <SelectItem key={s} value={s}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="graph-filter-keyword"
                      className="block text-2xs uppercase tracking-wide text-white/45"
                    >
                      Keyword
                    </label>
                    <Input
                      id="graph-filter-keyword"
                      value={keyword}
                      onChange={(e) => setKeyword(e.target.value)}
                      placeholder="Tag, note, fact…"
                      className="border-white/15 bg-white/5 text-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="graph-filter-strength"
                      className="block text-2xs uppercase tracking-wide text-white/45"
                    >
                      Min strength (orbit)
                    </label>
                    <Select
                      value={minScore}
                      onValueChange={(v) => setMinScore(v || "1")}
                    >
                      <SelectTrigger id="graph-filter-strength" className="w-full border-white/15 bg-white/5 text-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">1+ Deep space</SelectItem>
                        <SelectItem value="2">2+ Outer orbit</SelectItem>
                        <SelectItem value="3">3+ Mid orbit</SelectItem>
                        <SelectItem value="4">4+ Inner orbit</SelectItem>
                        <SelectItem value="5">5 Core orbit</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </PopoverContent>
              </Popover>
            </div>

            {/* Top right — Re-engage + Refresh */}
            <div className="absolute right-3 top-3 z-20 flex items-center gap-2">
              <Popover
                open={reengageOpen}
                onOpenChange={(open) => {
                  setReengageOpen(open);
                  if (!open) {
                    setPeekPersonId(null);
                    setHoveredId(null);
                  }
                }}
              >
                <PopoverTrigger
                  type="button"
                  className={cn(
                    buttonVariants({ size: "sm" }),
                    "rounded-full border border-[#ff6b4a]/35 bg-[#1a0c0a]/95 text-[#ffb4a0] hover:bg-[#2a1210]/90"
                  )}
                >
                  Re-engage
                  {cometContacts.length > 0 && (
                    <span className="ml-1.5 rounded-full bg-[#c4452d]/40 px-1.5 text-3xs">
                      {cometContacts.length}
                    </span>
                  )}
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="max-h-80 w-72 overflow-y-auto border-white/10 bg-[#0a0e16] p-2 text-white"
                >
                  <p className="mb-2 px-2 text-2xs uppercase tracking-wide text-white/45">
                    Drifting away
                  </p>
                  {cometContacts.length === 0 ? (
                    <p className="px-2 py-3 text-sm text-white/50">
                      No one is drifting right now
                    </p>
                  ) : (
                    <ul className="space-y-0.5">
                      {cometContacts.map((c) => {
                        const name =
                          (c.preferredName || "").trim() || c.fullName;
                        return (
                          <li key={c.id}>
                            <button
                              type="button"
                              className="flex w-full flex-col rounded-lg px-2.5 py-2 text-left hover:bg-white/8"
                              onMouseEnter={() => {
                                setHoveredId(c.id);
                                setPeekPersonId(c.id);
                                setPeekToken((t) => t + 1);
                              }}
                              onMouseLeave={() => {
                                setHoveredId(null);
                              }}
                              onFocus={() => {
                                setHoveredId(c.id);
                                setPeekPersonId(c.id);
                                setPeekToken((t) => t + 1);
                              }}
                              onBlur={() => {
                                setHoveredId(null);
                              }}
                              onClick={() => {
                                const layoutContact = data.contacts.find(
                                  (x) => x.id === c.id
                                );
                                if (!layoutContact) return;
                                const d: GraphNodeData = {
                                  kind: "contact",
                                  label: name,
                                  fullName: c.fullName,
                                  preferredName: c.preferredName,
                                  initials: name
                                    .split(/\s+/)
                                    .map((p) => p[0])
                                    .join("")
                                    .slice(0, 2)
                                    .toUpperCase(),
                                  company: c.company,
                                  school: c.school,
                                  title: c.title,
                                  score: c.orbitScore ?? c.relationshipScore,
                                  relationshipScore: c.relationshipScore,
                                  closeness: c.closeness,
                                  closenessTier: c.closenessTier,
                                  comet: true,
                                  tags: c.tags,
                                  aiSummary: c.aiSummary,
                                  keyFacts: c.keyFacts || [],
                                  lastInteractionAt: c.lastInteractionAt
                                    ? String(c.lastInteractionAt)
                                    : null,
                                  nextFollowUpAt: c.nextFollowUpAt
                                    ? String(c.nextFollowUpAt)
                                    : null,
                                };
                                setSelection({
                                  type: "contact",
                                  id: c.id,
                                  data: d,
                                });
                                setReengageOpen(false);
                              }}
                            >
                              <span className="text-sm text-[#ffb4a0]">
                                {name}
                              </span>
                              <span className="text-2xs text-white/40">
                                {[c.company, c.title]
                                  .filter(Boolean)
                                  .join(" · ") || "No company"}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </PopoverContent>
              </Popover>

              <Button
                type="button"
                size="sm"
                disabled={refreshing}
                onClick={() => void runRefresh()}
                className={`rounded-full border border-white/15 ${CHART_GLASS} text-white hover:bg-[#0c1018]/90`}
              >
                {refreshing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin sm:mr-1.5" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5 sm:mr-1.5" />
                )}
                {/* Icon-only below sm: with the label, this row's three pills were
                    14px wider than a 375px canvas and Re-engage sat on top of Clusters. */}
                <span className="@max-3xl:sr-only">Refresh</span>
              </Button>
            </div>

            {/* Refresh progress */}
            {refreshing && (
              <div className="absolute left-1/2 top-14 z-30 flex w-[min(90vw,320px)] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-[#080b12] px-3 py-2">
                <SolarSystem small />
                <div className="min-w-0 flex-1">
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-2xs text-white/60">
                    <span>Refreshing constellation…</span>
                    <span className="tabular-nums">
                      {refreshProgress.processed}/{refreshProgress.total || "…"}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-[#f0d48a] transition-[width] duration-slow ease-house"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Bottom left — Key */}
            <div className="absolute bottom-3 left-3 z-20">
              <Popover open={keyOpen} onOpenChange={setKeyOpen}>
                <PopoverTrigger
                  type="button"
                  className={cn(
                    buttonVariants({ size: "sm" }),
                    `rounded-full border border-white/15 ${CHART_GLASS} text-white`
                  )}
                >
                  <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                  Key
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  side="top"
                  className="w-64 border-white/10 bg-[#0a0e16] text-white"
                >
                  <p className="mb-2 flex items-center gap-1.5 text-2xs uppercase tracking-wide text-white/45">
                    <Info className="h-3 w-3" />
                    Map legend
                  </p>
                  <ul className="space-y-2 text-xs text-white/75">
                    <li className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#fff6d6] shadow-[0_0_8px_rgba(255,246,214,0.9)]" />
                      You (the sun)
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-white shadow-[0_0_6px_rgba(255,255,255,0.8)]" />
                      Star — a person in your network (bigger = closer tie)
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="text-3xs font-semibold uppercase tracking-wider text-[#ff9900]">
                        AWS
                      </span>
                      Cluster label — company, school or industry group
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="h-3 w-5 bg-[conic-gradient(from_10deg,transparent_0deg,rgba(255,153,0,0.4)_18deg,transparent_36deg,rgba(255,153,0,0.28)_90deg,transparent_130deg,rgba(255,153,0,0.36)_210deg,transparent_260deg,rgba(255,153,0,0.24)_320deg,transparent_360deg)] blur-[1.5px]" />
                      Supernova haze — brand color behind a cluster
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="h-px w-4 bg-white/70" />
                      Constellation — bright stars trace a cluster&apos;s
                      figure; fainter ones are the rest of the group
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="h-2 w-4 rounded-full bg-gradient-to-r from-transparent to-[#ff6b4a]" />
                      Red Comet — drifting connection
                    </li>
                  </ul>
                </PopoverContent>
              </Popover>
            </div>

            {/* Bottom centre — why the sky looks the way it does, when that is not obvious */}
            {(scoresPending || constellationFilter?.capped) && (
              <div
                role="status"
                className={`pointer-events-none absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-14rem)] -translate-x-1/2 flex-col items-center gap-0.5 rounded-2xl border border-white/15 ${CHART_GLASS} px-3 py-1.5 text-center text-xs text-white/70`}
              >
                {scoresPending && <span>Closeness scores are still calculating — the chart will update shortly.</span>}
                {constellationFilter?.capped && (
                  <span>
                    Drawing your closest {(constellationFilter.limit ?? GRAPH_DRAW_MAX).toLocaleString()} of{" "}
                    {(constellationFilter.active ? constellationFilter.engaged : constellationFilter.available).toLocaleString()}
                    {constellationFilter.active ? " engaged contacts" : " contacts"} · search finds everyone
                  </span>
                )}
              </div>
            )}

            {/* Bottom right — Fullscreen + Home */}
            <div className="absolute bottom-3 right-3 z-20 flex items-center gap-2">
              <Button
                type="button"
                size="icon"
                aria-label={
                  fullscreenActive ? "Exit full screen" : "Open full screen"
                }
                title={fullscreenActive ? "Exit full screen" : "Full screen"}
                onClick={() => void toggleFullscreen()}
                className={`h-9 w-9 rounded-full border border-white/15 ${CHART_GLASS} text-white hover:bg-[#0c1018]/90`}
              >
                {fullscreenActive ? (
                  <Minimize2 className="h-4 w-4" />
                ) : (
                  <Maximize2 className="h-4 w-4" />
                )}
              </Button>
              <Button
                type="button"
                size="icon"
                aria-label="Reset map to home"
                title="Reset map"
                onClick={goHome}
                className={`h-9 w-9 rounded-full border border-white/15 ${CHART_GLASS} text-white hover:bg-[#0c1018]/90`}
              >
                <Home className="h-4 w-4" />
              </Button>
            </div>
          </>
        )}

        {renderer && <renderer.Chart
          data={data}
          constellationFilterOn={constellationFilterOn}
          onShowAll={handleShowAll}
          loadingAll={loadingAll}
          company={company}
          school={school}
          keyword={keyword}
          minScore={minScore}
          search={search}
          searchHitIds={searchHitIds}
          focusCluster={focusCluster}
          zoomToken={zoomToken}
          homeToken={homeToken}
          peekPersonId={peekPersonId}
          peekToken={peekToken}
          selection={selection}
          hoveredId={hoveredId}
          onSelect={handleSelect}
          onHover={setHoveredId}
          onFocusCluster={focusClusterById}
          compact={compact}
        />}

        {!compact && (
          <ContactInspectPanel
            selection={selection}
            onClose={() => setSelection(null)}
            cluster={inspectCluster}
            nearby={inspectNearby}
            onFocusCluster={focusClusterById}
            onSelectContact={selectNeighbour}
            onContactPatch={(id, patch) => {
              if (patch.aiSummary !== undefined) {
                setData((prev) => {
                  if (!prev) return prev;
                  return {
                    ...prev,
                    contacts: prev.contacts.map((c) =>
                      c.id === id ? { ...c, aiSummary: patch.aiSummary ?? null } : c
                    ),
                  };
                });
              }
              setSelection((prev) => {
                if (!prev || prev.type !== "contact" || prev.id !== id) {
                  return prev;
                }
                return {
                  ...prev,
                  data: { ...prev.data, ...patch },
                };
              });
            }}
          />
        )}
      </div>
    </div>
  );
}
