import Link from "next/link";
import { AuthSky, AuthSolarSystem } from "@/components/auth/auth-scenery";
import { OrbitLogo } from "@/components/orbit-logo";

/**
 * The night sky around sign-in and sign-up (docs/brand.md, "First impressions"). It lives in
 * the layout so the stars and planets keep moving while the pages and Clerk's own steps
 * change inside it. A page in this group draws only its own card.
 *
 * Always dark: `forcedThemeFor` in src/lib/forced-theme.ts.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="landing-root relative min-h-dvh overflow-x-clip bg-night-sky text-night-ink">
      <AuthSky />
      <header className="absolute inset-x-0 top-0 z-20 mx-auto w-full max-w-[77rem] px-5 py-5 lg:px-10">
        <Link
          href="/"
          aria-label="Orbit home"
          className="inline-flex items-center gap-2.5 transition-opacity hover:opacity-80"
        >
          <OrbitLogo size="sm" />
          <span className="font-heading text-[17px] tracking-tight">Orbit</span>
        </Link>
      </header>
      {/* The landing hero's columns, mirrored: the planets cross to the left as the form takes
          their place (src/lib/sky-handoff.ts). The form stays first for the keyboard. */}
      <main
        id="main-content"
        className="group/auth relative z-10 mx-auto grid min-h-dvh w-full max-w-[77rem] items-center gap-12 px-5 py-19 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:px-10"
      >
        {/* While planets glide out from behind it, the form fades in; typing works throughout. */}
        <div className="relative z-10 flex min-w-0 justify-center group-has-[[data-gliding]]/auth:animate-[landing-fade_500ms_ease-in-out_both] lg:justify-end">
          {children}
        </div>
        <AuthSolarSystem />
      </main>
    </div>
  );
}
