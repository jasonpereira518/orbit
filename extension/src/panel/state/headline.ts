/**
 * The one large line at the top: the most important thing about what is on screen.
 *
 * It names the person by first name, because the band's copy of their name can
 * be cut short and a name is never only there.
 */
import type { ContactSnapshot } from "@contract";
import { firstName, relativeTime } from "@/lib/format";
import type { Route } from "./route";

export const SIGN_IN = "Sign in to use Orbit here";
/** Someone is signed in, and the server turned them away. */
export const REFUSED = "Orbit didn't accept your sign-in";
/** No network, no answer, or no pass from Clerk to ask with: the panel can't tell which. */
export const UNREACHED = "Orbit can't be reached";
/** It answered, but not about this page. */
export const UNCHECKED = "Orbit couldn't check this page";

/** Pages someone goes on to there are read too, with no new click. */
export const WHEN_IT_READS = "Orbit reads a site once you click the icon there, or switch it on in Settings.";

/** What to call someone Orbit knows. */
export const calledName = (contact: ContactSnapshot) => contact.preferredName || firstName(contact.fullName);

function aboutKnown(contact: ContactSnapshot): string {
  const name = calledName(contact);
  if (contact.isFollowUpOverdue) {
    const due = relativeTime(contact.nextFollowUpAt);
    return `You were due to follow up with ${name}${due ? ` ${due}` : ""}`;
  }
  const spoke = relativeTime(contact.lastInteractionAt);
  return spoke ? `You last spoke with ${name} ${spoke}` : `You haven't spoken with ${name} yet`;
}

/** Null while loading, and on Home, which writes its own. */
export function headlineFor({
  route,
  contact,
  pageName,
  offline,
}: {
  route: Route;
  contact: ContactSnapshot | null;
  pageName: string | null;
  offline: boolean;
}): string | null {
  switch (route.name) {
    case "loading":
    case "home":
      return null;
    case "known":
      return contact && aboutKnown(contact);
    case "new": {
      const name = firstName(pageName ?? "");
      return `${name ? `${name} is` : "Someone"} new to your orbit`;
    }
    case "ambiguous":
      return "Is this someone you know?";
    case "roster":
      return "Who's on the guest list";
    case "connections":
      return "Your connections";
    case "scan":
      return "Who do you know here?";
    case "signed-out":
      return SIGN_IN;
    case "error":
      return offline ? UNREACHED : UNCHECKED;
  }
}

/** `total` is null when there are no reminders to speak of: the plan has none. */
export function homeHeadline({ total, failed }: { total: number | null; failed: boolean }): string {
  if (failed) return "Couldn't load your reminders";
  if (total === null) return "Find anyone in your orbit";
  if (total === 0) return "Nothing due today";
  return `${total} ${total === 1 ? "thing" : "things"} due today`;
}
