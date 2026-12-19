"use client";

import Link from "next/link";
import { useClerk, useUser } from "@clerk/nextjs";
import { CreditCard, LogOut, UserRound } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { clerkAppearance } from "@/lib/clerk-appearance";
import { PLAN_LABELS } from "@/lib/plans/plan-config";
import type { Plan } from "@/lib/plan-limits";
import { cn } from "@/lib/utils";

// The avatar sits 2px inside the row, so on the icon rail (a 36px slot) it lands centred and
// the two lines beside it are squeezed to nothing and clipped.
const ROW = "flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-xl p-0.5";

/** The photo and the two lines beside it. The lines fade out when the sidebar is its icon rail. */
function AccountFace({
  name,
  detail,
  imageUrl,
}: {
  name: string;
  detail: string;
  imageUrl?: string;
}) {
  return (
    <>
      <Avatar>
        {imageUrl && <AvatarImage src={imageUrl} alt="" />}
        <AvatarFallback>{name.trim().charAt(0).toUpperCase() || "?"}</AvatarFallback>
      </Avatar>
      <span className="min-w-0 flex-1 text-left opacity-0 transition-opacity duration-base sidebar-open:opacity-100">
        <span className="block truncate text-[0.8125rem] font-medium leading-tight text-foreground">{name}</span>
        <span className="block truncate text-2xs leading-tight text-muted-foreground">{detail}</span>
      </span>
    </>
  );
}

/**
 * The signed-in person at the foot of the sidebar: photo, name and plan, and the account menu
 * behind them. Reads Clerk, so `AppSidebar` renders it only when Clerk is on.
 */
export function SidebarAccount({ plan }: { plan: Plan }) {
  const { user } = useUser();
  const clerk = useClerk();
  const name = user?.fullName || user?.primaryEmailAddress?.emailAddress || "Account";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title={name}
        className={cn(
          ROW,
          "outline-none transition-colors hover:bg-black/[0.04] focus-visible:ring-3 focus-visible:ring-ring/50 dark:hover:bg-white/[0.06]"
        )}
      >
        <AccountFace name={name} detail={PLAN_LABELS[plan]} imageUrl={user?.imageUrl} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuItem onClick={() => clerk.openUserProfile({ appearance: clerkAppearance })}>
          <UserRound />
          Manage account
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/settings#settings-plan" />}>
          <CreditCard />
          Plan and usage
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void clerk.signOut()}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The same row with no session behind it: demo mode, or Clerk configured but signed out. */
export function SidebarAccountPlaceholder({ name, detail }: { name: string; detail: string }) {
  return (
    <div className={ROW}>
      <AccountFace name={name} detail={detail} />
    </div>
  );
}
