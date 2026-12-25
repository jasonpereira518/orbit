import { IntentLink } from "@/components/ui/intent-link";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { ContactAvatarPreview } from "@/components/contacts/contact-preview-card";
import { ContactName } from "@/components/contacts/contact-name";
import { openNameGuess } from "@/lib/contact-name-guess";
import { ContactRelatedReachOut } from "@/components/contacts/contact-related-reach-out";
import { ProfileSection } from "@/components/contacts/profile-section";
import { ROW_HOVER_INSET } from "@/lib/interaction";
import type { RelatedContact } from "@/lib/related-contacts";
import { cn } from "@/lib/utils";

/** The people nearest to someone in your network: who could introduce you, or knows them too. */
export function ContactRelatedPeople({
  people,
  subjectName,
}: {
  people: RelatedContact[];
  subjectName: string;
}) {
  if (people.length === 0) return null;

  return (
    <ProfileSection side title="Close to">
      <ul className="-mx-2 -my-1">
        {people.map((person) => {
          const display = person.preferredName?.trim() || person.fullName;
          const role = [person.title, person.company].filter(Boolean).join(" at ");
          return (
            <li key={person.id} className="group/person flex items-center gap-1">
              <ContactAvatarPreview
                className="min-w-0 flex-1"
                contact={{
                  id: person.id,
                  fullName: person.fullName,
                  firstName: person.firstName,
                  preferredName: person.preferredName,
                  title: person.title,
                  company: person.company,
                  school: person.school,
                  location: person.location,
                  linkedinUrl: person.linkedinUrl,
                  profileImageUrl: person.profileImageUrl,
                  summary: person.aiSummary,
                  detail: person.reasonLabel,
                  nameGuess: openNameGuess(person),
                }}
              >
                <ContactName contactId={person.id} name={display} guess={openNameGuess(person)} className="flex min-w-0 flex-1 items-start">
                  <IntentLink
                    href={`/contacts/${person.id}`}
                    title={[role, person.reasonLabel].filter(Boolean).join(". ")}
                    className={cn("flex min-w-0 flex-1 items-center gap-3 px-2 py-1.5", ROW_HOVER_INSET)}
                  >
                    <ContactAvatar
                      contactId={person.id}
                      firstName={person.firstName}
                      fullName={person.fullName}
                      profileImageUrl={person.profileImageUrl}
                      size="default"
                      className="size-8"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.9375rem]/5.5 font-medium">{display}</span>
                      {/* On hover it is in the person's card; a touch screen has no hover. */}
                      <span className="type-meta hidden truncate pointer-coarse:block">{person.reasonLabel}</span>
                    </span>
                  </IntentLink>
                </ContactName>
              </ContactAvatarPreview>
              <ContactRelatedReachOut
                contactId={person.id}
                contactName={display}
                subjectName={subjectName}
                email={person.email}
                linkedinUrl={person.linkedinUrl}
                phone={person.phone}
              />
            </li>
          );
        })}
      </ul>
    </ProfileSection>
  );
}
