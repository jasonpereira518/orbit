import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { CardHead, DashCard, MoreLink } from "@/components/dashboard/section";
import { IntentLink } from "@/components/ui/intent-link";
import { PRESS, ROW_HOVER_INSET } from "@/lib/interaction";
import { longRelativeLabel } from "@/lib/relative-date";
import { cn } from "@/lib/utils";

export type RecentContact = {
  id: string;
  fullName: string;
  preferredName?: string | null;
  avatarUrl?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  lastInteractionAt: Date | string | null;
};

export function RecentCard({ contacts }: { contacts: RecentContact[] }) {
  return (
    <DashCard className="@container/recent">
      <CardHead title="Recently updated">
        <MoreLink href="/contacts?sort=recent">All contacts</MoreLink>
      </CardHead>
      <ul className="grid grid-cols-3 gap-x-1 gap-y-3 border-t border-border/70 pt-3 @3xl/recent:grid-cols-6">
        {contacts.map((c) => (
          <li key={c.id} className="min-w-0">
            <IntentLink
              href={`/contacts/${c.id}`}
              className={cn("flex h-full flex-col items-center gap-0.5 px-1 py-2 text-center", ROW_HOVER_INSET, PRESS)}
            >
              <ContactAvatar
                contactId={c.id}
                fullName={c.preferredName || c.fullName}
                profileImageUrl={c.avatarUrl}
                className="mb-1.5 size-12 sm:size-13"
              />
              <span className="line-clamp-2 text-sm font-medium">{c.preferredName || c.fullName}</span>
              <span className="type-meta text-balance">
                {whatChanged(c)} {longRelativeLabel(new Date(c.updatedAt))}
              </span>
            </IntentLink>
          </li>
        ))}
      </ul>
    </DashCard>
  );
}

/**
 * What a recent update was, as far as the row itself can tell. Orbit keeps no per-field edit
 * history, so this reads the timestamps the contact does carry: created and updated within a
 * minute of each other is a new contact; a last-interaction stamp that lands with the update is
 * a logged interaction; anything else is an edit to the details. It names the kind of change,
 * never a field it cannot know.
 */
function whatChanged(c: RecentContact): string {
  const updated = new Date(c.updatedAt).getTime();
  if (updated - new Date(c.createdAt).getTime() < 60_000) return "Added";
  if (c.lastInteractionAt && Math.abs(updated - new Date(c.lastInteractionAt).getTime()) < 120_000) return "Logged";
  return "Edited";
}
