import { cn } from "@/lib/utils";

/**
 * The drawn check (`.t-success-check` in theme.css): fade, rotate, blur and a bob while the
 * stroke draws itself. It plays once, on mount, so render it when the success happens.
 * Decorative: announce the success in text alongside it. Its own reduced-motion rule shows
 * the finished check.
 *
 * The colour is inline because `.t-success-check` is unlayered CSS and sets its own (the
 * feedback button's pale green), which a Tailwind text utility could not override.
 */
export function SuccessCheck({
  className,
  color = "var(--primary)",
  delayMs = 0,
}: {
  className?: string;
  /** Any CSS colour; `var(--primary-foreground)` on a filled primary badge. */
  color?: string;
  /** Holds the whole check (it stays hidden meanwhile) so it can land after another beat. */
  delayMs?: number;
}) {
  return (
    <span
      aria-hidden
      data-state="in"
      className={cn("t-success-check size-4 shrink-0", className)}
      style={
        {
          color,
          animationDelay: `${delayMs}ms`,
          "--check-path-delay": `${delayMs + 80}ms`,
        } as React.CSSProperties
      }
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="size-full"
      >
        <path d="M20 6 9 17l-5-5" />
      </svg>
    </span>
  );
}
