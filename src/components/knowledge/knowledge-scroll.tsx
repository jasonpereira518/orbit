"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * Where Knowledge's panes stand when the selected person (`?p=`) changes (KNOW-4).
 *
 * Below `lg` the list and the dossier are two screens in one scroller, so a person picked ten
 * rows down used to open already scrolled past their name. Opening someone puts both the
 * body and the dossier pane at the top; going back to the list puts the body where the list
 * was left. From `lg` the body does not scroll and only the dossier pane resets.
 *
 * Renders nothing; it finds the scrollers by id.
 */
export function KnowledgeScroll({ selectedId }: { selectedId: string | null }) {
  const listTop = useRef(0);
  const selected = useRef(selectedId);

  // Remember the list's place while it is the screen being scrolled.
  useEffect(() => {
    const body = document.getElementById("knowledge-body");
    if (!body) return;
    const onScroll = () => {
      if (!selected.current) listTop.current = body.scrollTop;
    };
    body.addEventListener("scroll", onScroll, { passive: true });
    return () => body.removeEventListener("scroll", onScroll);
  }, []);

  // Layout effect: before paint, so the dossier never flashes at the list's offset.
  useLayoutEffect(() => {
    selected.current = selectedId;
    const body = document.getElementById("knowledge-body");
    const pane = document.getElementById("knowledge-dossier");
    if (selectedId) {
      body?.scrollTo({ top: 0 });
      pane?.scrollTo({ top: 0 });
    } else {
      body?.scrollTo({ top: listTop.current });
    }
  }, [selectedId]);

  return null;
}
