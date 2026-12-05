import { useCallback, useEffect, useMemo, useState } from "react";
import { useRpc, type SettingsState } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { listsRpc, pairNotesRpc, type Lists, type PairNotes } from "../shared/rpc";
import { sameProjectAllowed, settingsDefinition, type PairRule, type Settings } from "../shared/settings";

type Ready = Extract<SettingsState<typeof settingsDefinition.schema>, { status: "ready" }>;

const PAIRS_INFO =
  "An agent in the first project may send a message to the second. Switchboard then starts a new agent in the " +
  "second project's root with the provider, model and mode set here; nothing in the message changes them. " +
  "Rules are stored by project ID: a project removed and added again needs its rules again. A pair from a " +
  "project to itself also needs that project's switch under \"Messages within a project\".";

const SAME_PROJECT_INFO =
  "While a project's switch is on, a chat in it may wake another chat in the same project, under a pair " +
  "from that project to itself below. Without such a pair nothing is allowed. Turning the switch off also " +
  "stops replies on threads within the project.";

const DEFAULT_MODE = "plan";
const NONE = "";

/** Paseo's projects and providers, or an error text. */
export function useLists(): { lists: Lists | null; error: string | null; refresh(): void } {
  const fetchLists = useRpc(listsRpc);
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchLists({}).then(
      (result) => {
        if (!current) return;
        setLists(result);
        setError(null);
      },
      (e: unknown) => {
        if (current) setError(e instanceof Error ? e.message : "Paseo's projects and providers could not be read");
      },
    );
    return () => {
      current = false;
    };
  }, [fetchLists, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { lists, error, refresh };
}

const ruleKey = (rule: PairRule) => `${rule.fromProject}→${rule.toProject}`;

/** The server's notes on the pair rules, read again whenever `pairs` changes, or an error text. */
function usePairNotes(pairs: readonly PairRule[]): { notes: PairNotes; error: string | null; refresh(): void } {
  const fetchNotes = useRpc(pairNotesRpc);
  const [notes, setNotes] = useState<PairNotes>([]);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const pairsKey = JSON.stringify(pairs);
  useEffect(() => {
    let current = true;
    fetchNotes({}).then(
      (result) => {
        if (!current) return;
        setNotes(result.rules);
        setError(null);
      },
      (e: unknown) => {
        if (!current) return;
        setNotes([]);
        setError(e instanceof Error ? e.message : "The pair rules could not be checked");
      },
    );
    return () => {
      current = false;
    };
  }, [fetchNotes, pairsKey, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { notes, error, refresh };
}

/** The notes on `rule`, each a sentence; null when it has none or was not checked. */
function notesOn(notes: PairNotes, rule: PairRule): string | null {
  const checked = notes.find(
    ({ rule: r }) =>
      r.fromProject === rule.fromProject &&
      r.toProject === rule.toProject &&
      r.provider === rule.provider &&
      r.model === rule.model &&
      r.mode === rule.mode,
  );
  return checked !== undefined && checked.notes.length > 0 ? checked.notes.map((n) => n.text).join(" ") : null;
}

export function PairsSettings({ settings }: { settings: Ready }) {
  const values = settings.values;
  const { lists, error, refresh } = useLists();
  const pairNotes = usePairNotes(values.pairs);
  const [from, setFrom] = useState(NONE);
  const [to, setTo] = useState(NONE);
  const [provider, setProvider] = useState(NONE);
  const [model, setModel] = useState(NONE);
  const [mode, setMode] = useState(DEFAULT_MODE);
  const [formError, setFormError] = useState<string | null>(null);

  const projectName = useCallback(
    (id: string) => lists?.projects.find((p) => p.projectId === id)?.name ?? `unknown project ${id}`,
    [lists],
  );
  const projectOptions = useMemo(
    () => [{ label: "Choose a project", value: NONE }, ...(lists?.projects ?? []).map((p) => ({ label: p.name, value: p.projectId }))],
    [lists],
  );
  const chosenProvider = lists?.providers.find((p) => p.provider === provider) ?? null;
  const providerOptions = useMemo(
    () => [{ label: "Choose a provider", value: NONE }, ...(lists?.providers ?? []).map((p) => ({ label: p.label, value: p.provider }))],
    [lists],
  );
  const modelOptions = [
    { label: "Choose a model", value: NONE },
    ...(chosenProvider?.models ?? []).map((m) => ({ label: m.isDefault ? `${m.label} (default)` : m.label, value: m.id })),
  ];
  const modeIds = new Set((chosenProvider?.modes ?? []).map((m) => m.id));
  const modeOptions = [
    ...(modeIds.has(DEFAULT_MODE) ? [] : [{ label: DEFAULT_MODE, value: DEFAULT_MODE }]),
    ...(chosenProvider?.modes ?? []).map((m) => ({ label: m.label, value: m.id })),
  ];

  const save = useCallback(
    async (next: Settings) => {
      if (!(await settings.save(next, settings.revision))) await settings.reload();
    },
    [settings],
  );

  const add = useCallback(() => {
    if (from === NONE || to === NONE || provider === NONE || model === NONE) {
      setFormError("Choose both projects, a provider and a model.");
      return;
    }
    const rule: PairRule = { fromProject: from, toProject: to, provider, model, mode: mode || DEFAULT_MODE };
    if (values.pairs.some((r) => ruleKey(r) === ruleKey(rule))) {
      setFormError("This pair already has a rule; remove it first.");
      return;
    }
    setFormError(null);
    void save({ ...values, pairs: [...values.pairs, rule] });
  }, [from, to, provider, model, mode, values, save]);

  const remove = useCallback(
    (rule: PairRule) => void save({ ...values, pairs: values.pairs.filter((r) => ruleKey(r) !== ruleKey(rule)) }),
    [values, save],
  );

  const setSameProject = useCallback(
    (projectId: string, on: boolean) => void save({ ...values, allowSameProject: { ...values.allowSameProject, [projectId]: on } }),
    [values, save],
  );
  // Paseo's projects, then any project whose switch is on but which Paseo no longer lists, so it
  // can still be switched off.
  const sameProjectIds = useMemo(() => {
    const listed = (lists?.projects ?? []).map((p) => p.projectId);
    const stale = Object.keys(values.allowSameProject).filter((id) => !listed.includes(id) && sameProjectAllowed(values, id));
    return [...listed, ...stale];
  }, [lists, values]);
  const ruleHint = (rule: PairRule) => {
    const agent = `${rule.provider}/${rule.model}, mode ${rule.mode}`;
    if (rule.fromProject !== rule.toProject) return agent;
    return `${agent}; ${sameProjectAllowed(values, rule.fromProject) ? "within the project, switched on" : "within the project, switched off below"}`;
  };

  return (
    <>
      <SettingsSection title="Messages within a project" info={SAME_PROJECT_INFO}>
        <SettingsCard>
          {sameProjectIds.length === 0 ? <SettingsRow label="No projects" hint={error ?? "Paseo lists no project."} /> : null}
          {sameProjectIds.map((id) => (
            <SettingsSwitch
              key={id}
              label={projectName(id)}
              hint="Off by default."
              value={sameProjectAllowed(values, id)}
              disabled={settings.saving}
              onValueChange={(on) => setSameProject(id, on)}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Allowed pairs" info={PAIRS_INFO}>
        <SettingsCard>
          {values.pairs.length === 0 ? <SettingsRow label="No pair is allowed" hint="No project can message another." /> : null}
          {values.pairs.length > 0 && pairNotes.error ? (
            <SettingsAction label="Rules not checked" error={pairNotes.error} actionLabel="Retry" onPress={pairNotes.refresh} />
          ) : null}
          {values.pairs.map((rule) => (
            <SettingsAction
              key={ruleKey(rule)}
              label={`${projectName(rule.fromProject)} → ${projectName(rule.toProject)}`}
              hint={ruleHint(rule)}
              error={notesOn(pairNotes.notes, rule)}
              actionLabel="Remove"
              disabled={settings.saving}
              onPress={() => remove(rule)}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Allow a pair">
        <SettingsCard>
          {error ? <SettingsAction label="Lists not loaded" error={error} actionLabel="Retry" onPress={refresh} /> : null}
          <SettingsSelect label="From project" value={from} options={projectOptions} onValueChange={setFrom} />
          <SettingsSelect label="To project" value={to} options={projectOptions} onValueChange={setTo} />
          <SettingsSelect
            label="Provider"
            value={provider}
            options={providerOptions}
            onValueChange={(next) => {
              setProvider(next);
              setModel(NONE);
              setMode(DEFAULT_MODE);
            }}
          />
          <SettingsSelect label="Model" value={model} options={modelOptions} onValueChange={setModel} />
          <SettingsSelect label="Mode" hint="Plan mode unless you choose another." value={mode} options={modeOptions} onValueChange={setMode} />
          <SettingsAction label="Allow this pair" actionLabel="Add" disabled={settings.saving} onPress={add} />
          {formError ? <SettingsRow label="Not added" error={formError} /> : null}
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
