"use client";

/**
 * The assistants that have signed in to Orbit, one row per OAuth client or API key (see
 * `lib/assistants/connections.ts`). Draws nothing while loading or when there are none, so the
 * page is as it was for someone who hasn't connected one.
 */
import { useCallback, useEffect, useState } from "react";
import { Bot } from "lucide-react";
import { getAssistantConnections } from "@/actions/assistants";
import { FeatureRow, LoadError } from "@/components/settings/account-page";
import { ChatGptMark, ClaudeMark } from "@/components/settings/provider-marks";
import { connectionName, connectionOrigin, connectionStatus } from "@/lib/assistants/connection-label";
import type { AssistantConnection } from "@/lib/assistants/connections";

const MARKS = { claude: ClaudeMark, chatgpt: ChatGptMark, other: Bot };

export function AssistantConnectionsList() {
  const [connections, setConnections] = useState<AssistantConnection[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    getAssistantConnections().then(
      (rows) => {
        setConnections(rows);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, []);
  useEffect(load, [load]);

  if (failed) return <LoadError what="connected assistants" onRetry={load} />;
  if (!connections?.length) return null;

  return (
    <section aria-labelledby="your-assistants">
      <h3 id="your-assistants" className="mb-2 text-sm font-medium text-ink">
        Your assistants
      </h3>
      <ul>
        {connections.map((connection) => {
          const Mark = MARKS[connection.client];
          return (
            <FeatureRow
              key={connection.credential}
              icon={<Mark className="size-4" />}
              title={connectionName(connection.client)}
              description={
                <>
                  {connectionStatus(connection)}
                  {/* A key's name is the person's own, and can be one long word. */}
                  <span className="block text-xs wrap-anywhere">{connectionOrigin(connection)}</span>
                </>
              }
              control={{ kind: "none" }}
              onAction={() => {}}
            />
          );
        })}
      </ul>
    </section>
  );
}
