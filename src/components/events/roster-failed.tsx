"use client";

import { useEffect } from "react";
import { plainErrorRead } from "@/lib/plain-error";

/**
 * Where the guest list goes, when it couldn't be read. A client component only to say that the words
 * were read; the code stays off the page.
 */
export function RosterFailed({ words, code }: { words: string; code: string | null }) {
  useEffect(() => plainErrorRead({ error: words, ref: code }), [words, code]);
  return (
    <p className="rounded-xl border border-border/70 bg-card px-4 py-3 text-sm text-muted-foreground">
      {words}
    </p>
  );
}
