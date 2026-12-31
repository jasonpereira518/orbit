"use client";

import { useState } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import { ExternalLink } from "lucide-react";
import { toast } from "@/lib/toast";
import { clearDecisionKey, getSettings, saveDecisionKey } from "@/actions/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/errors";
import { plainErrorRead } from "@/lib/plain-error";
import { TOAST_COPY } from "@/lib/toast-copy";

type Settings = Awaited<ReturnType<typeof getSettings>>;

/**
 * The optional TypeSafe key, for Jev — the decision model behind the yes/no and ranking steps
 * (`src/lib/decisions/`). Its own card rather than a fourth entry in the provider picker:
 * it is not a chat model, nobody "switches" to it, and it runs beside whichever provider is
 * picked above. With no key saved nothing changes, so the copy never implies one is needed.
 */
export function DecisionModelSettings({ initialSettings }: { initialSettings: Settings }) {
  const [state, setState] = useState(initialSettings.decisionModel);
  const [seenInitial, setSeenInitial] = useState(initialSettings);
  if (seenInitial !== initialSettings) {
    setSeenInitial(initialSettings);
    setState(initialSettings.decisionModel);
  }
  const [apiKey, setApiKey] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [pending, start] = useGuardedTransition();

  // Without Jev each step runs exactly as it did before: some on your chat model, some on
  // Orbit's own rules (keyword filters, name matching). So the copy says "as before", not
  // "on your chat model", which was only true of some of them.
  const status = state.switchedOff
    ? "Off on this server — small yes-or-no steps run as before"
    : state.keySaved
      ? "TypeSafe key saved · Jev handles small yes-or-no and ranking steps"
      : "Add a TypeSafe key to let Jev handle small yes-or-no and ranking steps";

  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <h4 className="text-sm font-medium text-ink">Decision model · optional</h4>
        <p className="text-sm text-muted-foreground" role="status">
          {status}
        </p>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <Label htmlFor="typesafe-key">TypeSafe API key</Label>
          {/*
            TypeSafe's own console, the host its homepage signs people in at. Linked at the
            root rather than a keys page: what sits behind that sign-in cannot be checked from
            here, and a deep link that has moved is worse than one more click.
          */}
          <a
            href="https://console.typesafe.ai/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 py-1 text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            Get a key
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
        </div>
        <Input
          id="typesafe-key"
          type="password"
          autoComplete="off"
          placeholder={state.keySaved ? "•••••••• (leave blank to keep current)" : "Paste your TypeSafe key"}
          value={apiKey}
          aria-invalid={keyError ? true : undefined}
          aria-describedby={keyError ? "typesafe-key-error" : undefined}
          onChange={(e) => {
            setApiKey(e.target.value);
            setKeyError(null);
          }}
        />
        {keyError && (
          <p id="typesafe-key-error" role="alert" className="text-sm text-destructive">
            {keyError}
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={pending || !apiKey.trim()}
          onClick={() =>
            start(async () => {
              try {
                const res = await saveDecisionKey(apiKey);
                if (!res.ok) {
                  setKeyError(res.error);
                  plainErrorRead(res);
                  return;
                }
                setKeyError(null);
                setApiKey("");
                setState((await getSettings()).decisionModel);
                toast.success(res.keyNote ?? "TypeSafe key saved");
              } catch (err) {
                toast.error(friendlyError(err, TOAST_COPY.saveFailed));
              }
            })
          }
        >
          Save key
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={pending || !state.keySaved}
          onClick={() =>
            start(async () => {
              try {
                await clearDecisionKey();
                setState((await getSettings()).decisionModel);
                toast.success("TypeSafe key cleared");
              } catch (err) {
                toast.error(friendlyError(err, TOAST_COPY.saveFailed));
              }
            })
          }
        >
          Clear key
        </Button>
      </div>
    </div>
  );
}
