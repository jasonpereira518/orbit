import { PlanetMarkSprite } from "@/components/brand/planet-mark-sprite";

/**
 * Onboarding's motif: the rendered gas giant with its gold ring, the moon doing one lap in 5s.
 * Not the app logo (`OrbitLogo`), which stays everywhere outside onboarding; `OrbitMark` is
 * chat's. 28px and under use the small render, drawn bolder so it still reads.
 *
 * The lap is a CSS animation, so the repo's one global reduced-motion clamp stops it, and the
 * moon rests front-right. Decorative: always next to the word "Orbit" or a heading.
 */
export function OnboardingMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <PlanetMarkSprite
      variant={size <= 28 ? "sm" : "lg"}
      lapSeconds={5}
      className={className}
      style={{ width: size, height: size }}
    />
  );
}
