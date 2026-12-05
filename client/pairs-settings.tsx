import { useCallback, useEffect, useMemo, useState } from "react";
import { useRpc, type SettingsState } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { listsRpc, type Lists } from "../shared/rpc";
import { settingsDefinition, type PairRule, type Settings } from "../shared/settings";

type Ready = Extract<SettingsState<typeof settingsDefinition.schema>, { status: "ready" }>;

const PAIRS_INFO =
  "An agent in the first project may send a message to the second. Switchboard then starts a new agent in the " +
  "second project's root with the provider, model and mode set here; nothing in the message changes them. " +
  "Rules are stored by project ID: a project removed and added again needs its rules again.";

const DEFAULT_MODE = "plan";
const NONE = "";

/** Paseo's projects and providers, or an error text. */
function useLists(): { lists: Lists | null; error: string | null; refresh(): void } {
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

export function PairsSettings({ settings }: { settings: Ready }) {
  const values = settings.values;
  const { lists, error, refresh } = useLists();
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
    if (from === to) {
      setFormError("Messages within one project are not a pair.");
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

  return (
    <>
      <SettingsSection title="Allowed pairs" info={PAIRS_INFO}>
        <SettingsCard>
          {values.pairs.length === 0 ? <SettingsRow label="No pair is allowed" hint="No project can message another." /> : null}
          {values.pairs.map((rule) => (
            <SettingsAction
              key={ruleKey(rule)}
              label={`${projectName(rule.fromProject)} → ${projectName(rule.toProject)}`}
              hint={`${rule.provider}/${rule.model}, mode ${rule.mode}`}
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
