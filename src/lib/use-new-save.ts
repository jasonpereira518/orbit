"use client";

import { useEffect, useState } from "react";
import { unchanged } from "@/lib/edit-draft";
import { createSaveKey } from "@/lib/save-key";

/** One thing being written: from an empty form until it is saved, or the form is closed on it. */
type Draft = { card: string; keys: ReturnType<typeof createSaveKey>; newest?: string };

function createNewSave<T>() {
  /** What the form holds now. None once it is gone. */
  let held: T | undefined;
  let draft: Draft | null = null;

  return {
    holds(now: T | undefined) {
      held = now;
      return () => {
        held = undefined;
      };
    },

    /** A press of Save. What is sent must be made from `contents` alone, or its key is a lie. */
    start(contents: T) {
      const mine = (draft ??= { card: `new:${crypto.randomUUID()}`, keys: createSaveKey() });
      const saveKey = mine.keys.for(contents);
      mine.newest = saveKey;
      return {
        saveKey,
        /**
         * What `runEdit` or `runToastAction` knows it by. Saving again from the same form takes the
         * card of the last try down. What is written after the form was closed leaves it up, since
         * only that card still has the first words.
         */
        card: mine.card,
        /**
         * It worked, the first time or by Try again. Says whether the form still holds exactly this,
         * so that closing and emptying it loses nothing.
         */
        saved(): boolean {
          // One sent since may still need its key.
          if (mine.newest === saveKey) mine.keys.done();
          if (draft !== mine || !unchanged<T | undefined>(held, contents)) return false;
          draft = null;
          return true;
        },
      };
    },

    /** The form was closed or emptied, so what is written next is something else. */
    startOver() {
      draft = null;
    },
  };
}

/**
 * Saving something new so that Try again is safe: the key to send along (`lib/save-key.ts`), and
 * whether the form can go once it worked. By then it may have been changed, closed, or opened
 * again for something else.
 *
 * `now` is what the form holds, in the words it would be saved in. None for a button with no form.
 */
export function useNewSave<T>(now?: T) {
  const [save] = useState(createNewSave<T>);
  useEffect(() => save.holds(now));
  return save;
}
