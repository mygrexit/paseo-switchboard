import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Text } from "react-native";
import { useRpc, useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { seenSchedulesRpc } from "../shared/rpc";
import { settingsDefinition, type PushLanguage, type ScheduleEntry } from "../shared/settings";
import { threadTexts } from "./draft";
import { latest, SCHEDULE_LIST_UNREAD } from "./reads";
import { SettingsPage, usePage } from "./save";
import { StatusSection } from "./status-section";
import { Stage2Settings } from "./stage2-settings";

const ARCHIVE_NOTE =
  'Turn "Archive on finish" off for every schedule enabled here. Otherwise Paseo archives each run itself ' +
  "and Switchboard leaves it alone.";

const SCHEDULES_INFO =
  "Runs of these schedules whose first answer is `silent` are archived, with their workspace when no other " +
  "agent is in it. Every other run stays open and, with push on, sends you a push.";

const PUSH_INFO =
  "The push title is the run's project name; the body says how many new suggestions there are and of " +
  "which kind. It never shows text from the run's answer.";

const LANGUAGES: readonly { label: string; value: PushLanguage }[] = [
  { label: "English", value: "en" },
  { label: "Deutsch", value: "de" },
];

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

const threadsNote = (title: string) =>
  `The threads of the last 7 days, each of which opens its chat: open "${title}" at the foot of the sidebar or from ` +
  "the command center.";

const UNLISTED_NOTE = "Paseo does not list this schedule";

function Schedules() {
  const page = usePage();
  const { theme } = page;
  const textStyle = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  const schedules = page.values.schedules.filter((s) => s.scheduleId !== "");
  const enabled = new Set(schedules.map((s) => s.scheduleId));
  const seen = useSeenSchedules();
  // The page's one schedule-note read; notes read before stay while it is read again.
  const notesRead = page.reads.scheduleNotes;
  const unlisted = new Set(latest(notesRead)?.unlisted);
  const notesError =
    notesRead.state === "failed" ? notesRead.error : notesRead.state === "read" && !notesRead.value.listed ? SCHEDULE_LIST_UNREAD : null;
  const { refresh: refreshSeen } = seen;
  const { refresh: refreshReads } = page.reads;
  const refreshAll = useCallback(() => {
    refreshSeen();
    refreshReads();
  }, [refreshSeen, refreshReads]);
  const [draft, setDraft] = useState("");
  const [inputKey, setInputKey] = useState(0);

  const { save: saveValues } = page;
  const save = useCallback((next: ScheduleEntry[]) => saveValues((v) => ({ ...v, schedules: next })), [saveValues]);
  const setPush = useCallback(
    (scheduleId: string, push: boolean) =>
      void save(schedules.map((s) => (s.scheduleId === scheduleId ? { ...s, push } : s))),
    [save, schedules],
  );
  const setLanguage = useCallback(
    (pushLanguage: PushLanguage) => void saveValues((v) => ({ ...v, pushLanguage })),
    [saveValues],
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
              <Fragment key={s.scheduleId}>
                <SettingsSwitch
                  label={s.scheduleId}
                  hint="Push for report runs"
                  error={unlisted.has(s.scheduleId) ? UNLISTED_NOTE : null}
                  value={s.push}
                  disabled={page.saving}
                  onValueChange={(push) => setPush(s.scheduleId, push)}
                />
                <SettingsAction
                  label={s.scheduleId}
                  hint="Stop handling this schedule"
                  actionLabel="Remove"
                  disabled={page.saving}
                  onPress={() => remove(s.scheduleId)}
                />
              </Fragment>
            ))
          )}
          {schedules.length > 0 && notesError ? <SettingsRow label="Paseo's schedules" error={notesError} /> : null}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Push" info={PUSH_INFO}>
        <SettingsCard>
          <SettingsSelect
            label="Language of push texts"
            value={page.values.pushLanguage}
            options={LANGUAGES}
            disabled={page.saving}
            onValueChange={setLanguage}
          />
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
            disabled={page.saving}
          />
          <SettingsAction
            label="Enable this schedule"
            actionLabel="Add"
            disabled={page.saving || draft.trim() === ""}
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
              disabled={page.saving}
              onPress={() => enable(id)}
            />
          ))}
          <SettingsAction label="Look for schedule IDs again" actionLabel="Refresh" onPress={refreshAll} />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}

/**
 * Where the threads are, while stage 2 is on: the settings page cannot open their screen (GLOSSARY "Threads screen").
 */
function ThreadsNote() {
  const page = usePage();
  const { t } = useTranslation(threadTexts);
  if (!page.values.stage2Enabled) return null;
  const title = t("screen.title");
  return (
    <SettingsSection title="Threads">
      <SettingsCard>
        <SettingsRow label={title} hint={threadsNote(title)} />
      </SettingsCard>
    </SettingsSection>
  );
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const textStyle = useMemo(() => ({ color: theme.colors.foreground }), [theme]);
  if (settings.status === "loading") return <Loading />;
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
  return (
    <SettingsPage settings={settings} theme={theme}>
      <StatusSection />
      <Schedules />
      <Stage2Settings />
      <ThreadsNote />
    </SettingsPage>
  );
}
