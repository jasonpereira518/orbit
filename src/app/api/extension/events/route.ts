import type { RecentEventsResponse } from "@/lib/extension/contract";
import { extensionRoute, preflight, SERVER_ERROR_WORDS } from "@/lib/extension/http";
import { recentEventsForExtension } from "@/lib/extension/log-connections";

export const dynamic = "force-dynamic";

/** The events the user could have just been at, for the Connections page's event picker. */
export const GET = extensionRoute<undefined, RecentEventsResponse>({
  shown: SERVER_ERROR_WORDS,
  handler: ({ userId }) => recentEventsForExtension(userId),
});

export const OPTIONS = preflight;
