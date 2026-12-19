import { initialsFromName } from "@/lib/initials";
import {
  buildConstellationFit,
  constellationFitEdges,
  orderConstellationMembers,
  clampScore,
  placementScore,
  type ClusterFit,
} from "@/lib/constellation-fit";
import { isCometContact } from "@/lib/comet";
import { scaleForStarCount } from "@/lib/constellation-shapes";
import { type BuiltCluster, type ClusterKind } from "@/lib/constellation-clusters";
import { companyFamilyKey, companyFamilyRoot } from "@/lib/company-family";
import { peerEdgeToLayoutEdge, type PeerEdge } from "@/lib/network-metrics";
import {
  clusterBrandColor,
  mixWithWhite,
  withAlpha,
} from "@/lib/school-color";
import { hashUnit } from "@/lib/hash";
import { hashUnitStream } from "@/lib/hash-stream";

export { orderConstellationMembers };

/** Decorative orbit rings — pure background texture, no meaning. */
export const RING_RADII = [160, 260, 360, 470, 580] as const;

/** Score 5 = closest to you (the sun) … Score 1 = furthest out */
export const RING_LABELS: Record<number, string> = {
  5: "Core orbit",
  4: "Inner orbit",
  3: "Mid orbit",
  2: "Outer orbit",
  1: "Deep space",
};

export type GraphContactInput = {
  id: string;
  fullName: string;
  preferredName?: string | null;
  company: string | null;
  school?: string | null;
  title: string | null;
  relationshipScore: number;
  closeness?: number;
  closenessTier?: "inner" | "mid" | "outer";
  orbitScore?: number;
  lastInteractionAt: Date | string | null;
  nextFollowUpAt: Date | string | null;
  tags: string[];
  aiSummary: string | null;
  keyFacts: string[] | null;
  metContext?: string | null;
  dateMet?: Date | string | null;
  howMet?: string | null;
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  website?: string | null;
  profileImageUrl?: string | null;
  notes?: string | null;
  sharedInterests?: string[] | null;
  dormant?: boolean;
  /** True only when an `interactions` row exists. See ClosenessCohortResult.interactedIds. */
  hasLoggedInteraction?: boolean;
};

export type GraphNodeData = {
  kind: "user" | "contact";
  label: string;
  fullName?: string;
  preferredName?: string | null;
  initials: string;
  company?: string | null;
  school?: string | null;
  title?: string | null;
  score?: number;
  relationshipScore?: number;
  closeness?: number;
  closenessTier?: "inner" | "mid" | "outer";
  comet?: boolean;
  overdue?: boolean;
  tags?: string[];
  aiSummary?: string | null;
  keyFacts?: string[];
  lastInteractionAt?: string | null;
  /**
   * Whether `lastInteractionAt` describes a real touch. It is stamped on every create
   * and import, so on its own it cannot be labelled "last interaction" honestly.
   */
  hasLoggedInteraction?: boolean;
  nextFollowUpAt?: string | null;
  metContext?: string | null;
  dateMet?: string | null;
  howMet?: string | null;
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  website?: string | null;
  profileImageUrl?: string | null;
  clusterId?: string;
  clusterName?: string;
  clusterKind?: ClusterKind;
  /** Whether this star traces the constellation figure or scatters around it. */
  figureRole?: "figure" | "scatter";
  /** Brand color of the star's cluster (undefined for Deep Space singletons). */
  clusterColor?: string;
  orbitAngle?: number;
  orbitRadius?: number;
  spotlight?: boolean;
  /** The one-and-only search hit — bobs gently so the eye lands on it. */
  spotlightSolo?: boolean;
  /** Hovered, selected or the sole search hit: labelled at every zoom, whatever overlaps it. */
  labelPinned?: boolean;
  /** Lost the label collision pass: its name would overlap a higher-priority one. */
  labelHidden?: boolean;
  /** Hovered or selected: drawn above its neighbours. Set per render by the chart. */
  raised?: boolean;
  /** Newly arrived in the sky: plays the entrance once. Set per render by the chart. */
  entering?: boolean;
  /** Filtered out of the sky: shrinks out for 120ms before it is removed. Set by the chart. */
  leaving?: boolean;
};

export type OrbitRingsData = {
  kind: "rings";
  radii: number[];
  showLabels?: boolean;
};

export type ClusterLabelData = {
  kind: "clusterLabel";
  label: string;
  count?: number;
  nebulaColor?: string;
  clusterKind?: ClusterKind;
  clusterId?: string;
  /**
   * The zoomed-out summary view is on: the cluster stands in for its members, so its label
   * carries their headcount. Set per render by the chart, not by the layout.
   */
  summary?: boolean;
  /**
   * The node's box, in layout px: the cluster's stars plus room above them for the name. The
   * node spans the whole cluster so it is on screen whenever any of the cluster is — which is
   * what lets the name stay pinned in view while you are zoomed in on it.
   */
  box?: { width: number; height: number };
  /** Where the name's bottom-centre sits, in px from the box's top-left: just above the top star. */
  anchor?: { x: number; y: number };
  /** Zoomed in far enough to pin the name in view. Set per render by the chart. */
  pinnable?: boolean;
};

export type NebulaData = {
  kind: "nebula";
  company: string;
  color: string;
  radius: number;
  clusterKind?: ClusterKind;
  clusterId?: string;
};

export type LayoutNode = {
  id: string;
  type: "user" | "contact" | "orbitRings" | "clusterLabel" | "nebula";
  data: GraphNodeData | OrbitRingsData | ClusterLabelData | NebulaData;
  position: { x: number; y: number };
  draggable?: boolean;
  selectable?: boolean;
  zIndex?: number;
};

export type EdgeKind = "solar" | "constellation" | "knows";

export type LayoutEdge = {
  id: string;
  source: string;
  target: string;
  type: "straight" | "labeled";
  animated?: boolean;
  label?: string;
  data?: {
    kind: EdgeKind;
    company?: string;
    reason?:
      | "company"
      | "school"
      | "event"
      | "howMet"
      | "mention"
      | "sharedTags"
      | "sharedInterests";
    label?: string;
    brandColor?: string;
  };
  style?: Record<string, string | number>;
};

export function displayName(c: {
  fullName: string;
  preferredName?: string | null;
}) {
  const preferred = (c.preferredName || "").trim();
  return preferred || c.fullName;
}


function toIso(value: Date | string | null | undefined) {
  if (!value) return null;
  if (typeof value === "string") return value;
  return value.toISOString();
}

function isOverdue(nextFollowUpAt: Date | string | null | undefined) {
  if (!nextFollowUpAt) return false;
  const d =
    typeof nextFollowUpAt === "string"
      ? new Date(nextFollowUpAt)
      : nextFollowUpAt;
  return d.getTime() < Date.now();
}

/**
 * A contact star's own fields — everything but where it sits in the sky. Shared so the
 * inspect card can open a neighbour with the same data the chart would hand it.
 */
export function contactStarData(c: GraphContactInput) {
  const name = displayName(c);
  // The payload's own decision when it made one (graph-data.ts caps comets per cluster);
  // the raw day threshold only for callers that never set it.
  const dormant = c.dormant ?? isCometContact(c.lastInteractionAt);
  return {
    kind: "contact" as const,
    label: name,
    fullName: c.fullName,
    preferredName: c.preferredName,
    initials: initialsFromName(name),
    company: c.company,
    school: c.school ?? null,
    title: c.title,
    score: placementScore(c),
    relationshipScore: clampScore(c.relationshipScore),
    closeness: c.closeness,
    closenessTier: c.closenessTier,
    comet: dormant,
    overdue: isOverdue(c.nextFollowUpAt),
    tags: c.tags,
    aiSummary: c.aiSummary,
    keyFacts: c.keyFacts || [],
    lastInteractionAt: toIso(c.lastInteractionAt),
    hasLoggedInteraction: c.hasLoggedInteraction === true,
    nextFollowUpAt: toIso(c.nextFollowUpAt),
    metContext: c.metContext ?? null,
    dateMet: toIso(c.dateMet ?? null),
    howMet: c.howMet ?? null,
    email: c.email ?? null,
    phone: c.phone ?? null,
    linkedinUrl: c.linkedinUrl ?? null,
    website: c.website ?? null,
    profileImageUrl: c.profileImageUrl ?? null,
  };
}

type PolarPosition = { x: number; y: number; angle: number; radius: number };

/** Layout px between a cluster's highest star and the bottom of its name — clear of its glow. */
const CLUSTER_LABEL_GAP = 22;
/** Room reserved above that for the name itself, so the node's box contains it. */
const CLUSTER_LABEL_HEAD = 48;
/** Margin around the stars on the other three sides of the box. */
const CLUSTER_LABEL_PAD = 24;

function toPosition(x: number, y: number): PolarPosition {
  return { x, y, angle: Math.atan2(y, x), radius: Math.hypot(x, y) };
}

/**
 * Every star carries an always-visible name + role label (see
 * graph-nodes.tsx), so spacing is driven by label size rather than star
 * size: LABEL_WIDTH horizontally, LABEL_HEIGHT vertically.
 */
const LABEL_WIDTH = 104;
const LABEL_HEIGHT = 30;

/** Clear sky between the sun and the first shell's clusters. */
const SUN_CLEAR = 180;
/** Minimum clearance between two cluster footprints. */
const CLUSTER_GAP = LABEL_WIDTH;
/** Scatter field starts this far beyond the figure's extent. */
const SCATTER_CLEAR = 54;
/** Initial width of a cluster's scatter field annulus. */
const SCATTER_FIELD_WIDTH = 110;
/** Headroom beyond the outermost scatter star inside the footprint. */
const FOOT_MARGIN = 34;
/** Gap between the last shell and the deep-space rim. */
const BACKGROUND_GAP = 90;
/** Initial width of the deep-space rim annulus. */
const BACKGROUND_FIELD_WIDTH = 160;
/** Minimum distance between any two figure stars after scaling. */
const FIGURE_STAR_MIN = LABEL_WIDTH;
/** How far a tight template may be upscaled to clear FIGURE_STAR_MIN. */
const FIGURE_MAX_UPSCALE = 2.4;

/**
 * Two stars may not sit inside each other's label boxes: they need either
 * horizontal room for a label, or enough vertical room that a label clears
 * the star below it.
 */
const LABEL_CLEAR_X = LABEL_WIDTH + 8;
const LABEL_CLEAR_Y = LABEL_HEIGHT + 14;

function labelClear(
  a: { x: number; y: number },
  b: { x: number; y: number }
) {
  return (
    Math.abs(a.x - b.x) >= LABEL_CLEAR_X || Math.abs(a.y - b.y) >= LABEL_CLEAR_Y
  );
}

const GRID_OFFSET = 2 ** 20;
const GRID_STRIDE = 2 ** 21;

/**
 * The placed stars, bucketed so a clearance test looks at neighbours rather than everyone.
 *
 * Cells are exactly one label-clearance box wide and tall. Two stars conflict only when they
 * are closer than LABEL_CLEAR_X horizontally AND LABEL_CLEAR_Y vertically, so any conflict
 * sits in the candidate's cell or one of its eight neighbours — the answer is the same as
 * testing every placed star with `labelClear`, which is what this replaced. That linear scan
 * ran for every candidate of every star, and all of a network's unclustered contacts share
 * one field, so it grew with the square of the network.
 */
class ClearanceGrid {
  private cells = new Map<number, Array<{ x: number; y: number }>>();

  /**
   * One number per cell rather than a `"cx,cy"` string: the test below looks up nine cells per
   * candidate, and building and hashing those strings was most of the layout's time at 10,000
   * contacts. Exact for |cx|, |cy| < 2^20 cells — over a hundred million world px either way.
   */
  private static key(cx: number, cy: number) {
    return (cx + GRID_OFFSET) * GRID_STRIDE + (cy + GRID_OFFSET);
  }

  add(p: { x: number; y: number }) {
    const k = ClearanceGrid.key(
      Math.floor(p.x / LABEL_CLEAR_X),
      Math.floor(p.y / LABEL_CLEAR_Y)
    );
    const cell = this.cells.get(k);
    if (cell) cell.push(p);
    else this.cells.set(k, [p]);
  }

  /** True when `labelClear(candidate, p)` holds for every star added so far. */
  clear(candidate: { x: number; y: number }) {
    const cx = Math.floor(candidate.x / LABEL_CLEAR_X);
    const cy = Math.floor(candidate.y / LABEL_CLEAR_Y);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = this.cells.get(ClearanceGrid.key(cx + dx, cy + dy));
        if (!cell) continue;
        for (const p of cell) {
          if (!labelClear(candidate, p)) return false;
        }
      }
    }
    return true;
  }
}

/**
 * Scatter members organically through an annulus — no rings, no lattice.
 * Seeded rejection sampling: each member tries hash-driven spots until one
 * clears every already-placed star's label box; when an annulus fills up it
 * widens and the sampling continues. Deterministic and guaranteed to leave
 * breathing room between nodes.
 */
function scatterField(
  ids: string[],
  seedPrefix: string,
  inner: number,
  initialWidth: number,
  avoid: Array<{ x: number; y: number }>
): { placed: Array<{ id: string; x: number; y: number }>; outer: number } {
  const placed: Array<{ id: string; x: number; y: number }> = [];
  const occupied = new ClearanceGrid();
  for (const p of avoid) occupied.add(p);
  let outer = inner + initialWidth;

  for (const id of ids) {
    let spot: { x: number; y: number } | null = null;
    let attempt = 0;
    let rounds = 0;
    // The same values as hashUnit(seedPrefix + ":" + id, salt), hashing the string once per star.
    const hash = hashUnitStream(`${seedPrefix}:${id}`);
    while (!spot && rounds < 200) {
      for (let tries = 0; tries < 24 && !spot; tries++, attempt++) {
        const u = hash(attempt * 2 + 1);
        const v = hash(attempt * 2 + 2);
        const angle = u * Math.PI * 2;
        // sqrt() → uniform density over the annulus
        const radius = Math.sqrt(
          inner * inner + v * (outer * outer - inner * inner)
        );
        const candidate = {
          x: Math.cos(angle) * radius,
          y: Math.sin(angle) * radius,
        };
        if (occupied.clear(candidate)) {
          spot = candidate;
        }
      }
      if (!spot) {
        outer += 40;
        rounds += 1;
      }
    }
    // Practically unreachable — the annulus grows until a spot clears.
    if (!spot) {
      outer += LABEL_CLEAR_X;
      spot = { x: outer, y: 0 };
    }
    placed.push({ id, ...spot });
    occupied.add(spot);
  }

  const maxR = placed.reduce((m, p) => Math.max(m, Math.hypot(p.x, p.y)), inner);
  return { placed, outer: Math.max(outer, maxR) };
}

/** One cluster's local geometry: undistorted figure plus a scatter field. */
export type ClusterGeometry = {
  cluster: BuiltCluster;
  /** The company family it packs beside (see `clusterFamily`); its own id when it has none. */
  family?: string;
  fit: ClusterFit;
  /** Rotated, scaled shape stars in cluster-local space (index ↔ figureMemberIds). */
  figureLocal: Array<{ x: number; y: number }>;
  figureExtent: number;
  /** Overflow members scattered organically around the figure, cluster-local. */
  scatterLocal: Array<{ id: string; x: number; y: number }>;
  /** Footprint radius: everything the cluster draws stays inside this disk. */
  foot: number;
};

/**
 * Build a cluster's local geometry. The asterism renders at its natural
 * scale with a mild seeded tilt — never warped — and is scaled up further
 * only if a template packs two stars closer than FIGURE_STAR_MIN. Overflow
 * members scatter organically through an annulus fully outside the figure's
 * extent, which guarantees clearance from every figure star and line by
 * construction.
 */
export function buildClusterGeometry(
  fit: ClusterFit,
  /**
   * People seated in this cluster's field without being members of it: loners from the same
   * company family (see `familySatellites`). Placed after the members, so further out.
   */
  satelliteIds: string[] = []
): ClusterGeometry {
  const { shape, figureMemberIds, scatterMemberIds, cluster } = fit;
  const count = figureMemberIds.length;
  const baseScale = scaleForStarCount(count);
  let scale = baseScale;
  const rotation = (hashUnit(cluster.id, 11) - 0.5) * Math.PI * 0.5;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  const stars = shape.stars.slice(0, count);
  if (count > 1) {
    let minDist = Infinity;
    for (let i = 0; i < stars.length; i++) {
      for (let j = i + 1; j < stars.length; j++) {
        minDist = Math.min(
          minDist,
          Math.hypot(stars[i].x - stars[j].x, stars[i].y - stars[j].y)
        );
      }
    }
    if (minDist > 0 && minDist * scale < FIGURE_STAR_MIN) {
      // Open the figure up until its tightest pair clears a label, but never
      // so far that one cluster swallows the sky.
      scale = Math.min(FIGURE_STAR_MIN / minDist, baseScale * FIGURE_MAX_UPSCALE);
    }
  }

  const figureLocal = stars.map((s) => ({
    x: (s.x * cos - s.y * sin) * scale,
    y: (s.x * sin + s.y * cos) * scale,
  }));
  const figureExtent = figureLocal.reduce(
    (m, p) => Math.max(m, Math.hypot(p.x, p.y)),
    scale * 0.3
  );

  const { placed: scatterLocal, outer } = scatterField(
    [...scatterMemberIds, ...satelliteIds],
    cluster.id,
    figureExtent + SCATTER_CLEAR,
    SCATTER_FIELD_WIDTH,
    figureLocal
  );
  const outermost = scatterLocal.length > 0 ? outer : figureExtent;

  return {
    cluster,
    fit,
    figureLocal,
    figureExtent,
    scatterLocal,
    foot: outermost + FOOT_MARGIN,
  };
}

/** The family a cluster packs beside: related companies share one, schools stand alone. */
function clusterFamily(cluster: BuiltCluster): string {
  return cluster.kind === "company"
    ? companyFamilyKey(cluster.name) || cluster.id
    : cluster.id;
}

/**
 * People who belong near a cluster they are not in.
 *
 * A company needs two people to become a constellation, so the one person at Google DeepMind
 * was scattered across the rim of the sky with everyone unclustered — nowhere near Google. Any
 * contact outside a constellation whose company is a known family (see `companyFamilyRoot`)
 * is seated in the outer field of that family's largest cluster instead. They are placed there,
 * not added to it: the cluster's name, headcount and search hits still mean its own members.
 */
function familySatellites(
  contacts: GraphContactInput[],
  eligible: BuiltCluster[]
): Map<string, string[]> {
  const inConstellation = new Set(eligible.flatMap((c) => c.contactIds));
  const headByRoot = new Map<string, BuiltCluster>();
  for (const cluster of eligible) {
    if (cluster.kind !== "company") continue;
    const root = companyFamilyRoot(cluster.name);
    if (!root) continue;
    const head = headByRoot.get(root);
    if (!head || cluster.count > head.count) headByRoot.set(root, cluster);
  }
  const satellites = new Map<string, string[]>();
  if (headByRoot.size === 0) return satellites;
  for (const c of [...contacts].sort((a, b) => a.id.localeCompare(b.id))) {
    if (inConstellation.has(c.id)) continue;
    const root = companyFamilyRoot(c.company);
    const head = root ? headByRoot.get(root) : undefined;
    if (!head) continue;
    const list = satellites.get(head.id);
    if (list) list.push(c.id);
    else satellites.set(head.id, [c.id]);
  }
  return satellites;
}

/** Family-adjacent cluster order: families by total size, members by size. */
function orderClustersByFamily(eligible: BuiltCluster[]): BuiltCluster[] {
  const families = new Map<string, BuiltCluster[]>();
  for (const cluster of eligible) {
    const key = clusterFamily(cluster);
    const list = families.get(key);
    if (list) list.push(cluster);
    else families.set(key, [cluster]);
  }
  return [...families.entries()]
    .map(([key, clusters]) => ({
      key,
      clusters: [...clusters].sort(
        (a, b) => b.count - a.count || a.id.localeCompare(b.id)
      ),
      total: clusters.reduce((s, c) => s + c.count, 0),
    }))
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))
    .flatMap((f) => f.clusters);
}

export type PackedShells = {
  /** Cluster centers, keyed by cluster id. */
  centers: Map<string, { x: number; y: number }>;
  /** Outer edge of the packed sky (last shell radius + its max footprint + gap). */
  skyEdge: number;
  /** Family-adjacent order used for packing. */
  ordered: ClusterGeometry[];
};

/** Exact angular need between two adjacent clusters on a shell of radius R. */
function pairArc(a: ClusterGeometry, b: ClusterGeometry, R: number) {
  return (
    2 * Math.asin(Math.min(1, (a.foot + b.foot + CLUSTER_GAP) / (2 * R)))
  );
}

function shellFits(items: ClusterGeometry[], R: number) {
  if (items.length <= 1) return true;
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    total += pairArc(items[i], items[(i + 1) % items.length], R);
  }
  return total <= Math.PI * 2;
}

/**
 * Pack clusters onto concentric shells around the sun. Greedy fill in
 * family-adjacent order: a shell accepts clusters while the exact chord-based
 * angular budget lasts, then the next shell starts beyond the previous
 * shell's outer edge. Adjacent-slot arcs are exact chord constraints and
 * shells are radially disjoint, so cluster footprints never overlap.
 */
export function packClusterShells(geoms: ClusterGeometry[]): PackedShells {
  const centers = new Map<string, { x: number; y: number }>();
  let prevOuter = SUN_CLEAR;
  let idx = 0;
  let shellIndex = 0;

  while (idx < geoms.length) {
    const items: ClusterGeometry[] = [];
    let maxFoot = 0;
    let R = 0;
    while (idx < geoms.length) {
      const tentative = [...items, geoms[idx]];
      const tentativeMax = Math.max(maxFoot, geoms[idx].foot);
      const tentativeR = prevOuter + tentativeMax + (shellIndex > 0 ? CLUSTER_GAP : 0);
      if (items.length > 0 && !shellFits(tentative, tentativeR)) break;
      items.push(geoms[idx]);
      maxFoot = tentativeMax;
      R = tentativeR;
      idx++;
    }

    // Never split a family across two shells: a family member that did not fit went to the far
    // side of the next shell, however closely related. If the family started partway through
    // this shell, the whole family moves out to the next one — unless it alone fills a shell.
    const next = geoms[idx];
    const last = items[items.length - 1];
    if (next && last?.family && next.family === last.family) {
      let familyStart = items.length - 1;
      while (familyStart > 0 && items[familyStart - 1].family === last.family) familyStart--;
      if (familyStart > 0) {
        idx -= items.length - familyStart;
        items.splice(familyStart);
        maxFoot = Math.max(...items.map((g) => g.foot));
        R = prevOuter + maxFoot + (shellIndex > 0 ? CLUSTER_GAP : 0);
      }
    }

    // Place along the shell: exact pairwise increments plus even slack.
    const start = -Math.PI / 2 + shellIndex * 0.6;
    if (items.length === 1) {
      centers.set(items[0].cluster.id, {
        x: Math.cos(start) * R,
        y: Math.sin(start) * R,
      });
    } else {
      const increments = items.map((g, i) =>
        pairArc(g, items[(i + 1) % items.length], R)
      );
      const used = increments.reduce((a, b) => a + b, 0);
      // Spare arc goes between families, not inside one: spread evenly, a sparse shell pushed
      // Google DeepMind a quarter-turn away from the Google beside it.
      const boundary = items.map(
        (g, i) => !g.family || g.family !== items[(i + 1) % items.length].family
      );
      // One family filling the shell: keep it together and leave the gap after its last member.
      if (!boundary.some(Boolean)) boundary[boundary.length - 1] = true;
      const boundaries = boundary.filter(Boolean).length;
      const spare = Math.max(0, Math.PI * 2 - used);
      let theta = start;
      items.forEach((g, i) => {
        centers.set(g.cluster.id, {
          x: Math.cos(theta) * R,
          y: Math.sin(theta) * R,
        });
        const slack = boundary[i] ? spare / boundaries : 0;
        theta += increments[i] + slack;
      });
    }

    prevOuter = R + maxFoot + CLUSTER_GAP;
    shellIndex += 1;
  }

  return { centers, skyEdge: prevOuter, ordered: geoms };
}

/**
 * The packed sky atlas:
 * - Sun at the center inside a clear core.
 * - Each company/school cluster draws its asterism, undistorted, with
 *   overflow members ringed around it; clusters pack on concentric shells
 *   with guaranteed spacing.
 * - Deep Space and singletons rim the sky beyond the last shell.
 * - Nothing overlaps: stars, figures, and lines all keep their distance.
 */
export type HybridGraphLayout = { nodes: LayoutNode[]; edges: LayoutEdge[] };

export function buildHybridGraphLayout(
  contacts: GraphContactInput[],
  userName: string
): HybridGraphLayout {
  const steps = buildHybridGraphLayoutSteps(contacts, userName);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * `buildHybridGraphLayout`, one phase at a time: it yields between phases so a caller can give
 * the main thread back in between (`src/lib/graph/sky-layout.ts`). At 10,000 contacts the whole
 * layout is ~50ms in one piece — a long task on its own — and no phase is more than ~15ms.
 * Drained without pausing, it is exactly the synchronous layout.
 */
export function* buildHybridGraphLayoutSteps(
  contacts: GraphContactInput[],
  userName: string
): Generator<void, HybridGraphLayout, void> {
  // `clusterBrandColor` normalises, looks up and mixes a colour on every call, and a layout asks
  // about each cluster once for itself and again for every line of its figure. Scoped to this
  // one layout, so it neither outlives it nor ships to pages that never lay out a sky.
  const brandMemo = new Map<string, string>();
  const brandOf = (name: string, kind?: string) => {
    const key = `${kind ?? ""}|${name}`;
    let color = brandMemo.get(key);
    if (color === undefined) {
      color = clusterBrandColor(name, kind);
      brandMemo.set(key, color);
    }
    return color;
  };

  const fit = buildConstellationFit(contacts);
  const { byContactId, fits } = fit;
  yield;

  const eligible = fit.clusters.filter((c) => fits.has(c.id));
  const satellites = familySatellites(contacts, eligible);
  const geoms = orderClustersByFamily(eligible).map((cluster) => ({
    ...buildClusterGeometry(fits.get(cluster.id)!, satellites.get(cluster.id)),
    family: clusterFamily(cluster),
  }));
  yield;
  const { centers, skyEdge } = packClusterShells(geoms);

  const positions = new Map<string, PolarPosition>();
  const figureIds = new Set<string>();

  for (const geom of geoms) {
    const center = centers.get(geom.cluster.id)!;

    geom.fit.figureMemberIds.forEach((id, i) => {
      const p = geom.figureLocal[i] || { x: 0, y: 0 };
      figureIds.add(id);
      positions.set(id, toPosition(center.x + p.x, center.y + p.y));
    });

    for (const p of geom.scatterLocal) {
      positions.set(p.id, toPosition(center.x + p.x, center.y + p.y));
    }
  }

  // Deep Space and singleton clusters scatter across the rim beyond the
  // last shell — same organic field, sky-sized.
  const background = contacts
    .filter((c) => !positions.has(c.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (background.length > 0) {
    const { placed } = scatterField(
      background.map((c) => c.id),
      "deep-space",
      skyEdge + BACKGROUND_GAP,
      BACKGROUND_FIELD_WIDTH,
      []
    );
    for (const p of placed) {
      positions.set(p.id, toPosition(p.x, p.y));
    }
  }

  yield;
  const clusterNodes: LayoutNode[] = [];
  const clusterColorById = new Map<string, string>();
  for (const geom of geoms) {
    const cluster = geom.cluster;
    const color = brandOf(cluster.name, cluster.kind);
    clusterColorById.set(cluster.id, color);

    const memberPositions = cluster.contactIds
      .map((id) => positions.get(id))
      .filter((p): p is PolarPosition => Boolean(p));
    if (memberPositions.length === 0) continue;

    const cx =
      memberPositions.reduce((s, p) => s + p.x, 0) / memberPositions.length;
    const cy =
      memberPositions.reduce((s, p) => s + p.y, 0) / memberPositions.length;
    const starExtent = memberPositions.reduce(
      (m, p) => Math.max(m, Math.hypot(p.x - cx, p.y - cy)),
      80
    );
    const nebulaRadius = Math.max(90, starExtent + 70);

    clusterNodes.push({
      id: `nebula-${cluster.id}`,
      type: "nebula",
      data: {
        kind: "nebula",
        company: cluster.name,
        color,
        radius: nebulaRadius,
        clusterKind: cluster.kind,
        clusterId: cluster.id,
      },
      position: { x: cx, y: cy },
      draggable: false,
      selectable: true,
      zIndex: 0,
    });

    // The name sits centred just above the cluster's highest star, so it reads as the
    // constellation's title. It used to hang outside the footprint on the side facing away from
    // the sun, which could be the bottom of the figure or off the screen entirely once the
    // camera framed the cluster.
    let top = Infinity;
    let bottom = -Infinity;
    let left = Infinity;
    let right = -Infinity;
    for (const p of memberPositions) {
      top = Math.min(top, p.y);
      bottom = Math.max(bottom, p.y);
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
    }
    const boxLeft = left - CLUSTER_LABEL_PAD;
    const boxTop = top - CLUSTER_LABEL_GAP - CLUSTER_LABEL_HEAD;
    const boxWidth = right + CLUSTER_LABEL_PAD - boxLeft;
    const boxHeight = bottom + CLUSTER_LABEL_PAD - boxTop;
    clusterNodes.push({
      id: `cluster-${cluster.id}`,
      type: "clusterLabel",
      data: {
        kind: "clusterLabel",
        label: cluster.name,
        count: cluster.count,
        nebulaColor: color,
        clusterKind: cluster.kind,
        clusterId: cluster.id,
        box: { width: boxWidth, height: boxHeight },
        anchor: { x: (left + right) / 2 - boxLeft, y: CLUSTER_LABEL_HEAD },
      },
      // The name's anchor. The chart sets the node's origin so its box lands around it.
      position: { x: (left + right) / 2, y: top - CLUSTER_LABEL_GAP },
      draggable: false,
      selectable: true,
      zIndex: 7,
    });
  }

  const nodes: LayoutNode[] = [
    {
      id: "rings",
      type: "orbitRings",
      data: {
        kind: "rings",
        radii: [...RING_RADII],
        showLabels: false,
      },
      position: { x: 0, y: 0 },
      draggable: false,
      selectable: false,
      zIndex: -2,
    },
    {
      id: "me",
      type: "user",
      data: {
        kind: "user",
        label: userName || "You",
        initials: initialsFromName(userName || "You"),
      },
      position: { x: 0, y: 0 },
      draggable: false,
      zIndex: 10,
    },
    ...clusterNodes,
    ...contacts.map((c) => {
      const pos = positions.get(c.id) || toPosition(0, 320);
      const star = contactStarData(c);
      const dormant = star.comet;
      const cluster = byContactId.get(c.id);
      return {
        id: c.id,
        type: "contact" as const,
        data: {
          ...star,
          clusterId: cluster?.id,
          clusterName: cluster?.name,
          clusterKind: cluster?.kind,
          figureRole: figureIds.has(c.id)
            ? ("figure" as const)
            : ("scatter" as const),
          clusterColor: cluster ? clusterColorById.get(cluster.id) : undefined,
          orbitAngle: pos.angle,
          orbitRadius: pos.radius,
        },
        position: { x: pos.x, y: pos.y },
        zIndex: dormant ? 6 : 5,
      };
    }),
  ];

  // Constellation path edges only — brand-tinted lines along each figure,
  // synthesized from the same fit that placed the stars.
  yield;
  const edges: LayoutEdge[] = [];
  for (const fitEdge of constellationFitEdges(fit)) {
    const reason = fitEdge.clusterKind === "school" ? "school" : "company";
    const peer: PeerEdge = {
      source: fitEdge.source,
      target: fitEdge.target,
      kind: "constellation",
      reason,
      company: fitEdge.clusterName,
    };
    const layoutEdge = peerEdgeToLayoutEdge(peer);
    const brand = brandOf(fitEdge.clusterName, reason);
    edges.push({
      ...layoutEdge,
      type: "labeled",
      label: undefined,
      style: {
        ...layoutEdge.style,
        stroke: withAlpha(mixWithWhite(brand, 0.55), 0.8),
      },
      data: layoutEdge.data
        ? {
            kind: layoutEdge.data.kind,
            company: layoutEdge.data.company,
            reason: layoutEdge.data.reason,
            brandColor: brand,
          }
        : undefined,
    });
  }

  return { nodes, edges };
}
