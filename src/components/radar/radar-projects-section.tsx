"use client";

import { useEffect, useState } from "react";
import { Loader2, Pencil, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  addRadarProject,
  listRadarProjects,
  removeRadarProject,
  updateRadarProject,
  type RadarProjectView,
} from "@/actions/radar";
import { friendlyError } from "@/lib/errors";
import { useGuardedTransition } from "@/lib/single-flight";
import { toast } from "@/lib/toast";

const SOURCE_LABELS: Record<string, string> = {
  gmail: "Found in email",
  calendar: "Found in your calendar",
  notes: "Found in your notes",
  manual: "Added by you",
};

/**
 * The active projects Radar matches people against (`user_projects`). Read only when the
 * settings sheet opens, so the Radar page itself spends no statement on them.
 */
export function RadarProjectsSection({ open }: { open: boolean }) {
  const [projects, setProjects] = useState<RadarProjectView[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; title: string; summary: string } | null>(null);
  const [pending, start] = useGuardedTransition();

  useEffect(() => {
    if (!open) return;
    let live = true;
    listRadarProjects()
      .then((rows) => {
        if (!live) return;
        setProjects(rows);
        setLoadError(false);
      })
      .catch(() => live && setLoadError(true));
    return () => {
      live = false;
    };
  }, [open]);

  const run = <T,>(work: () => Promise<T>, after: (value: T) => void) =>
    start(async () => {
      try {
        after(await work());
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t save that — try again?"));
      }
    });

  function add() {
    const title = draft.trim();
    if (!title) return;
    run(
      () => addRadarProject({ title }),
      (result) => {
        if (!result.ok) return toast.error(result.error);
        setDraft("");
        setProjects((prev) => [result.project, ...(prev ?? []).filter((p) => p.id !== result.project.id)]);
      }
    );
  }

  function saveEdit() {
    if (!editing) return;
    const current = projects?.find((p) => p.id === editing.id);
    run(
      () =>
        updateRadarProject({
          id: editing.id,
          title: editing.title,
          summary: editing.summary.trim() || null,
          topics: current?.topics ?? [],
        }),
      (result) => {
        if (!result.ok) return toast.error(result.error);
        setEditing(null);
        setProjects((prev) => (prev ?? []).map((p) => (p.id === result.project.id ? result.project : p)));
      }
    );
  }

  function remove(project: RadarProjectView) {
    run(
      () => removeRadarProject(project.id),
      (result) => {
        if (!result.ok) return toast.error(result.error);
        setProjects((prev) => (prev ?? []).filter((p) => p.id !== project.id));
        toast.success(`Removed “${project.title}”. Radar won’t add it back on its own.`);
      }
    );
  }

  return (
    <div className="space-y-2 px-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add a project you’re working on…"
          aria-label="New project"
          maxLength={80}
          className="h-8 text-sm"
        />
        <Button type="submit" size="sm" variant="outline" className="h-8" disabled={pending || !draft.trim()}>
          <Plus className="size-3.5" aria-hidden />
          Add
        </Button>
      </form>

      {loadError ? (
        <p className="text-xs text-muted-foreground">Couldn’t load your projects. Close and reopen settings to try again.</p>
      ) : projects === null ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" aria-hidden />
          Loading projects…
        </p>
      ) : projects.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No active projects yet. Add one, or Radar finds them in your email, calendar and notes.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {projects.map((project) =>
            editing?.id === project.id ? (
              <li key={project.id} className="space-y-1.5 rounded-lg border border-border/70 p-2">
                <Input
                  value={editing.title}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                  aria-label="Project title"
                  maxLength={80}
                  className="h-8 text-sm"
                />
                <Input
                  value={editing.summary}
                  onChange={(e) => setEditing({ ...editing, summary: e.target.value })}
                  placeholder="One line on what it is (optional)"
                  aria-label="Project summary"
                  maxLength={300}
                  className="h-8 text-sm"
                />
                <div className="flex justify-end gap-1.5">
                  <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                  <Button type="button" size="sm" className="h-7" disabled={pending || !editing.title.trim()} onClick={saveEdit}>
                    Save
                  </Button>
                </div>
              </li>
            ) : (
              <li key={project.id} className="flex items-start gap-2 rounded-lg border border-border/70 p-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{project.title}</span>
                  {project.summary ? (
                    <span className="line-clamp-2 block text-xs text-muted-foreground">{project.summary}</span>
                  ) : null}
                  <span className="block text-3xs text-muted-foreground">
                    {SOURCE_LABELS[project.detectedFrom] ?? "Found by Radar"}
                  </span>
                </span>
                <button
                  type="button"
                  className="tap-target rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-ink"
                  aria-label={`Edit ${project.title}`}
                  disabled={pending}
                  onClick={() => setEditing({ id: project.id, title: project.title, summary: project.summary ?? "" })}
                >
                  <Pencil className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  className="tap-target rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-ink"
                  aria-label={`Remove ${project.title}`}
                  disabled={pending}
                  onClick={() => remove(project)}
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            )
          )}
        </ul>
      )}
    </div>
  );
}
