import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { agentSchedulesRpc, deleteAgentScheduleRpc, type AgentScheduleRow, type Lists } from "../shared/rpc";
import {
  AGENT_SCHEDULE_DEFAULTS,
  agentScheduleRules,
  type AgentScheduleRules,
  type ApprovedProviderMode,
} from "../shared/settings";
import { cadenceInWords, limitField, limitFields, pushChange, pushOn, pageTexts, rulesOf, scheduleTexts, type PageSay, type ScheduleSay } from "./draft";
import { DraftInput, SectionSaveCard, usePage } from "./save";

const NONE = "";

/**
 * The agent schedules as Paseo's list shows them, whether that list was read, or an error text. `read` is
 * true only while the last read, started at mount or by `refresh`, came back with Paseo's list.
 */
export function useAgentSchedules(): { rows: AgentScheduleRow[]; usable: boolean; listed: boolean; read: boolean; error: string | null; refresh(): void } {
  const fetchRows = useRpc(agentSchedulesRpc);
  const [rows, setRows] = useState<AgentScheduleRow[]>([]);
  const [usable, setUsable] = useState(true);
  const [listed, setListed] = useState(true);
  const [read, setRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    setRead(false);
    fetchRows({}).then(
      (result) => {
        if (!current) return;
        setRows(result.schedules);
        setUsable(result.usable);
        setListed(result.listed);
        setRead(result.usable && result.listed);
        setError(null);
      },
      (e: unknown) => {
        if (current) setError(e instanceof Error ? e.message : "The agent schedules could not be read");
      },
    );
    return () => {
      current = false;
    };
  }, [fetchRows, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { rows, usable, listed, read, error, refresh };
}

/** One line about a schedule: whether it is off for its project, its rhythm in words, next run and end. */
function scheduleHint(row: AgentScheduleRow, t: ScheduleSay, say: PageSay): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const parts = [
    ...(row.stage3On ? [] : [say("rules.offHere")]),
    cadenceInWords({ cron: row.cron, timezone: row.timezone, everyMs: null }, zone, t),
    row.status === "paused" ? t("row.paused") : row.nextRunAt === null ? null : `${t("row.nextRun", { when: row.nextRunAt.slice(0, 16).replace("T", " ") })} UTC`,
    say("rules.expires", { date: `${row.expiresAt.slice(0, 10)}` }),
  ];
  return parts.filter((part) => part !== null).join(" · ");
}

const approvedKey = (entry: ApprovedProviderMode) => `${entry.provider}|${entry.mode}`;

/** A project's stage-3 rules in its dialog: the switch, the limits (typed, part of the draft) and the approved providers and modes. */
export function ProjectRules({ projectId, lists }: { projectId: string; lists: Lists }) {
  const page = usePage();
  const { t: say } = useTranslation(pageTexts);
  const values = page.values;
  const rules = rulesOf(values, projectId);
  // The limits and approved providers show only while the switch is on: off, there is nothing to set.
  const on = agentScheduleRules(values, projectId) !== null;
  // Limits typed and not saved stay in view after the switch goes off, until saved or discarded.
  const limitsShown = on || page.changed.some((field) => limitFields(projectId).includes(field));
  const [provider, setProvider] = useState(NONE);
  const [model, setModel] = useState(NONE);
  const [mode, setMode] = useState(NONE);
  const [approvedError, setApprovedError] = useState<string | null>(null);

  /** Saves the project's rules changed by `change`, over the rules saved now. */
  const { save } = page;
  const saveRules = useCallback(
    (change: (rules: AgentScheduleRules) => AgentScheduleRules) =>
      save((v) => ({ ...v, agentSchedules: { ...v.agentSchedules, [projectId]: change(rulesOf(v, projectId)) } })),
    [projectId, save],
  );

  const chosen = lists.providers.find((p) => p.provider === provider) ?? null;
  const providerOptions = useMemo(
    () => [{ label: "Choose a provider", value: NONE }, ...lists.providers.map((p) => ({ label: p.label, value: p.provider }))],
    [lists],
  );
  const modelOptions = [{ label: "Choose a model", value: NONE }, ...(chosen?.models ?? []).map((m) => ({ label: m.label, value: m.id }))];
  const modeOptions = [{ label: "Choose a mode", value: NONE }, ...(chosen?.modes ?? []).map((m) => ({ label: m.label, value: m.id }))];

  const addApproved = useCallback(() => {
    if (provider === NONE || model === NONE || mode === NONE) {
      setApprovedError("Choose a provider, a model and a mode; there is no default mode.");
      return;
    }
    const entry: ApprovedProviderMode = { provider: `${provider}/${model}`, mode };
    if (rules.allowed.some((p) => approvedKey(p) === approvedKey(entry))) {
      setApprovedError("This provider and mode are already approved.");
      return;
    }
    setApprovedError(null);
    void saveRules((r) => ({ ...r, allowed: [...r.allowed, entry] }));
  }, [provider, model, mode, rules, saveRules]);

  return (
    <SettingsSection title={say("rules.title")} info={say("rules.info")}>
      <SettingsCard>
        <SettingsSwitch
          label={say("rules.title")}
          hint={say("rules.switchHint")}
          value={on}
          disabled={page.saving}
          onValueChange={(enabled) => void saveRules((r) => ({ ...r, enabled }))}
        />
        {/* An array, not a fragment: SettingsCard draws a line between its children and does not look into fragments. */}
        {limitsShown
          ? [
              <DraftInput key="cap" field={limitField(projectId, "cap")} label={say("rules.cap")} hint={say("rules.capHint", { value: AGENT_SCHEDULE_DEFAULTS.cap })} />,
              <DraftInput key="interval" field={limitField(projectId, "minIntervalMinutes")} label={say("rules.interval")} hint={say("rules.intervalHint", { value: AGENT_SCHEDULE_DEFAULTS.minIntervalMinutes })} />,
              <DraftInput key="expiry" field={limitField(projectId, "maxExpiryDays")} label={say("rules.expiry")} hint={say("rules.expiryHint", { value: AGENT_SCHEDULE_DEFAULTS.maxExpiryDays })} />,
            ]
          : null}
      </SettingsCard>
      <SectionSaveCard fields={limitFields(projectId)} />
      {on ? (
        <SettingsCard>
          {rules.allowed.length === 0 ? <SettingsRow label={say("rules.noneApproved")} hint={say("rules.noneApprovedHint")} /> : null}
          {rules.allowed.map((entry) => (
            <SettingsAction
              key={approvedKey(entry)}
              label={entry.provider}
              hint={`mode ${entry.mode}`}
              actionLabel="Remove"
              disabled={page.saving}
              onPress={() => void saveRules((r) => ({ ...r, allowed: r.allowed.filter((p) => approvedKey(p) !== approvedKey(entry)) }))}
            />
          ))}
          <SettingsSelect
            label="Provider"
            value={provider}
            options={providerOptions}
            onValueChange={(next) => {
              setProvider(next);
              setModel(NONE);
              setMode(NONE);
            }}
          />
          <SettingsSelect label="Model" value={model} options={modelOptions} onValueChange={setModel} />
          <SettingsSelect label="Mode" hint={say("rules.modeHint")} value={mode} options={modeOptions} onValueChange={setMode} />
          <SettingsAction label="Approve this provider, model and mode" actionLabel="Add" disabled={page.saving} onPress={addApproved} />
          {approvedError ? <SettingsRow label="Not added" error={approvedError} /> : null}
        </SettingsCard>
      ) : null}
    </SettingsSection>
  );
}

export type AgentSchedulesState = ReturnType<typeof useAgentSchedules>;

/**
 * Agent schedules (`rows`: one project's, or those of projects Paseo no longer lists) with Delete and
 * their push switch, and what keeps the list from being complete. `projectName` names each row's project.
 */
export function AgentScheduleList({
  title,
  rows,
  recorded,
  projectName,
}: {
  title: string;
  rows: readonly AgentScheduleRow[];
  recorded: AgentSchedulesState;
  projectName?(id: string): string;
}) {
  const page = usePage();
  const { t: say } = useTranslation(pageTexts);
  const { t } = useTranslation(scheduleTexts);
  const values = page.values;
  const { save } = page;

  // Every agent schedule Paseo lists with its mark is tidied up; its switch here is its push only.
  const setPush = useCallback(
    (scheduleId: string, push: boolean) => void save((v) => ({ ...v, schedules: pushChange(v.schedules, { id: scheduleId, agent: true }, push) })),
    [save],
  );

  const deleteRow = useRpc(deleteAgentScheduleRpc);
  const refreshRecorded = recorded.refresh;
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const remove = useCallback(
    async (id: string) => {
      setDeleting(id);
      setDeleteError(null);
      try {
        await deleteRow({ id });
      } catch (e: unknown) {
        setDeleteError(e instanceof Error ? e.message : "The schedule could not be deleted");
      } finally {
        setDeleting(null);
        refreshRecorded();
      }
    },
    [deleteRow, refreshRecorded],
  );

  return (
    <SettingsSection title={title} info={say("rules.listInfo")}>
      <SettingsCard>
        {!recorded.usable ? <SettingsRow label="Agent schedules" error="The plugin's private folder cannot be used; see the plugin log" /> : null}
        {recorded.error ? <SettingsRow label="Agent schedules" error={recorded.error} /> : null}
        {recorded.usable && !recorded.listed ? (
          <SettingsRow label="Paseo's schedules not read" error="The agent schedules cannot be shown; see the plugin log" />
        ) : null}
        {recorded.usable && !recorded.error && rows.length === 0 ? (
          <SettingsRow label="No schedules set by agents" hint="Paseo lists none set up through Switchboard." />
        ) : null}
        {deleteError ? <SettingsRow label="Not deleted" error={deleteError} /> : null}
        <SettingsAction label="Read the list again" actionLabel="Refresh" onPress={recorded.refresh} />
      </SettingsCard>
      {rows.length > 0 ? (
        <SettingsCard>
          {rows.map((row) => (
            <Fragment key={row.id}>
              <SettingsAction
                label={row.name ?? row.id}
                hint={`${projectName ? `${projectName(row.projectId)} · ` : ""}${scheduleHint(row, t, say)}`}
                actionLabel={deleting === row.id ? "Deleting…" : "Delete"}
                disabled={deleting !== null}
                onPress={() => void remove(row.id)}
              />
              <SettingsSwitch
                label={t("row.push")}
                hint={say("rules.pushHint")}
                value={pushOn(values, row.id)}
                disabled={page.saving}
                onValueChange={(push) => setPush(row.id, push)}
              />
            </Fragment>
          ))}
        </SettingsCard>
      ) : null}
    </SettingsSection>
  );
}
