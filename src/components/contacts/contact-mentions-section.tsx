import { IntentLink } from "@/components/ui/intent-link";
import { formatDay } from "@/lib/dates";
import { ProfileSection } from "@/components/contacts/profile-section";
import type { ContactMentionRow } from "@/lib/contact-mentions";

function formatDate(d: Date | string) {
  return formatDay(d);
}

export function ContactMentionsSection({
  mentionedIn,
  mentions,
}: {
  mentionedIn: ContactMentionRow[];
  mentions: ContactMentionRow[];
}) {
  if (mentionedIn.length === 0 && mentions.length === 0) return null;

  return (
    <ProfileSection title="Mentioned in">
      <div className="space-y-5">
        {mentionedIn.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium">
              In notes about others
            </h3>
            <ul className="space-y-2 text-sm text-muted-foreground">
              {mentionedIn.map((r) => (
                <li key={`${r.interactionId}-${r.otherContactId}`}>
                  {formatDate(r.interactionDate)} · in your notes about{" "}
                  <IntentLink
                    href={`/contacts/${r.otherContactId}`}
                    className="font-medium text-foreground underline-offset-4 hover:underline"
                  >
                    {r.otherContactName}
                  </IntentLink>{" "}
                  — {r.line}
                </li>
              ))}
            </ul>
          </div>
        )}
        {mentions.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium">
              People named in these notes
            </h3>
            <ul className="space-y-2 text-sm text-muted-foreground">
              {mentions.map((r) => (
                <li key={`${r.interactionId}-${r.otherContactId}`}>
                  <IntentLink
                    href={`/contacts/${r.otherContactId}`}
                    className="font-medium text-foreground underline-offset-4 hover:underline"
                  >
                    {r.otherContactName}
                  </IntentLink>{" "}
                  · “{r.mentionText}” · {formatDate(r.interactionDate)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </ProfileSection>
  );
}
