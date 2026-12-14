import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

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
    <Card className="border-border/70 shadow-none">
      <CardHeader className="border-b border-border/50">
        <CardTitle as="h2">Fit with your goals</CardTitle>
      </CardHeader>
      <CardContent className="pt-4">
        {fits.length > 0 ? (
          <ul className="space-y-3">
            {fits.map((f) => (
              <li key={f.goalId}>
                <p className="text-xs font-medium text-primary">{f.goalText}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-foreground/90">{f.why}</p>
              </li>
            ))}
          </ul>
        ) : judged ? (
          <p className="text-sm text-muted-foreground">
            Nothing about {name} maps to your goals yet. That can change as you learn more.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Not checked against your goals yet. Refresh “Where things stand” to check.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
