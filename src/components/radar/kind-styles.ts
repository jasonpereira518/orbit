import type { LucideIcon } from "lucide-react";
import {
  Briefcase,
  CalendarClock,
  CalendarHeart,
  History,
  MessageSquareQuote,
  Reply,
  Route,
  Send,
  Share2,
  TrendingUp,
  Users,
} from "lucide-react";
import type { RecommendationKind } from "@/lib/radar/types";

/** The kind chip's colours, one hue per kind, in the dashboard's pill style. */
export const KIND_STYLES: Record<RecommendationKind, string> = {
  prep: "bg-sky-500/15 text-sky-800 dark:text-sky-200",
  heads_up: "bg-fuchsia-500/15 text-fuchsia-800 dark:text-fuchsia-200",
  follow_up: "bg-violet-500/15 text-violet-800 dark:text-violet-200",
  warm_path: "bg-info/15 text-info",
  event_leverage: "bg-gold/15 text-gold-ink",
  opportunity: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-200",
  reach_out: "bg-orange-500/15 text-orange-800 dark:text-orange-200",
  reconnect: "bg-amber-500/15 text-amber-800 dark:text-amber-200",
  introduce: "bg-teal-500/15 text-teal-800 dark:text-teal-200",
  ask: "bg-indigo-500/15 text-indigo-800 dark:text-indigo-200",
  share: "bg-rose-500/15 text-rose-800 dark:text-rose-200",
};

/** Crisp icon paired with each recommendation kind pill. */
export const KIND_ICONS: Record<RecommendationKind, LucideIcon> = {
  prep: CalendarClock,
  heads_up: TrendingUp,
  follow_up: Reply,
  warm_path: Route,
  event_leverage: CalendarHeart,
  opportunity: Briefcase,
  reach_out: Send,
  reconnect: History,
  introduce: Users,
  ask: MessageSquareQuote,
  share: Share2,
};
