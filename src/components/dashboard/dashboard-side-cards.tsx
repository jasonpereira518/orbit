/**
 * The dashboard's right column: your network at a glance (a small constellation and three
 * numbers) and your goals. Each opens its full page; nothing here is a to-do.
 */
import Link from "next/link";
import type { UserGoal } from "@/db/schema";
import { ConstellationPreviewCanvas } from "@/components/dashboard/constellation-preview-canvas";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { IntentLink } from "@/components/ui/intent-link";
import { buildPreviewSky } from "@/lib/graph/preview-sky";
import { STAGE_GROUND } from "@/lib/graph/stage-layers";
import { cn } from "@/lib/utils";

type PreviewContacts = Parameters<typeof buildPreviewSky>[0];

function CardHead({ title, href, label }: { title: string; href: string; label: string }) {
  return (
    <CardHeader className="flex flex-row items-center justify-between gap-2">
      <CardTitle as="h2" className="text-base">
        {title}
      </CardTitle>
      <Link href={href} className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>
        {label}
      </Link>
    </CardHeader>
  );
}

export function NetworkCard({
  contacts,
  userName,
  stats,
}: {
  contacts: PreviewContacts;
  userName: string;
  stats: { label: string; value: string; href: string }[];
}) {
  // Laid out here, on the server: the browser receives dot positions, not contact records.
  const sky = buildPreviewSky(contacts, userName);
  return (
    <Card className="min-w-0 border-border/70 shadow-none">
      <CardHead title="Your network" href="/graph" label="Open" />
      <CardContent className="space-y-4">
        {/* Pinned with `absolute inset-0` in a fixed-height stage: the canvas sizes itself from
            its box, and a percentage height has nothing to resolve against here. */}
        <div className={cn("relative h-32 overflow-hidden rounded-xl border border-white/10", STAGE_GROUND)}>
          <div className="absolute inset-0">
            {sky.count > 0 ? (
              <ConstellationPreviewCanvas
                sky={sky}
                href="/graph"
                label={`Your constellation: ${sky.count.toLocaleString()} ${
                  sky.count === 1 ? "person" : "people"
                }. Tap to open the full chart.`}
              />
            ) : (
              <Link href="/graph" className="flex h-full items-center justify-center text-sm text-white/50">
                Your sky is empty
              </Link>
            )}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {stats.map((s) => (
            <Link key={s.label} href={s.href} className="rounded-lg px-1 py-0.5 hover:bg-muted/50">
              <span className="block text-xs text-muted-foreground">{s.label}</span>
              <span className="block font-[family-name:var(--font-display)] text-xl text-ink tabular-nums">{s.value}</span>
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

const GOALS_SHOWN = 3;

export function GoalsCard({
  goals,
  people,
}: {
  goals: UserGoal[];
  people: { id: string; name: string }[];
}) {
  return (
    <Card className="min-w-0 border-border/70 shadow-none">
      <CardHead title="Goals" href="/settings" label={goals.length ? "Manage" : "Add a goal"} />
      <CardContent className="space-y-3 text-sm">
        {goals.length === 0 ? (
          <p className="text-muted-foreground">Add what you’re working toward, and Orbit points out who can help.</p>
        ) : (
          <ul className="space-y-1.5">
            {goals.slice(0, GOALS_SHOWN).map((g) => (
              <li key={g.id} className="break-words text-ink">
                {g.text}
              </li>
            ))}
            {goals.length > GOALS_SHOWN && (
              <li className="text-xs text-muted-foreground">+{goals.length - GOALS_SHOWN} more</li>
            )}
          </ul>
        )}
        {goals.length > 0 && people.length > 0 && (
          <p className="border-t border-border/60 pt-3 text-xs text-muted-foreground">
            Could help:{" "}
            {people.slice(0, 3).map((p, i) => (
              <span key={p.id}>
                {i > 0 && ", "}
                <IntentLink href={`/contacts/${p.id}`} className="font-medium text-ink underline underline-offset-2">
                  {p.name}
                </IntentLink>
              </span>
            ))}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
