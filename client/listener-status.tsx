import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";
import { listenerStatusRpc } from "../shared/rpc";

const UNREAD = "The listener status could not be read";

/**
 * The stage-2 listener as the plugin last applied the settings: one line from the server, or an error
 * row when it could not be read (never a guessed status). Read on open, after each saved revision
 * (the apply may still be under way then) and on Refresh.
 */
export function ListenerStatus({ revision }: { revision: string }) {
  const fetchStatus = useRpc(listenerStatusRpc);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchStatus({}).then(
      (result) => {
        if (!current) return;
        setText(result.text);
        setError(null);
      },
      () => {
        if (!current) return;
        setText(null);
        setError(UNREAD);
      },
    );
    return () => {
      current = false;
    };
  }, [fetchStatus, revision, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);

  return (
    <SettingsCard>
      {error ? <SettingsRow label="Listener" error={error} /> : <SettingsRow label="Listener" hint={text ?? "…"} />}
      <SettingsAction label="Read the listener status again" actionLabel="Refresh" onPress={refresh} />
    </SettingsCard>
  );
}
