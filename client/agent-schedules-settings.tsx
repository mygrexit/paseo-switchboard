import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useRpc, type SettingsState } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { agentSchedulesRpc, deleteAgentScheduleRpc, type AgentScheduleRow, type Lists } from "../shared/rpc";
import {
  AGENT_SCHEDULE_BOUNDS,
  AGENT_SCHEDULE_DEFAULTS,
  agentScheduleRules,
  enabledSchedule,
  settingsDefinition,
  type AgentScheduleRules,
  type ApprovedPair,
  type Settings,
} from "../shared/settings";
import { useLists } from "./pairs-settings";

type Ready = Extract<SettingsState<typeof settingsDefinition.schema>, { status: "ready" }>;

const STAGE3_INFO =
  "While a project's switch is on (and stage 2 is on), its agents may create schedules for that project through " +
  "Switchboard: in the project's root, at most the cap at a time, no two runs closer than the minimum interval, " +
  "always with an expiry within the maximum, and only with a provider, model and mode approved here. There is no " +
  "default mode. You get a push for every new schedule.";

const LIST_INFO =
  "Schedules agents created through Switchboard. Their runs are tidied up like the schedules you enabled above, " +
  'with push on. Switching push off here lists the schedule under "Enabled schedules" with push off. Delete removes the ' +
  "schedule from Paseo; entries Paseo no longer lists or has completed drop off this list when it is read.";

const NONE = "";

/** The recorded agent schedules, whether Paseo's list was read for them, or an error text. */
function useAgentSchedules(): { rows: AgentScheduleRow[]; usable: boolean; listed: boolean; error: string | null; refresh(): void } {
  const fetchRows = useRpc(agentSchedulesRpc);
  const [rows, setRows] = useState<AgentScheduleRow[]>([]);
  const [usable, setUsable] = useState(true);
  const [listed, setListed] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchRows({}).then(
      (result) => {
        if (!current) return;
        setRows(result.schedules);
        setUsable(result.usable);
        setListed(result.listed);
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
  return { rows, usable, listed, error, refresh };
}

/** One line about a schedule: cron and time zone, next run, expiry and the creating agent. */
function scheduleHint(row: AgentScheduleRow): string {
  const minute = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
  const cron = row.cron === null ? "cron unknown" : `cron ${row.cron}${row.timezone === null ? " (UTC)" : ` (${row.timezone})`}`;
  const next = row.nextRunAt === null ? "" : `, next run ${minute(row.nextRunAt)}`;
  const paused = row.status === "paused" ? ", paused" : "";
  return `${cron}${next}${paused}, expires ${minute(row.expiresAt)}. Created by agent ${row.createdBy} on ${row.created.slice(0, 10)}.`;
}

const pairKey = (pair: ApprovedPair) => `${pair.provider}|${pair.mode}`;

/** A whole number within `bounds`, or null. */
function wholeWithin(text: string, bounds: { min: number; max: number }): number | null {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max ? value : null;
}

function ProjectRules({
  settings,
  projectId,
  lists,
  save,
}: {
  settings: Ready;
  projectId: string;
  lists: Lists | null;
  save(next: Settings): Promise<void>;
}) {
  const values = settings.values;
  const rules: AgentScheduleRules = values.agentSchedules[projectId] ?? AGENT_SCHEDULE_DEFAULTS;
  const [cap, setCap] = useState(String(rules.cap));
  const [interval, setIntervalText] = useState(String(rules.minIntervalMinutes));
  const [expiry, setExpiry] = useState(String(rules.maxExpiryDays));
  const [limitsError, setLimitsError] = useState<string | null>(null);
  const [provider, setProvider] = useState(NONE);
  const [model, setModel] = useState(NONE);
  const [mode, setMode] = useState(NONE);
  const [pairError, setPairError] = useState<string | null>(null);

  const saveRules = useCallback(
    (next: AgentScheduleRules) => save({ ...values, agentSchedules: { ...values.agentSchedules, [projectId]: next } }),
    [projectId, save, values],
  );

  const saveLimits = useCallback(() => {
    const b = AGENT_SCHEDULE_BOUNDS;
    const next = {
      cap: wholeWithin(cap, b.cap),
      minIntervalMinutes: wholeWithin(interval, b.minIntervalMinutes),
      maxExpiryDays: wholeWithin(expiry, b.maxExpiryDays),
    };
    if (next.cap === null || next.minIntervalMinutes === null || next.maxExpiryDays === null) {
      setLimitsError(
        `Cap ${b.cap.min}–${b.cap.max}, minimum interval ${b.minIntervalMinutes.min}–${b.minIntervalMinutes.max} minutes, ` +
          `maximum expiry ${b.maxExpiryDays.min}–${b.maxExpiryDays.max} days, each a whole number.`,
      );
      return;
    }
    setLimitsError(null);
    void saveRules({ ...rules, cap: next.cap, minIntervalMinutes: next.minIntervalMinutes, maxExpiryDays: next.maxExpiryDays });
  }, [cap, interval, expiry, rules, saveRules]);

  const chosen = lists?.providers.find((p) => p.provider === provider) ?? null;
  const providerOptions = useMemo(
    () => [{ label: "Choose a provider", value: NONE }, ...(lists?.providers ?? []).map((p) => ({ label: p.label, value: p.provider }))],
    [lists],
  );
  const modelOptions = [{ label: "Choose a model", value: NONE }, ...(chosen?.models ?? []).map((m) => ({ label: m.label, value: m.id }))];
  const modeOptions = [{ label: "Choose a mode", value: NONE }, ...(chosen?.modes ?? []).map((m) => ({ label: m.label, value: m.id }))];

  const addPair = useCallback(() => {
    if (provider === NONE || model === NONE || mode === NONE) {
      setPairError("Choose a provider, a model and a mode; there is no default mode.");
      return;
    }
    const pair: ApprovedPair = { provider: `${provider}/${model}`, mode };
    if (rules.allowed.some((p) => pairKey(p) === pairKey(pair))) {
      setPairError("This pair is already approved.");
      return;
    }
    setPairError(null);
    void saveRules({ ...rules, allowed: [...rules.allowed, pair] });
  }, [provider, model, mode, rules, saveRules]);

  return (
    <>
      <SettingsCard>
        <SettingsSwitch
          label="Schedules by agents"
          hint="Off by default. Needs stage 2 on."
          value={agentScheduleRules(values, projectId) !== null}
          disabled={settings.saving}
          onValueChange={(enabled) => void saveRules({ ...rules, enabled })}
        />
        <SettingsInput key={`cap-${projectId}`} label="Cap" hint="Agent schedules at a time; 3 by default." initialValue={String(rules.cap)} onChangeText={setCap} disabled={settings.saving} />
        <SettingsInput
          key={`interval-${projectId}`}
          label="Minimum interval in minutes"
          hint="No two runs closer than this; 30 by default."
          initialValue={String(rules.minIntervalMinutes)}
          onChangeText={setIntervalText}
          disabled={settings.saving}
        />
        <SettingsInput
          key={`expiry-${projectId}`}
          label="Maximum expiry in days"
          hint="Every schedule must expire within this; 30 by default."
          initialValue={String(rules.maxExpiryDays)}
          onChangeText={setExpiry}
          disabled={settings.saving}
        />
        <SettingsAction label="Use these limits" actionLabel="Save" disabled={settings.saving} onPress={saveLimits} />
        {limitsError ? <SettingsRow label="Not saved" error={limitsError} /> : null}
      </SettingsCard>
      <SettingsCard>
        {rules.allowed.length === 0 ? <SettingsRow label="Nothing approved" hint="Agents cannot create schedules in this project." /> : null}
        {rules.allowed.map((pair) => (
          <SettingsAction
            key={pairKey(pair)}
            label={pair.provider}
            hint={`mode ${pair.mode}`}
            actionLabel="Remove"
            disabled={settings.saving}
            onPress={() => void saveRules({ ...rules, allowed: rules.allowed.filter((p) => pairKey(p) !== pairKey(pair)) })}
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
        <SettingsAction label="Approve this provider, model and mode" actionLabel="Add" disabled={settings.saving} onPress={addPair} />
        {pairError ? <SettingsRow label="Not added" error={pairError} /> : null}
      </SettingsCard>
    </>
  );
}

export function AgentSchedulesSettings({ settings }: { settings: Ready }) {
  const values = settings.values;
  const { lists, error } = useLists();
  const recorded = useAgentSchedules();
  const [projectId, setProjectId] = useState(NONE);

  const save = useCallback(
    async (next: Settings) => {
      if (!(await settings.save(next, settings.revision))) await settings.reload();
    },
    [settings],
  );

  const projectName = useCallback(
    (id: string) => lists?.projects.find((p) => p.projectId === id)?.name ?? `unknown project ${id}`,
    [lists],
  );
  // Paseo's projects, then any project with stage 3 on that Paseo no longer lists, so it can be switched off.
  const projectOptions = useMemo(() => {
    const listed = (lists?.projects ?? []).map((p) => p.projectId);
    const stale = Object.keys(values.agentSchedules).filter((id) => !listed.includes(id) && agentScheduleRules(values, id) !== null);
    return [{ label: "Choose a project", value: NONE }, ...[...listed, ...stale].map((id) => ({ label: projectName(id), value: id }))];
  }, [lists, values, projectName]);

  const ids = useMemo(() => new Set(recorded.rows.map((r) => r.id)), [recorded.rows]);
  const setPush = useCallback(
    (scheduleId: string, push: boolean) => {
      const listed = values.schedules.some((s) => s.scheduleId === scheduleId);
      const schedules = listed
        ? values.schedules.map((s) => (s.scheduleId === scheduleId ? { ...s, push } : s))
        : [...values.schedules, { scheduleId, push }];
      void save({ ...values, schedules });
    },
    [save, values],
  );

  // The agent schedules per project, projects by name.
  const byProject = useMemo(() => {
    const groups = new Map<string, AgentScheduleRow[]>();
    for (const row of recorded.rows) groups.set(row.projectId, [...(groups.get(row.projectId) ?? []), row]);
    return [...groups.entries()].sort(([a], [b]) => projectName(a).localeCompare(projectName(b)));
  }, [recorded.rows, projectName]);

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
    <>
      <SettingsSection title="Schedules by agents" info={STAGE3_INFO}>
        <SettingsCard>
          {error ? <SettingsRow label="Projects not loaded" error={error} /> : null}
          <SettingsSelect label="Project" value={projectId} options={projectOptions} onValueChange={setProjectId} />
        </SettingsCard>
        {projectId === NONE ? null : <ProjectRules key={projectId} settings={settings} projectId={projectId} lists={lists} save={save} />}
      </SettingsSection>
      <SettingsSection title="Agent schedules" info={LIST_INFO}>
        <SettingsCard>
          {!recorded.usable ? <SettingsRow label="Agent schedules" error="The plugin's private folder cannot be used; see the plugin log" /> : null}
          {recorded.error ? <SettingsRow label="Agent schedules" error={recorded.error} /> : null}
          {recorded.usable && !recorded.listed ? (
            <SettingsRow label="Paseo's schedules not read" error="Names, cron and next runs are missing; see the plugin log" />
          ) : null}
          {recorded.usable && !recorded.error && recorded.rows.length === 0 ? (
            <SettingsRow label="No agent schedules" hint="None was created through Switchboard yet." />
          ) : null}
          {deleteError ? <SettingsRow label="Not deleted" error={deleteError} /> : null}
          <SettingsAction label="Read the list again" actionLabel="Refresh" onPress={recorded.refresh} />
        </SettingsCard>
        {byProject.map(([project, rows]) => (
          <SettingsCard key={project}>
            <SettingsRow label={projectName(project)} hint={`${rows.length} agent schedule${rows.length === 1 ? "" : "s"}`} />
            {rows.map((row) => (
              <Fragment key={row.id}>
                <SettingsAction
                  label={row.name ?? row.id}
                  hint={`${row.id}: ${scheduleHint(row)}`}
                  actionLabel={deleting === row.id ? "Deleting…" : "Delete"}
                  disabled={deleting !== null}
                  onPress={() => void remove(row.id)}
                />
                <SettingsSwitch
                  label="Push for report runs"
                  value={enabledSchedule(values, row.id, ids)?.push ?? true}
                  disabled={settings.saving}
                  onValueChange={(push) => setPush(row.id, push)}
                />
              </Fragment>
            ))}
          </SettingsCard>
        ))}
      </SettingsSection>
    </>
  );
}
