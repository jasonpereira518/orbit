"use client";

import { formatDay } from "@/lib/dates";
import { useEffect, useState } from "react";
import { listStrategyProjects, reviewStrategyProject } from "@/actions/strategy";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Project = Awaited<ReturnType<typeof listStrategyProjects>>[number];

export function StrategyProjects({ active }: { active: boolean }) {
  const [items, setItems] = useState<Project[]>([]);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState("");
  const [text, setText] = useState("");
  useEffect(() => {
    if (!active) return;
    let live = true;
    listStrategyProjects().then(rows => {
      if (live) setItems(rows);
    }).catch(() => { if (live) toast.error("Couldn’t load project assumptions"); });
    return () => { live = false; };
  }, [active]);

  async function save(id: string, decision: string) {
    setBusy(true);
    try {
      setItems(await reviewStrategyProject(id, decision, text));
      setEditing("");
    } catch {
      toast.error("Couldn’t save this change. Please try again");
    } finally {
      setBusy(false);
    }
  }

  if (!items.length) return null;
  return (
    <section className="flex flex-col gap-2 border-t border-border/60 p-4">
      <h3 className="text-sm font-medium">Projects and priorities</h3>
      <p className="text-xs text-muted-foreground">Orbit uses active projects and recurring themes from recent chats to personalize advice. Changes here leave the original records intact.</p>
      {items.map(p => (
        <details key={p.id} className="rounded-lg bg-muted/50 p-2 text-sm">
          <summary className="cursor-pointer break-words">
            {p.detail || p.title} · {p.decision}{p.review && " · New activity"}
          </summary>
          <p className="my-2 text-xs text-muted-foreground">
            {p.source} · {formatDay(p.date)} · {p.summary || p.title}
          </p>
          {editing === p.id ? (
            <div className="flex flex-col gap-2">
              <Input value={text} onChange={e => setText(e.target.value)} maxLength={240} aria-label="Correct project context" />
              <Button size="sm" disabled={busy || !text.trim()} onClick={() => save(p.id, "edited")}>Save correction</Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing("")}>Cancel</Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => { setEditing(p.id); setText(p.detail || p.title); }}>Edit</Button>
              {Object.entries({ confirmed: "Confirm original", rejected: "Never true", ended: "Ended", forgotten: "Hide from chat" }).map(([key, label]) =>
                <Button key={key} size="sm" variant="outline" disabled={busy} onClick={() => save(p.id, key)}>{label}</Button>
              )}
            </div>
          )}
        </details>
      ))}
    </section>
  );
}
