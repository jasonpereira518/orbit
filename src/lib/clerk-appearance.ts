/**
 * Orbit branding layered on Clerk's `shadcn` theme.
 *
 * Do not hardcode light-mode colors here — the shadcn theme maps Clerk
 * variables to Orbit CSS tokens (`--card`, `--primary`, etc.) which already
 * flip with the `.dark` class from next-themes.
 */
export const clerkAppearance = {
  variables: {
    borderRadius: "0.625rem",
    fontFamily:
      'var(--font-sans), "Outfit", ui-sans-serif, system-ui, sans-serif',
    fontFamilyButtons:
      'var(--font-sans), "Outfit", ui-sans-serif, system-ui, sans-serif',
  },
  elements: {
    card: "shadow-none border border-border",
    headerTitle: "font-[family-name:var(--font-display)] text-primary",
    headerSubtitle: "text-muted-foreground",
    formButtonPrimary:
      "bg-primary text-primary-foreground hover:bg-primary/90 text-sm font-medium",
    footerActionLink: "text-primary hover:text-primary/80",
  },
};

/**
 * The same form on the night sky, for sign-in and sign-up only (always dark, see
 * `forcedThemeFor`). Clerk's dark field left the hint at 1.8:1 and typed text at 3.9:1.
 *
 * Style objects, not utility classes: Clerk's own rules sit outside any CSS layer, so they
 * beat every Tailwind class.
 */
export const clerkAuthAppearance = {
  ...clerkAppearance,
  // Clerk's default follows the computer's setting, not the page: a white box on a dark form.
  captcha: { theme: "dark" as const },
  elements: {
    ...clerkAppearance.elements,
    formFieldInput: {
      backgroundColor: "var(--muted)",
      "&::placeholder": { color: "var(--muted-foreground)" },
      // At rest only: Clerk's focus ring and its red, amber and green edges must still win.
      "&:not(:focus):not([data-feedback='error']):not([data-feedback='warning']):not([data-feedback='success'])": {
        boxShadow: "0 0 0 1px var(--input)",
      },
    },
    // Background only: Clerk marks the active and the wrong code boxes with their edge.
    otpCodeFieldInput: { backgroundColor: "var(--muted)" },
  },
};
