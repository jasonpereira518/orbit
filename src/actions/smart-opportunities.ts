"use server";

/**
 * Server actions for Smart Opportunities: cross-network synthesis
 * drawing together notes & ideas from different people with user goals & progress.
 */
import { revalidatePath } from "next/cache";
import { type SmartOpportunity, type SmartOpportunityStatus } from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import {
  listSmartOpportunitiesForUser,
  synthesizeAndPersistSmartOpportunities,
  updateSmartOpportunityStatusForUser,
} from "@/lib/smart-opportunities-engine";
import { z } from "zod";
import { parseInput } from "@/lib/action";
import { UserFacingError, asActionResult } from "@/lib/errors";

const listSmartOpportunitiesSchema = z
  .object({
    status: z.enum(["open", "in_progress", "accepted", "dismissed"]).optional(),
    goalId: z.string().uuid().optional(),
    contactId: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .optional();

const generateSmartOpportunitiesSchema = z
  .object({
    preferAi: z.boolean().optional(),
  })
  .optional();

function revalidateOpportunityPaths() {
  revalidatePath("/dashboard");
  revalidatePath("/contacts");
}

export async function listSmartOpportunities(options?: {
  status?: SmartOpportunityStatus;
  goalId?: string;
  contactId?: string;
  limit?: number;
}): Promise<SmartOpportunity[]> {
  const parsed = parseInput(listSmartOpportunitiesSchema, options, "smart-opportunities.list");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const userId = await requireUserId();
  return listSmartOpportunitiesForUser(userId, parsed.value);
}

export async function generateSmartOpportunitiesAction(options?: { preferAi?: boolean }) {
  return asActionResult(async () => {
    const parsed = parseInput(generateSmartOpportunitiesSchema, options, "smart-opportunities.generate");
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    const userId = await requireUserId();
    const result = await synthesizeAndPersistSmartOpportunities(userId, parsed.value);
    revalidateOpportunityPaths();
    return result;
  });
}

export async function setSmartOpportunityStatus(
  id: string,
  status: SmartOpportunityStatus
) {
  return asActionResult(async () => {
    const userId = await requireUserId();
    const updated = await updateSmartOpportunityStatusForUser(userId, id, status);
    revalidateOpportunityPaths();
    return updated;
  });
}

export async function dismissSmartOpportunity(id: string) {
  return setSmartOpportunityStatus(id, "dismissed");
}

export async function acceptSmartOpportunity(id: string) {
  return setSmartOpportunityStatus(id, "accepted");
}

export async function listSmartOpportunitiesForContact(contactId: string): Promise<SmartOpportunity[]> {
  const userId = await requireUserId();
  return listSmartOpportunitiesForUser(userId, { contactId });
}
