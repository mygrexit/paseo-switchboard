import { useCallback, useMemo } from "react";
import { Text } from "react-native";
import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  copyText,
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { settingsDefinition, type PushLanguage, type ScheduleEntry } from "../shared/settings";
import {
  CONFIRM_FACTS,
  THREAD_FACTS,
  confirmSilent,
  pageTexts,
  pushChange,
  pushOn,
  scheduleDoubt,
  scheduleTexts,
  scheduleView,
  switchSchedule,
  threadTexts,
  unlistedIds,
} from "./draft";
import type { ScheduleListRow } from "../shared/rpc";
import { latest } from "./reads";
import { SettingsPage, usePage } from "./save";
import { StatusSection } from "./status-section";
import { Stage2Settings } from "./stage2-settings";
import { Example, Notice, Prose } from "./visuals";

const LANGUAGES: readonly { label: string; value: PushLanguage }[] = [
  { label: "English", value: "en" },
  { label: "Deutsch", value: "de" },
];

/** The device's time zone: a schedule's times name their zone unless it is this one. */
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The schedule list (GLOSSARY "Schedule list"): every schedule Paseo lists in plain words, an owner's (or an agent
 * schedule enabled here) with its switches, and the enabled IDs Paseo does not list with Remove. It shows the page's
 * one schedule read, the one before while it is read again.
 */
function Schedules() {
  const page = usePage();
  const { t } = useTranslation(scheduleTexts);
  const { t: say } = useTranslation(pageTexts);
  const toast = useToast();
  const example = t("section.silentExample");
  const copied = t("section.copied");
  const copyExample = useCallback(() => {
    copyText(example).then(
      () => toast.show(copied),
      () => toast.error(t("section.notCopied")),
    );
  }, [example, copied, toast, t]);
  const schedules = page.values.schedules.filter((s) => s.scheduleId.trim() !== "");
  const read = page.reads.schedules;
  const list = latest(read);
  const rows = list?.listed === true ? list.schedules : null;
  const listError = read.state === "failed" ? read.error : list?.listed === false ? t("section.unread") : null;
  const unlisted = unlistedIds(schedules.map((s) => s.scheduleId), rows ?? []);
  const now = new Date();
  const zone = deviceZone();

  const { save: saveValues } = page;
  const save = useCallback(
    (change: (current: ScheduleEntry[]) => ScheduleEntry[]) => saveValues((v) => ({ ...v, schedules: change(v.schedules) })),
    [saveValues],
  );
  const setEnabled = useCallback(
    (scheduleId: string, on: boolean) => void saveValues((v) => switchSchedule(v, scheduleId, on)),
    [saveValues],
  );
  const confirm = useCallback(
    (row: ScheduleListRow) => void saveValues((v) => confirmSilent(v, row, rows ?? [])),
    [saveValues, rows],
  );
  const setPush = useCallback(
    (row: { id: string; agent: boolean }, push: boolean) => void save((current) => pushChange(current, row, push)),
    [save],
  );
  const setLanguage = useCallback((pushLanguage: PushLanguage) => void saveValues((v) => ({ ...v, pushLanguage })), [saveValues]);

  return (
    <>
      <SettingsSection title={say("task.runs")} info={t("section.info")}>
        <SettingsCard>
          <Prose lines={[t("section.what")]} theme={page.theme} />
          <Prose title={t("section.silentLabel")} lines={[t("section.silentNote")]} theme={page.theme}>
            <Example text={example} theme={page.theme} />
          </Prose>
          <SettingsAction label={t("section.copyLabel")} actionLabel={t("section.copy")} onPress={copyExample} />
          <Prose title={t("section.archiveLabel")} lines={[t("section.archiveNote")]} theme={page.theme} />
        </SettingsCard>
        <SettingsCard>
          <SettingsRow label={t("section.listTitle")} />
          {listError ? <SettingsRow label={t("section.listTitle")} error={listError} /> : null}
          {rows !== null && list?.runsRead === false ? <SettingsRow label={t("section.listTitle")} error={t("section.runsUnread")} /> : null}
          {rows !== null && rows.length === 0 ? <SettingsRow label={t("section.none")} /> : null}
          <SettingsAction label={t("section.readAgain")} actionLabel={t("section.refresh")} onPress={page.reads.refresh} />
        </SettingsCard>
        {(rows ?? []).map((row) => {
          const view = scheduleView(row, now, zone, t);
          const entry = schedules.find((s) => s.scheduleId === row.id);
          const doubt = scheduleDoubt(row, page.values, now, t);
          return (
            <SettingsCard key={row.id}>
              <SettingsRow label={view.heading} hint={view.hint} />
              {doubt === null ? null : <Notice text={doubt.text} theme={page.theme} />}
              {doubt?.confirm === true ? (
                <SettingsAction
                  label={t("doubt.confirmLabel")}
                  hint={t(row.agent ? "doubt.confirmHintAgent" : "doubt.confirmHint", CONFIRM_FACTS)}
                  actionLabel={t("doubt.confirm")}
                  disabled={page.saving}
                  onPress={() => confirm(row)}
                />
              ) : null}
              {row.agent ? null : (
                <SettingsSwitch
                  label={t("row.tidy")}
                  hint={t("row.tidyHint")}
                  value={entry !== undefined}
                  disabled={page.saving}
                  onValueChange={(on) => setEnabled(row.id, on)}
                />
              )}
              {entry === undefined && !row.agent ? null : (
                <SettingsSwitch
                  label={t("row.push")}
                  hint={t("row.pushHint")}
                  value={pushOn(page.values, row.id)}
                  disabled={page.saving}
                  onValueChange={(push) => setPush(row, push)}
                />
              )}
            </SettingsCard>
          );
        })}
        {unlisted.length > 0 && (read.state !== "reading" || list !== null) ? (
          <SettingsCard>
            {unlisted.map((id) => (
              <SettingsAction
                key={id}
                label={id}
                hint={rows === null ? t("section.enabled") : t("section.unlisted")}
                actionLabel={t("section.remove")}
                disabled={page.saving}
                onPress={() => setEnabled(id, false)}
              />
            ))}
          </SettingsCard>
        ) : null}
      </SettingsSection>
      <SettingsSection title={t("section.pushTitle")}>
        <SettingsCard>
          <Prose lines={[t("section.pushNote")]} theme={page.theme} />
          <SettingsSelect
            label={t("section.pushLanguage")}
            value={page.values.pushLanguage}
            options={LANGUAGES}
            disabled={page.saving}
            onValueChange={setLanguage}
          />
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
    <SettingsSection title={t("screen.notePart")}>
      <SettingsCard>
        <SettingsRow label={title} hint={t("screen.where", { title, ...THREAD_FACTS })} />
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
