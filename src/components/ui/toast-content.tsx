"use client";

import type { ReactNode } from "react";
import type { ExternalToast } from "sonner";
import { ErrorCardBody } from "@/components/ui/error-card";
import { ExpandableMessage, needsSeeMore } from "@/components/ui/expandable-message";
import { ExpandableText } from "@/components/ui/expandable-text";
import type { ErrorCard } from "@/lib/error-card";

/**
 * What a pop-up draws inside the toast. `lib/toast.tsx` decides when to send one and imports
 * nothing else from components; `ui/sonner.tsx` styles the toast around it.
 */

/** An error, which sonner takes as the toast's title. */
export function errorCardContent(
  card: ErrorCard,
  onLayoutChange: () => void,
  onClose: () => void,
  onDetails: (open: boolean) => void
) {
  return <ErrorCardBody card={card} onLayoutChange={onLayoutChange} onClose={onClose} onDetails={onDetails} />;
}

/** A title, cut short behind a "See more" when it is long. */
export function maybeExpandable(message: ReactNode, onLayoutChange?: () => void) {
  if (typeof message !== "string" || !needsSeeMore(message)) return message;
  return <ExpandableMessage message={message} onLayoutChange={onLayoutChange} />;
}

/**
 * Give a long description a "See more" instead of just cutting it off.
 *
 * The title has had an expander for a while; the description was clamped at
 * three lines with an ellipsis and no way past it, so anything a caller put
 * beyond that was simply unreadable. `ExpandableText` measures rather than
 * counting characters, so the control only appears when the text genuinely
 * overflows — a three-line description shows no button at all.
 *
 * Expanded it is still capped: the content column in `ui/sonner.tsx` has a
 * max height and scrolls, which is what stops a stack trace turning the toast
 * into a full-height panel. The clamp lives here rather than on
 * `classNames.description`, because a clamp on the wrapper would keep cutting
 * at three lines no matter what this expanded to.
 */
export function maybeExpandableDescription(
  data?: ExternalToast,
  onLayoutChange?: () => void
): ExternalToast | undefined {
  if (!data || typeof data.description !== "string") return data;
  return {
    ...data,
    description: (
      <ExpandableText
        text={data.description}
        lines={3}
        // `classNames.description` sizes the wrapper; this matches it on the
        // paragraph, which `ExpandableText` otherwise renders at `text-sm`.
        className="text-[13px] leading-5 text-muted-foreground"
        buttonClassName="orbit-toast-expander"
        onLayoutChange={onLayoutChange}
      />
    ),
  };
}
