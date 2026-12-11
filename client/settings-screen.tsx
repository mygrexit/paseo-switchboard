import { useCallback, useMemo, type ReactNode } from "react";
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
  confirmSilent,
  doubtsFirst,
  pageTexts,
  pushChange,
  pushOn,
  scheduleDoubt,
  waitingView,
  scheduleTexts,
  scheduleView,
  switchSchedule,
  unlistedIds,
} from "./draft";
import type { ScheduleListRow } from "../shared/rpc";
import { Overview } from "./overview";
import { AgentSchedulesPart, ProjectsSettings } from "./projects-settings";
import { latest, type ReadName } from "./reads";
import { SaveCard, SettingsPage, usePage } from "./save";
import { Stage2Settings } from "./stage2-settings";
import { Example, LearnMore, Notice, Prose } from "./visuals";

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
    (scheduleId: string, on: boolean) => void saveValues((v) => switchSchedule(v, scheduleId, on, new Date())),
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
          <LearnMore theme={page.theme} more={t("section.howTo")} less={t("section.howToHide")} open={schedules.length === 0}>
            <Prose key="step1" title={t("section.step1")} lines={[t("section.silentNote")]} theme={page.theme}>
              <Example text={example} theme={page.theme} />
            </Prose>
            <SettingsAction key="copy" label={t("section.copyLabel")} actionLabel={t("section.copy")} onPress={copyExample} />
            <Prose key="step2" title={t("section.step2")} lines={[t("section.archiveNote")]} theme={page.theme} />
            <Prose key="step3" title={t("section.step3")} lines={[t("section.step3Note")]} theme={page.theme} />
          </LearnMore>
        </SettingsCard>
        <SettingsCard>
          <SettingsRow label={t("section.listTitle")} />
          {listError ? <SettingsRow label={t("section.listTitle")} error={listError} /> : null}
          {rows !== null && list?.runsRead === false ? <SettingsRow label={t("section.listTitle")} error={t("section.runsUnread")} /> : null}
          {rows !== null && rows.length === 0 ? <SettingsRow label={t("section.none")} /> : null}
          <SettingsAction label={t("section.readAgain")} actionLabel={t("section.refresh")} onPress={page.reads.refresh} />
        </SettingsCard>
        {doubtsFirst(page.values, rows ?? [], now).map((row) => {
          const view = scheduleView(row, now, zone, t);
          const entry = schedules.find((s) => s.scheduleId === row.id);
          const doubt = scheduleDoubt(row, page.values, now, t);
          const waiting = waitingView(row, page.values, list?.runsRead === true, now, t);
          return (
            <SettingsCard key={row.id}>
              <SettingsRow label={view.heading} hint={view.hint} />
              {doubt === null ? null : <Notice text={doubt.text} theme={page.theme} />}
              {waiting === null ? null : <Prose lines={[waiting.text]} theme={page.theme} />}
              {/* An array, not a fragment: SettingsCard draws a line between its children and does not look into fragments. */}
              {waiting?.remind
                ? [
                    <Prose key="remind" title={waiting.remind.title} lines={waiting.remind.lines} theme={page.theme} />,
                    <SettingsAction key="remindCopy" label={t("doubt.copyLabel")} hint={example} actionLabel={t("section.copy")} onPress={copyExample} />,
                  ]
                : null}
              {doubt?.confirm === true ? (
                <SettingsAction label={t("doubt.copyLabel")} hint={example} actionLabel={t("section.copy")} onPress={copyExample} />
              ) : null}
              {doubt?.confirm === true ? (
                <SettingsAction
                  label={t("doubt.confirmLabel")}
                  hint={t("doubt.confirmHint", CONFIRM_FACTS)}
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
          <LearnMore theme={page.theme} more={t("section.pushMore")} less={t("section.pushLess")}>
            <Prose key="detail" lines={[t("section.pushDetail")]} theme={page.theme} />
          </LearnMore>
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
 * One settings tab (GLOSSARY "Settings tabs"): the settings document, or why it cannot be shown with Reload and Reset;
 * else the page with the status reads `reads`, the save card while something is unsaved or a save failed, and
 * `children`.
 */
function TabShell({ props, reads, children }: { props: PluginSurfaceProps; reads: ReadonlySet<ReadName>; children: ReactNode }) {
  const { theme, host } = props;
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
    <SettingsPage settings={settings} theme={theme} hostId={host.id} reads={reads}>
      <UnsavedCard />
      {children}
    </SettingsPage>
  );
}

/** The save card, only while something is unsaved or the last save failed. */
function UnsavedCard() {
  const page = usePage();
  return page.changed.length > 0 || page.error !== null ? <SaveCard /> : null;
}

// Every tab reads `lists`: the save card names a project's unsaved field by the project's name.
const OVERVIEW_READS: ReadonlySet<ReadName> = new Set(["schedules", "listener", "pairNotes", "token", "threads", "lists"]);
const SCHEDULES_READS: ReadonlySet<ReadName> = new Set(["schedules", "lists"]);
const MESSAGES_READS: ReadonlySet<ReadName> = new Set(["listener", "pairNotes", "token", "lists"]);
const PROJECTS_READS: ReadonlySet<ReadName> = new Set(["listener", "pairNotes", "lists"]);

/** The tabs, in `SETTINGS_TABS` order. */
export const OverviewTab = (props: PluginSurfaceProps) => (
  <TabShell props={props} reads={OVERVIEW_READS}>
    <Overview />
  </TabShell>
);
export const SchedulesTab = (props: PluginSurfaceProps) => (
  <TabShell props={props} reads={SCHEDULES_READS}>
    <Schedules />
  </TabShell>
);
export const MessagesTab = (props: PluginSurfaceProps) => (
  <TabShell props={props} reads={MESSAGES_READS}>
    <Stage2Settings />
  </TabShell>
);
export const ProjectsTab = (props: PluginSurfaceProps) => (
  <TabShell props={props} reads={PROJECTS_READS}>
    <AgentSchedulesPart />
    <ProjectsSettings />
  </TabShell>
);
