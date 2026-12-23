import { ProfileSection } from "@/components/contacts/profile-section";

/**
 * "Fit with your goals" on the person page: how this person bears on the user's active goals,
 * as the brief judged it. Read from the brief on file, never worked out on open: a person
 * not judged yet says so, and the brief's Refresh is what checks them.
 */
export function ContactGoalFit({
  name,
  fits,
  judged,
}: {
  name: string;
  fits: { goalId: string; goalText: string; why: string }[];
  /** The brief has seen every active goal, so an empty `fits` means "nothing fits". */
  judged: boolean;
}) {
  return (
    <ProfileSection title="Fit with your goals">
      {fits.length > 0 ? (
        <ul className="max-w-prose space-y-4">
          {fits.map((f) => (
            <li key={f.goalId}>
              <p className="type-row">{f.goalText}</p>
              <p className="type-support mt-0.5">{f.why}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="type-support">
          {judged
            ? `Nothing about ${name} maps to your goals yet. That can change as you learn more.`
            : "Not checked against your goals yet. Refresh “Where things stand” to check."}
        </p>
      )}
    </ProfileSection>
  );
}
