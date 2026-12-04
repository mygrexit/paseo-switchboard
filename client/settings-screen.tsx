import { useCallback, useEffect, useMemo, useState } from "react";
import { Text } from "react-native";
import { useRpc, useSettings, type PluginSurfaceProps, type SettingsState } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { seenSchedulesRpc } from "../shared/rpc";
import { settingsDefinition, type ScheduleEntry } from "../shared/settings";

type Ready = Extract<SettingsState<typeof settingsDefinition.schema>, { status: "ready" }>;

const ARCHIVE_NOTE =
  'Turn "Archive on finish" off for every schedule enabled here. Otherwise Paseo archives each run itself ' +
  "and Switchboard leaves it alone.";

const SCHEDULES_INFO =
  "Runs of these schedules whose first answer is `silent` are archived, with their workspace when no other " +
  "agent is in it. Every other run stays open.";

/** The schedule IDs on visible run agents, or an error text. */
function useSeenSchedules(): { ids: string[]; error: string | null; refresh(): void } {
  const fetchSeen = useRpc(seenSchedulesRpc);
  const [ids, setIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchSeen({}).then(
      (result) => {
        if (!current) return;
        setIds(result.scheduleIds);
        setError(null);
      },
      (e: unknown) => {
        if (current) setError(e instanceof Error ? e.message : "The schedule IDs could not be read");
      },
    );
    return () => {
      current = false;
    };
  }, [fetchSeen, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { ids, error, refresh };
}

function Schedules({ settings, theme }: { settings: Ready; theme: PluginSurfaceProps["theme"] }) {
  const textStyle = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  const schedules = settings.values.schedules.filter((s) => s.scheduleId !== "");
  const enabled = new Set(schedules.map((s) => s.scheduleId));
  const seen = useSeenSchedules();
  const [draft, setDraft] = useState("");
  const [inputKey, setInputKey] = useState(0);

  const save = useCallback(
    async (next: ScheduleEntry[]) => {
      if (!(await settings.save({ ...settings.values, schedules: next }, settings.revision))) await settings.reload();
    },
    [settings],
  );
  const enable = useCallback(
    (scheduleId: string) => {
      const id = scheduleId.trim();
      if (id === "" || enabled.has(id)) return;
      void save([...schedules, { scheduleId: id, push: true }]);
    },
    [enabled, save, schedules],
  );
  const remove = useCallback(
    (scheduleId: string) => void save(schedules.filter((s) => s.scheduleId !== scheduleId)),
    [save, schedules],
  );
  const addDraft = useCallback(() => {
    enable(draft);
    setDraft("");
    setInputKey((k) => k + 1);
  }, [draft, enable]);

  const suggestions = seen.ids.filter((id) => !enabled.has(id));

  return (
    <>
      <SettingsSection title="Enabled schedules" info={SCHEDULES_INFO}>
        <SettingsCard>
          <SettingsRow label="Archive on finish">
            <Text style={textStyle}>{ARCHIVE_NOTE}</Text>
          </SettingsRow>
          {schedules.length === 0 ? (
            <SettingsRow label="No schedule enabled" hint="Add a schedule ID below." />
          ) : (
            schedules.map((s) => (
              <SettingsAction
                key={s.scheduleId}
                label={s.scheduleId}
                actionLabel="Remove"
                disabled={settings.saving}
                onPress={() => remove(s.scheduleId)}
              />
            ))
          )}
          {settings.saveError ? <SettingsRow label="Not saved" error={settings.saveError} /> : null}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Add a schedule">
        <SettingsCard>
          <SettingsInput
            key={inputKey}
            label="Schedule ID"
            hint="As shown by `paseo schedule ls`."
            placeholder="Schedule ID"
            onChangeText={setDraft}
            disabled={settings.saving}
          />
          <SettingsAction
            label="Enable this schedule"
            actionLabel="Add"
            disabled={settings.saving || draft.trim() === ""}
            onPress={addDraft}
          />
        </SettingsCard>
        <SettingsCard>
          {seen.error ? <SettingsRow label="Seen on run agents" error={seen.error} /> : null}
          {!seen.error && suggestions.length === 0 ? (
            <SettingsRow label="Seen on run agents" hint="No other schedule IDs on visible run agents." />
          ) : null}
          {suggestions.map((id) => (
            <SettingsAction
              key={id}
              label={id}
              hint="Seen on a visible run agent"
              actionLabel="Enable"
              disabled={settings.saving}
              onPress={() => enable(id)}
            />
          ))}
          <SettingsAction label="Look for schedule IDs again" actionLabel="Refresh" onPress={seen.refresh} />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const textStyle = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  if (settings.status === "loading") return <Text style={textStyle}>Loading settings…</Text>;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="Switchboard">
        <Text style={textStyle}>{settings.error}</Text>
        <SettingsAction label="Try again" actionLabel="Reload" onPress={settings.reload} />
        {settings.status === "invalid" ? (
          <SettingsAction label="Restore default settings" actionLabel="Reset" onPress={settings.reset} />
        ) : null}
      </SettingsSection>
    );
  }
  return <Schedules settings={settings} theme={theme} />;
}
