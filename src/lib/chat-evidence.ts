/**
 * Citations for a chat answer: `[e7]` markers that point at the specific note or interaction
 * a claim came from.
 *
 * The ledger is minted from what the model is actually SHOWN, after every cap and trim has
 * already run — never from the underlying rows before budgeting. A ledger built any other
 * way could contain a source the model never saw, which would make a citation unfalsifiable:
 * the marker would look verified but prove nothing. See `buildChatPrompt` (@/lib/ai) for
 * where minting happens, and `budgetContactsContext` (@/lib/chat-retrieval) for the caps it
 * happens after.
 *
 * Ids are deduplicated by source identity, so the same interaction cited from a contact's
 * timeline and again from a research passage gets ONE id, not two — a person clicking a
 * later chip and an earlier chip for "the same coffee" would otherwise land on two different,
 * confusingly identical snippets.
 *
 * The ledger also remembers the exact words shown under each id, for the length of the answer.
 * They are never stored: saving the answer turns them into `PinnedPassage`s, which say where
 * the words sit in the source without repeating them. See `@/lib/chat-passages`.
 */

/**
 * Where one sentence sits in its source, and its fingerprint, so it is found again if it moves.
 * `sum` is a cheap checksum of the same words: it says where the fingerprint is worth checking.
 */
export type PinnedSpan = { start: number; length: number; sum: number; hash: string };

/** The words of one field of a source that an answer was shown, by position. Never the words. */
export type PinnedPassage = {
  /** Which field: `notes`, `summary`, `facts`, or `line:<startMs>` of a transcript. */
  part: string;
  /** Fingerprint of the whole field when the answer was saved: a different one means it was edited. */
  version: string;
  spans: PinnedSpan[];
};

export type PassageLocation = {
  revision: string;
  textKind?: "summary" | "notes";
  chunkHash?: string;
  chunkIndex?: number;
  start: number;
  length: number;
  opportunityId?: string;
  disposition?: "withdrawal";
  path?: {
    mentionId: string;
    destinationId: string;
    proofId: string;
    proofRevision: string;
    employerRevision: string;
  };
};

export type HistoricalSource = {
  kind: "history";
  sourceId: string;
  contactId: string | null;
  date: string;
  previousId?: string;
  field?: string;
};

/** Offsets into the saved answer (UTF-16). These record attribution, not a
 * judgment that the underlying text logically entails the model's claim. */
export type CitationUse = { start: number; marker: number; end: number };
export type EvidenceSource = SourceRecord & { uses?: CitationUse[] };
type SourceRecord =
  | HistoricalSource
  | {
      kind: "interaction";
      location?: PassageLocation;
      /** `interactions.id`. */
      sourceId: string;
      contactId: string | null;
      /** ISO day, for display; not re-derived from `sourceId` at render time. */
      date: string | null;
      /** Absent on answers saved before passages were pinned, or when the words could not be placed. */
      passages?: PinnedPassage[];
    }
  | {
      kind: "contact";
      revision?: string;
      /** The contact's summary, notes and key facts as a whole — not one dated event. */
      contactId: string;
      passages?: PinnedPassage[];
    }
  | {
      kind: "meeting";
      segments?: { startMs: number | null; revision: string; start: number; length: number }[];
      /** `meeting_sessions.id`. One chip per meeting, whichever of its lines was cited. */
      sourceId: string;
      /** ISO day, for display. */
      date: string | null;
      /** Where in the meeting the cited line was said; null for its summary. */
      startMs: number | null;
      passages?: PinnedPassage[];
    }
  | {
      kind: "email_event";
      revision?: string;
      /** `email_events.id`: what the user's mail meant, as the email-insights feature derived it. */
      sourceId: string;
      contactId: string | null;
      /** ISO day of the email. */
      date: string | null;
    };

function keyOf(source: EvidenceSource): string {
  switch (source.kind) {
    case "history":
      return `history:${source.sourceId}:${source.previousId ?? ""}:${source.field ?? ""}`;
    case "interaction":
      return `interaction:${source.sourceId}`;
    case "meeting":
      return `meeting:${source.sourceId}`;
    case "email_event":
      return `email_event:${source.sourceId}`;
    default:
      return `contact:${source.contactId}`;
  }
}

/** One excerpt as the model saw it. `startMs` places a line of a transcript. */
export type ShownText = { text: string; startMs?: number | null };

export type EvidenceLedger = {
  /**
   * Returns the source's id, minting a new one only if this exact source hasn't been cited yet.
   * `shown` is the source's own words as they appear beside the marker; every cut is kept.
   */
  mint: (source: EvidenceSource, ...shown: ShownText[]) => string;
  shown: (id: string) => readonly ShownText[];
  resolve: (id: string) => EvidenceSource | undefined;
  /** Every source minted so far, in minting order. */
  entries: () => ReadonlyMap<string, EvidenceSource>;
};

export function createEvidenceLedger(): EvidenceLedger {
  const byKey = new Map<string, string>();
  const byId = new Map<string, EvidenceSource>();
  const shownById = new Map<string, ShownText[]>();
  let next = 1;
  return {
    mint(source, ...shown) {
      const key = keyOf(source);
      let id = byKey.get(key);
      if (!id) {
        id = `e${next++}`;
        byKey.set(key, id);
        byId.set(id, source);
        shownById.set(id, []);
      }
      const cuts = shownById.get(id)!;
      for (const cut of shown) {
        if (cut.text.trim() && !cuts.some((c) => c.text === cut.text && c.startMs === cut.startMs)) cuts.push(cut);
      }
      return id;
    },
    shown(id) {
      return shownById.get(id) ?? [];
    },
    resolve(id) {
      return byId.get(id);
    },
    entries() {
      return byId;
    },
  };
}

/** A citation marker: `[e7]`, `[e12]`. Never matches inside a longer token like `[e7a]`. */
const MARKER_RE = /\[e(\d+)\]/g;

/** Called after list expansion. A repeated citation may support different
 * statements. Adjacent markers share a span. Never persist source prose. */
export function evidenceForAnswer(text: string, sources: Readonly<Record<string,EvidenceSource>>) {
  const result: Record<string,EvidenceSource> = {};
  let start = 0;
  let lastEnd = 0;
  for (const m of text.matchAll(MARKER_RE)) {
    const id = "e" + m[1];
    const source = sources[id];
    if (!source) continue;
    const marker = m.index;
    const between = text.slice(lastEnd,marker);
    if (between.trim()) {
      start = lastEnd;
      for (const boundary of between.matchAll(/\n|[.!?]\s+(?=\S)/g)) {
        start = lastEnd + boundary.index + boundary[0].length;
      }
      while (start < marker && /\s/.test(text[start])) start++;
    }
    lastEnd = marker + m[0].length;
    const item = result[id] ??= {...source,uses:[]};
    item.uses!.push({start,marker,end:lastEnd});
  }
  return result;
}

/** Some answers group several supported premises into one set of brackets. */
function individualMarkers(text: string) {
  return text.replace(/\[e\d+(?:\s*,\s*e\d+)+\]/g,
    group => group.slice(1,-1).split(/\s*,\s*/).map(id => "["+id+"]").join(""));
}

/** Every distinct `[eN]` id referenced in `text`, in order of first appearance, deduplicated. */
export function citedIds(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of individualMarkers(text).matchAll(MARKER_RE)) {
    const id = `e${m[1]}`;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** After a sentence's end and any markers that trail it, unless another marker follows. */
const SENTENCE_BREAK = /(?<=[.!?](?:\s*\[e\d+\])*)\s+(?!\[e\d)/;

/** The sentences of an answer that carry `[id]`, without their markers: what the citation backs. */
export function claimsFor(answer: string, id: string): string[] {
  return answer
    .split(/\n+/)
    .flatMap((line) => line.split(SENTENCE_BREAK))
    .filter((sentence) => sentence.includes(`[${id}]`))
    .map((sentence) => sentence.replace(/\s*\[e\d+\]/g, "").trim());
}

/**
 * Remove every `[eN]` marker whose id is not in `validIds`, and report how many were removed.
 *
 * `validIds` is every id the ledger actually minted — the ones the model was shown — not just
 * the ones a caller expects to be cited. A marker for an id outside that set can only be the
 * model inventing a citation (a hallucinated source, or a stale id from earlier in a very long
 * answer), and it is stripped rather than left to render as a dead link.
 */
export function stripUnresolvedMarkers(
  text: string,
  validIds: ReadonlySet<string>
): { text: string; strippedCount: number } {
  let strippedCount = 0;
  const out = individualMarkers(text).replace(MARKER_RE, (whole, num: string) => {
    const id = `e${num}`;
    if (validIds.has(id)) return whole;
    strippedCount += 1;
    return "";
  });
  return { text: out, strippedCount };
}
