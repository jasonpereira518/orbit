// The marketing sheet: utilities from these pages only, no Clerk theme (see site.css).
import "../site.css";
import { LandingMotionProvider } from "@/components/landing/landing-motion-provider";
import { VercelAnalytics } from "@/components/analytics/vercel-telemetry";

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <LandingMotionProvider>
      {children}
      <VercelAnalytics />
    </LandingMotionProvider>
  );
}
