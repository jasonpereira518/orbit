"use server";

import { requireUserForSurface } from "@/lib/plan-guards";
import { strategyEnabled } from "@/lib/strategy";
import { strategyContext, decideProject } from "@/lib/strategy-store";

export async function listStrategyProjects() {
  const userId = await requireUserForSurface("page.chat");
  if (!strategyEnabled(userId)) return [];
  return (await strategyContext(userId)).filter(p => p.decision !== "forgotten");
}

export async function reviewStrategyProject(id: string, decision: string, detail: string) {
  const userId = await requireUserForSurface("page.chat");
  if (!strategyEnabled(userId)) throw Error("Strategy unavailable");
  await decideProject(userId, id, decision, detail);
  return listStrategyProjects();
}
