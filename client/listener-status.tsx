import { SettingsAction, SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";
import { latest } from "./reads";
import { usePage } from "./save";

/**
 * The listener's one line from the server, or an error row (never a guessed status), with Refresh. The
 * page's one listener read, which the Status section shows too; Refresh reads every status again.
 */
export function ListenerStatus() {
  const { reads } = usePage();
  const listener = reads.listener;
  return (
    <SettingsCard>
      {listener.state === "failed" ? (
        <SettingsRow label="Listener" error={listener.error} />
      ) : (
        <SettingsRow label="Listener" hint={latest(listener)?.text ?? "…"} />
      )}
      <SettingsAction label="Read every status again" actionLabel="Refresh" onPress={reads.refresh} />
    </SettingsCard>
  );
}
