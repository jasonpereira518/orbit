"use client";

import { useTransition } from "react";
import { Ellipsis, Globe, Mail, Orbit, Phone, RotateCcw } from "lucide-react";
import { setConstellationPin } from "@/actions/contacts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LinkedInGlyph } from "@/components/ui/linkedin-glyph";
import { buildLinkedInUrl } from "@/lib/outreach-channels";
import { runToastAction } from "@/lib/toast";

type Pin = "in" | "out" | null;

export type ContactMenuChannels = {
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  website?: string | null;
};

/** On the star chart or off it. `pin` is the person's own choice; null leaves it to the rule. */
export type ConstellationChoice = { pin: Pin; substantive: boolean };

/** Everything on a person's page that is not one of its buttons: where else to reach them, and the constellation. */
export function ContactMoreMenu({
  contactId,
  name,
  channels: { email, phone, linkedinUrl, website },
  constellation,
  className,
}: {
  contactId: string;
  name: string;
  channels: ContactMenuChannels;
  /** Left out while the constellation filter is off: the choice would change nothing. */
  constellation?: ConstellationChoice;
  className?: string;
}) {
  const reachable = Boolean(email || phone || linkedinUrl || website);
  if (!reachable && !constellation) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button type="button" variant="ghost" size="icon-lg" className={className} aria-label={`More actions for ${name}`} title="More actions">
            <Ellipsis aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-auto max-w-80 min-w-56">
        {linkedinUrl && (
          <DropdownMenuItem render={<a href={buildLinkedInUrl(linkedinUrl)} target="_blank" rel="noopener noreferrer" />}>
            <LinkedInGlyph className="size-4" /> Open on LinkedIn
          </DropdownMenuItem>
        )}
        {email && (
          <DropdownMenuItem render={<a href={`mailto:${email}`} />}>
            <Mail aria-hidden /> <span className="truncate">{email}</span>
          </DropdownMenuItem>
        )}
        {phone && (
          <DropdownMenuItem render={<a href={`tel:${phone}`} />}>
            <Phone aria-hidden /> {phone}
          </DropdownMenuItem>
        )}
        {website && (
          <DropdownMenuItem
            render={<a href={website.startsWith("http") ? website : `https://${website}`} target="_blank" rel="noopener noreferrer" />}
          >
            <Globe aria-hidden /> <span className="truncate">{website.replace(/^https?:\/\/(www\.)?|\/$/gi, "")}</span>
          </DropdownMenuItem>
        )}
        {reachable && constellation && <DropdownMenuSeparator />}
        {constellation && <ConstellationItems contactId={contactId} {...constellation} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ConstellationItems({ contactId, pin, substantive }: { contactId: string } & ConstellationChoice) {
  const [pending, start] = useTransition();
  const onChart = pin === "in" || (pin === null && substantive);

  const choose = (next: Pin, success: string) =>
    start(async () => {
      // No `refresh`: the action revalidates this page, so its response already carries it.
      await runToastAction({
        run: () => setConstellationPin(contactId, next),
        success,
        failure: "Couldn’t change that — try again?",
        undo: () => () => setConstellationPin(contactId, pin),
      });
    });

  return (
    <>
      <DropdownMenuItem
        disabled={pending}
        onClick={() =>
          onChart ? choose("out", "Removed from your constellation") : choose("in", "Added to your constellation")
        }
      >
        <Orbit aria-hidden /> {onChart ? "Remove from constellation" : "Add to constellation"}
      </DropdownMenuItem>
      {/* Not the same as a choice that happens to agree with the rule today. */}
      {pin !== null && (
        <DropdownMenuItem
          disabled={pending}
          title="Shown once you have notes, a meeting, or a real exchange"
          onClick={() => choose(null, "Orbit decides again")}
        >
          <RotateCcw aria-hidden /> Let Orbit decide
        </DropdownMenuItem>
      )}
    </>
  );
}
