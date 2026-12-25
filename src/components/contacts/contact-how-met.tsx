"use client";

import { removeContactRelationshipKind } from "@/actions/contacts";
import { ProfileSection } from "@/components/contacts/profile-section";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/errors";
import type { RelationshipContext } from "@/lib/relationship-context";
import { useGuardedTransition } from "@/lib/single-flight";
import { toast } from "@/lib/toast";
import { TOAST_COPY } from "@/lib/toast-copy";
import { useRouter } from "next/navigation";

/** How you met: what was typed or imported leads, and what the LinkedIn deep read found adds to it. */
export function ContactHowMet({
  contactId,
  met,
  dated,
  relationship,
}: {
  contactId: string;
  met: { text: string; meta: string | null } | null;
  /** The day you met is known, and already in `met`. */
  dated: boolean;
  /** LinkedIn deep read: how you met (quoted), the kind and where you overlapped. Null when off. */
  relationship: RelationshipContext | null;
}) {
  const router = useRouter();
  const [pending, start] = useGuardedTransition();
  const { origin, overlaps = [], kind } = relationship ?? {};
  if (!met && !origin && !kind && !overlaps.length) return null;

  const known = met ? `${met.text} ${met.meta ?? ""}` : "";
  const lead = met?.text ?? origin?.text ?? null;
  const more = [
    met?.meta,
    met && origin && !known.includes(origin.text) ? origin.text : null,
    // A month or a year on its own never goes into the date you met, so it is said here.
    !dated ? origin?.when : null,
    origin?.excerpt ? `From your messages: “${origin.excerpt}”` : null,
    ...overlaps,
  ].filter((line): line is string => Boolean(line));

  return (
    <ProfileSection side title="How you met">
      <div className="space-y-2.5">
        {lead && <p className="text-[0.9375rem]/5.5">{lead}</p>}
        {more.map((line) => (
          <p key={line} className="type-support">
            {line}
          </p>
        ))}
        {kind && (
          <p className="type-support flex items-center gap-1">
            <span className="first-letter:capitalize">{kind}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={pending}
              aria-label={`Not right? Remove “${kind}”`}
              onClick={() =>
                start(async () => {
                  try {
                    const res = await removeContactRelationshipKind(contactId);
                    if (!res.ok) {
                      toast.error(TOAST_COPY.relationshipKindFailed);
                      return;
                    }
                    toast.success(TOAST_COPY.relationshipKindRemoved);
                    router.refresh();
                  } catch (err) {
                    toast.error(friendlyError(err, TOAST_COPY.relationshipKindFailed));
                  }
                })
              }
            >
              Not right?
            </Button>
          </p>
        )}
      </div>
    </ProfileSection>
  );
}
