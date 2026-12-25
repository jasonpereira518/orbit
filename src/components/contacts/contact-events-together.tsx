/**
 * The events this person and the user were both at.
 *
 * The other half of "people you keep seeing", seen from the person rather than the room. It
 * answers the question you actually have when you open somebody's page before a meeting —
 * where do I know them from — and it works before anybody has been connected to anything,
 * because a roster row resolves to a contact through `contact_identities`.
 *
 * `spokeTo` is shown because the difference matters: "we were both at three events" and "we
 * have actually spoken at three events" are different relationships.
 */
import { format } from "date-fns";
import Link from "next/link";
import { PROFILE_ROWS, ProfileSection } from "@/components/contacts/profile-section";
import type { EventTogether } from "@/lib/events/people-store";

export function ContactEventsTogether({
  events,
  name,
}: {
  events: EventTogether[];
  name: string;
}) {
  if (events.length === 0) return null;

  return (
    <ProfileSection title={`Events with ${name}`}>
      <ul className={PROFILE_ROWS}>
        {events.map((event) => (
          <li key={event.eventId} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-3.5">
            <Link href={`/events/${event.eventId}`} className="type-row min-w-0 underline-offset-4 hover:underline">
              {event.title}
            </Link>
            <span className="type-support">
              {event.startsAt ? format(event.startsAt, "MMM yyyy") : "Date not set"}
              {/* The distinction worth keeping: in the same room, or actually met. */}
              {event.spokeTo ? " · You spoke" : ""}
            </span>
          </li>
        ))}
      </ul>
    </ProfileSection>
  );
}
