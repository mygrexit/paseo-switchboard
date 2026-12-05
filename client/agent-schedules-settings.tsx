import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { agentSchedulesRpc, deleteAgentScheduleRpc, type AgentScheduleRow, type Lists } from "../shared/rpc";
import {
  agentScheduleRules,
  enabledSchedule,
  type AgentScheduleRules,
  type ApprovedProviderMode,
} from "../shared/settings";
import { limitField, limitFields, rulesOf } from "./draft";
import { DraftInput, SectionSaveCard, usePage } from "./save";

const STAGE3_INFO =
  "While a project's switch is on (and stage 2 is on), its agents may create schedules for that project through " +
  "Switchboard: in the project's root, at most the cap at a time, no two runs closer than the minimum interval, " +
  "always with an expiry within the maximum, and only with a provider, model and mode approved here. There is no " +
  "default mode. You get a push for every new schedule.";

const LIST_INFO =
  "Schedules agents created through Switchboard, as Paseo's schedule list shows them now: each carries a mark " +
  "only Switchboard can make for its project. While stage 3 is on for their project, their runs are tidied up like " +
  'the schedules you enabled, with push on; switching push off here lists the schedule under "Enabled schedules" with ' +
  "push off. Those of a project whose stage 3 is off, or whose rules were removed, are listed as off. Delete removes " +
  "the schedule from Paseo, also for those; completed ones are not listed.";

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

/** One line about a schedule: whether stage 3 is off for its project, cron and time zone, next run and expiry. */
function scheduleHint(row: AgentScheduleRow): string {
  const minute = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
  const cron = row.cron === null ? "cron unknown" : `cron ${row.cron}${row.timezone === null ? " (UTC)" : ` (${row.timezone})`}`;
  const next = row.nextRunAt === null ? "" : `, next run ${minute(row.nextRunAt)}`;
  const paused = row.status === "paused" ? ", paused" : "";
  const off = row.stage3On ? "" : "stage 3 off, ";
  return `${off}${cron}${next}${paused}, expires ${minute(row.expiresAt)}.`;
}

const approvedKey = (entry: ApprovedProviderMode) => `${entry.provider}|${entry.mode}`;

/** A project's stage-3 rules in its dialog: the switch, the limits (typed, part of the draft) and the approved providers and modes. */
export function ProjectRules({ projectId, lists }: { projectId: string; lists: Lists }) {
  const page = usePage();
  const values = page.values;
  const rules = rulesOf(values, projectId);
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
    <SettingsSection title="Schedules by agents" info={STAGE3_INFO}>
      <SettingsCard>
        <SettingsSwitch
          label="Schedules by agents"
          hint="Off by default. Needs stage 2 on."
          value={agentScheduleRules(values, projectId) !== null}
          disabled={page.saving}
          onValueChange={(enabled) => void saveRules((r) => ({ ...r, enabled }))}
        />
        <DraftInput field={limitField(projectId, "cap")} label="Cap" hint="Agent schedules at a time; 3 by default." />
        <DraftInput
          field={limitField(projectId, "minIntervalMinutes")}
          label="Minimum interval in minutes"
          hint="No two runs closer than this; 30 by default."
        />
        <DraftInput
          field={limitField(projectId, "maxExpiryDays")}
          label="Maximum expiry in days"
          hint="Every schedule must expire within this; 30 by default."
        />
      </SettingsCard>
      <SectionSaveCard fields={limitFields(projectId)} />
      <SettingsCard>
        {rules.allowed.length === 0 ? <SettingsRow label="Nothing approved" hint="Agents cannot create schedules in this project." /> : null}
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
        <SettingsSelect label="Mode" value={mode} options={modeOptions} onValueChange={setMode} />
        <SettingsAction label="Approve this provider, model and mode" actionLabel="Add" disabled={page.saving} onPress={addApproved} />
        {approvedError ? <SettingsRow label="Not added" error={approvedError} /> : null}
      </SettingsCard>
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
  const values = page.values;
  const { save } = page;

  // Only the agent schedules of projects stage 3 is on for are enabled as such.
  const ids = useMemo(() => new Set(recorded.rows.filter((r) => r.stage3On).map((r) => r.id)), [recorded.rows]);
  const setPush = useCallback(
    (scheduleId: string, push: boolean) =>
      void save((v) => {
        const listed = v.schedules.some((s) => s.scheduleId === scheduleId);
        const schedules = listed
          ? v.schedules.map((s) => (s.scheduleId === scheduleId ? { ...s, push } : s))
          : [...v.schedules, { scheduleId, push }];
        return { ...v, schedules };
      }),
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
    <SettingsSection title={title} info={LIST_INFO}>
      <SettingsCard>
        {!recorded.usable ? <SettingsRow label="Agent schedules" error="The plugin's private folder cannot be used; see the plugin log" /> : null}
        {recorded.error ? <SettingsRow label="Agent schedules" error={recorded.error} /> : null}
        {recorded.usable && !recorded.listed ? (
          <SettingsRow label="Paseo's schedules not read" error="The agent schedules cannot be shown; see the plugin log" />
        ) : null}
        {recorded.usable && !recorded.error && rows.length === 0 ? (
          <SettingsRow label="No agent schedules" hint="Paseo lists none created through Switchboard." />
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
                hint={`${projectName ? `${projectName(row.projectId)}, ` : ""}${row.id}: ${scheduleHint(row)}`}
                actionLabel={deleting === row.id ? "Deleting…" : "Delete"}
                disabled={deleting !== null}
                onPress={() => void remove(row.id)}
              />
              {enabledSchedule(values, row.id, ids) !== null ? (
                <SettingsSwitch
                  label="Push for report runs"
                  value={enabledSchedule(values, row.id, ids)?.push ?? true}
                  disabled={page.saving}
                  onValueChange={(push) => setPush(row.id, push)}
                />
              ) : null}
            </Fragment>
          ))}
        </SettingsCard>
      ) : null}
    </SettingsSection>
  );
}
