import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { threadsRpc, type ThreadRow } from "../shared/rpc";
import { threadHint, threadLabel, threadPill } from "./draft";
import { usePage } from "./save";
import { StatusPill } from "./visuals";

const THREADS_INFO =
  "Every thread of the last 7 days, newest first, read when the page opens and on Refresh. A thread is the " +
  "agent Switchboard opened for one message; it never shows the message or a reply.";

/** The threads of the last 7 days, or an error text. */
function useThreads(): { rows: ThreadRow[]; read: boolean; error: string | null; refresh(): void } {
  const fetchThreads = useRpc(threadsRpc);
  const [rows, setRows] = useState<ThreadRow[]>([]);
  const [read, setRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchThreads({}).then(
      (result) => {
        if (!current) return;
        setRows(result.threads);
        setRead(true);
        setError(null);
      },
      (e: unknown) => {
        if (!current) return;
        setRows([]);
        setError(e instanceof Error ? e.message : "The threads could not be read");
      },
    );
    return () => {
      current = false;
    };
  }, [fetchThreads, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { rows, read, error, refresh };
}

/** The thread overview, while stage 2 is on: one row per thread. */
export function ThreadsSection() {
  const page = usePage();
  if (!page.values.stage2Enabled) return null;
  return <Threads />;
}

function Threads() {
  const { theme } = usePage();
  const threads = useThreads();
  const now = new Date();
  return (
    <SettingsSection title="Threads" info={THREADS_INFO}>
      <SettingsCard>
        {threads.error ? <SettingsRow label="Threads not read" error={threads.error} /> : null}
        {!threads.error && threads.read && threads.rows.length === 0 ? (
          <SettingsRow label="No threads in the last 7 days" />
        ) : null}
        {threads.rows.map((row) => {
          const pill = threadPill(row.state);
          return (
            <SettingsRow key={row.agentId} label={threadLabel(row)} hint={threadHint(row, now)}>
              <StatusPill tone={pill.tone} label={pill.label} theme={theme} />
            </SettingsRow>
          );
        })}
        <SettingsAction label="Read the threads again" actionLabel="Refresh" onPress={threads.refresh} />
      </SettingsCard>
    </SettingsSection>
  );
}
