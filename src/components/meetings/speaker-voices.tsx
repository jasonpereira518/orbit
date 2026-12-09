"use client";

/**
 * "Voices": one chip per voice in a meeting transcript. Tap one to say who it is: Me, one of
 * the people you listed, or a name. The name is written over that voice's label on its lines
 * (`relabelSpeaker`), with an Undo, because nothing reverses it later.
 */

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { relabelMeetingSpeaker } from "@/actions/meetings";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cleanSpeakerName, SPEAKER_NAME_MAX } from "@/lib/speaker-display";
import { toast } from "@/lib/toast";

export type RenameVoice = (from: string, to: string) => Promise<(() => Promise<void>) | null>;

export function SpeakerVoices({
  names,
  people,
  onRename,
  hint,
}: {
  /** label → what the transcript shows for it (`speakerDisplayNames`), in order of first speaking. */
  names: ReadonlyMap<string, string>;
  /** Offered as choices: the meeting's attendees. */
  people: readonly string[];
  onRename: RenameVoice;
  hint?: string;
}) {
  const voices = [...names];
  // Nothing to tell apart until someone other than "You" is speaking.
  if (!voices.some(([label]) => label !== "you")) return null;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Voices">
        <span className="mr-1 text-xs font-medium text-muted-foreground">Voices</span>
        {voices.map(([label, shown]) => (
          <VoiceChip key={label} label={label} shown={shown} people={people} onRename={onRename} />
        ))}
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * A finished meeting's page: the same chips, renaming through the action and re-reading the
 * page. Only the transcript changes; a summary already written keeps the names it had.
 */
export function MeetingVoices({
  sessionId,
  voices,
  people,
}: {
  sessionId: string;
  /** `speakerDisplayNames` as entries: a Map can't cross from the server. */
  voices: Array<[string, string]>;
  people: string[];
}) {
  const router = useRouter();
  const names = useMemo(() => new Map(voices), [voices]);
  const rename: RenameVoice = async (from, to) => {
    const res = await relabelMeetingSpeaker(sessionId, from, to);
    if (!res.ok) {
      toast.error(res.error);
      return null;
    }
    router.refresh();
    return async () => {
      const back = await relabelMeetingSpeaker(sessionId, res.to, from, res.seqs);
      if (!back.ok) toast.error(back.error);
      router.refresh();
    };
  };
  return <SpeakerVoices names={names} people={people} onRename={rename} />;
}

function VoiceChip({
  label,
  shown,
  people,
  onRename,
}: {
  label: string;
  shown: string;
  people: readonly string[];
  onRename: RenameVoice;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const choices = [...new Set(people.map((p) => p.trim()).filter((p) => p && p !== shown))];

  const pick = async (to: string, toShown: string) => {
    setBusy(true);
    const undo = await onRename(label, to);
    setBusy(false);
    if (!undo) return;
    setOpen(false);
    setTyped("");
    toast.success(`${shown} is now ${toShown}`, {
      action: { label: "Undo", onClick: () => void undo() },
    });
  };
  const typedName = cleanSpeakerName(typed);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button type="button" variant="outline" size="xs" className="gap-1" aria-label={`Who is ${shown}?`}>
            {shown}
            <ChevronDown className="size-3" />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-64 space-y-2">
        <p className="text-sm font-medium text-foreground">Who is {shown}?</p>
        <div className="flex flex-wrap gap-1.5">
          {label !== "you" && (
            <Button type="button" size="xs" variant="secondary" disabled={busy} onClick={() => void pick("you", "You")}>
              Me
            </Button>
          )}
          {choices.map((p) => (
            <Button key={p} type="button" size="xs" variant="secondary" disabled={busy} onClick={() => void pick(p, p)}>
              {p}
            </Button>
          ))}
        </div>
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (typedName) void pick(typedName, typedName);
          }}
        >
          <Input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            maxLength={SPEAKER_NAME_MAX}
            placeholder="Their name"
            aria-label={`Name for ${shown}`}
            className="h-7 text-sm"
          />
          <Button type="submit" size="sm" disabled={busy || !typedName}>
            Save
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
