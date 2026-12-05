import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { listenerStatusRpc } from "../shared/rpc";

type ListenerStatusResult = z.output<typeof listenerStatusRpc.output>;

const UNREAD = "The listener status could not be read";

export interface Listener {
  /** The status read last; null before the first read and after a failed one. */
  status: ListenerStatusResult | null;
  error: string | null;
  refresh(): void;
}

/**
 * The stage-2 listener as the plugin last applied the settings, or an error text when it could not be
 * read (never a guessed status). Read on open, after each saved revision (the apply may still be under
 * way then) and on refresh.
 */
export function useListener(revision: string): Listener {
  const fetchStatus = useRpc(listenerStatusRpc);
  const [status, setStatus] = useState<ListenerStatusResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchStatus({}).then(
      (result) => {
        if (!current) return;
        setStatus(result);
        setError(null);
      },
      () => {
        if (!current) return;
        setStatus(null);
        setError(UNREAD);
      },
    );
    return () => {
      current = false;
    };
  }, [fetchStatus, revision, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { status, error, refresh };
}

/** The listener's one line from the server, or an error row, with Refresh. */
export function ListenerStatus({ listener }: { listener: Listener }) {
  return (
    <SettingsCard>
      {listener.error ? (
        <SettingsRow label="Listener" error={listener.error} />
      ) : (
        <SettingsRow label="Listener" hint={listener.status?.text ?? "…"} />
      )}
      <SettingsAction label="Read the listener status again" actionLabel="Refresh" onPress={listener.refresh} />
    </SettingsCard>
  );
}
