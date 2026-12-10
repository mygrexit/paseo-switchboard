import { Fragment, useCallback, useMemo, useState } from "react";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { Lists, PairNotes } from "../shared/rpc";
import { sameProjectAllowed, type PairRule } from "../shared/settings";
import { pairRuleState, pairTargets, type Known } from "./draft";
import { latest, type ListenerStatusResult, type Read } from "./reads";
import { usePage } from "./save";
import { StatusPill } from "./visuals";

const PAIRS_INFO =
  "An agent in this project may send a message to a project it has a pair rule for. Switchboard then starts a new " +
  "agent in that project's root with the provider, model and mode of the rule; nothing in the message changes them. " +
  "Rules are stored by project ID: a project removed and added again needs its rules again. A rule to this project " +
  "itself also needs the switch for messages within this project.";

const DEFAULT_MODE = "plan";
const NONE = "";

const ruleKey = (rule: PairRule) => `${rule.fromProject}→${rule.toProject}`;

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

const agentOf = (rule: PairRule) =>
  `${rule.provider}/${rule.model}, mode ${rule.mode}${rule.archiveWhenDone ? ", archived when done" : ""}`;

const DONE_HINT =
  "Off by default. While on, a chat this rule starts is archived once it has marked a reply done and a turn of it " +
  "then completes; until then, and after a failed or canceled turn, it stays open.";

/** The notes on `rule` as the rule's state needs them: none known until the check was read. */
function checkedNotes(pairNotes: Read<PairNotes>, rule: PairRule): Known<string[]> {
  if (pairNotes.state !== "read") return { state: pairNotes.state };
  const checked = pairNotes.value.find(
    ({ rule: r }) =>
      r.fromProject === rule.fromProject &&
      r.toProject === rule.toProject &&
      r.provider === rule.provider &&
      r.model === rule.model &&
      r.mode === rule.mode,
  );
  return { state: "read", value: checked?.notes.map((n) => n.text) ?? [] };
}

/** The listener as the rule's state needs it. */
function listening(listener: Read<ListenerStatusResult>): Known<"listening" | "not-listening" | "off"> {
  return listener.state === "read" ? { state: "read", value: listener.value.state } : { state: listener.state };
}

/**
 * A project's stage-2 settings in its dialog: its own-project switch, the pair rules from it (with their notes,
 * Remove and a form to add one) and, read only, the pair rules to it. Pair rules are edited only here, in the
 * sending project's dialog.
 */
export function ProjectPairs({
  projectId,
  lists,
  projectName,
}: {
  projectId: string;
  lists: Lists;
  projectName(id: string): string;
}) {
  const page = usePage();
  const values = page.values;
  // The page's one pair-note read; notes read before stay while it is read again.
  const pairNotes = page.reads.pairNotes;
  const notes = latest(pairNotes) ?? [];
  const [to, setTo] = useState(NONE);
  const [provider, setProvider] = useState(NONE);
  const [model, setModel] = useState(NONE);
  const [mode, setMode] = useState(DEFAULT_MODE);
  const [formError, setFormError] = useState<string | null>(null);

  const targets = useMemo(() => pairTargets(lists.projects), [lists]);
  const unoffered = lists.projects.length - targets.length;
  const targetOptions = useMemo(
    () => [
      { label: "Choose a project", value: NONE },
      ...targets.map((p) => ({ label: p.projectId === projectId ? `${p.name} (this project)` : p.name, value: p.projectId })),
    ],
    [targets, projectId],
  );
  const chosenProvider = lists.providers.find((p) => p.provider === provider) ?? null;
  const providerOptions = useMemo(
    () => [{ label: "Choose a provider", value: NONE }, ...lists.providers.map((p) => ({ label: p.label, value: p.provider }))],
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

  const { save } = page;

  const add = useCallback(() => {
    if (to === NONE || provider === NONE || model === NONE) {
      setFormError("Choose a project, a provider and a model.");
      return;
    }
    const rule: PairRule = { fromProject: projectId, toProject: to, provider, model, mode: mode || DEFAULT_MODE, archiveWhenDone: false };
    if (values.pairs.some((r) => ruleKey(r) === ruleKey(rule))) {
      setFormError("This pair already has a rule; remove it first.");
      return;
    }
    setFormError(null);
    void save((v) => ({ ...v, pairs: [...v.pairs, rule] }));
  }, [projectId, to, provider, model, mode, values, save]);

  const setArchiveWhenDone = useCallback(
    (rule: PairRule, on: boolean) =>
      void save((v) => ({ ...v, pairs: v.pairs.map((r) => (ruleKey(r) === ruleKey(rule) ? { ...r, archiveWhenDone: on } : r)) })),
    [save],
  );

  const remove = useCallback(
    (rule: PairRule) => void save((v) => ({ ...v, pairs: v.pairs.filter((r) => ruleKey(r) !== ruleKey(rule)) })),
    [save],
  );

  const sameProject = sameProjectAllowed(values, projectId);
  const setSameProject = useCallback(
    (on: boolean) => void save((v) => ({ ...v, allowSameProject: { ...v.allowSameProject, [projectId]: on } })),
    [projectId, save],
  );

  const outgoing = values.pairs.filter((rule) => rule.fromProject === projectId);
  const listed = (id: string) => lists.projects.some((p) => p.projectId === id);
  const incoming = values.pairs.filter((rule) => rule.toProject === projectId && rule.fromProject !== projectId);
  const ruleHint = (rule: PairRule) =>
    rule.toProject !== projectId
      ? agentOf(rule)
      : `${agentOf(rule)}; within the project${sameProject ? ", switched on" : ""}`;
  const stateOf = (rule: PairRule) => pairRuleState(values, rule, listening(page.reads.listener), checkedNotes(pairNotes, rule));
  /** A rule's hint with the reason it is not active, when the row does not show it otherwise. */
  const withReason = (hint: string, rule: PairRule) => {
    const { reason } = stateOf(rule);
    return reason === null ? hint : `${hint}. ${reason}`;
  };
  const pill = (rule: PairRule) => {
    const { tone, label } = stateOf(rule);
    return <StatusPill tone={tone} label={label} theme={page.theme} />;
  };

  return (
    <SettingsSection title="Messages" info={PAIRS_INFO}>
      <SettingsCard>
        <SettingsSwitch
          label="Messages within this project"
          hint="Off by default. While on, a chat here may wake another chat here, under a pair rule to this project itself; turning it off also stops replies on threads within the project."
          value={sameProject}
          disabled={page.saving}
          onValueChange={setSameProject}
        />
      </SettingsCard>
      <SettingsCard>
        {outgoing.length === 0 ? <SettingsRow label="May message no project" hint="Add a pair rule below." /> : null}
        {outgoing.length > 0 && pairNotes.state === "failed" ? (
          <SettingsAction label="Rules not checked" error={pairNotes.error} actionLabel="Retry" onPress={page.reads.refresh} />
        ) : null}
        {outgoing.map((rule) => (
          <Fragment key={ruleKey(rule)}>
            <SettingsRow
              label={`May message ${projectName(rule.toProject)}`}
              hint={withReason(ruleHint(rule), rule)}
              error={notesOn(notes, rule)}
            >
              {pill(rule)}
            </SettingsRow>
            <SettingsAction label={`Rule to ${projectName(rule.toProject)}`} actionLabel="Remove" disabled={page.saving} onPress={() => remove(rule)} />
            <SettingsSwitch
              label="Archive the started chat when done"
              hint={DONE_HINT}
              value={rule.archiveWhenDone}
              disabled={page.saving}
              onValueChange={(on) => setArchiveWhenDone(rule, on)}
            />
          </Fragment>
        ))}
      </SettingsCard>
      <SettingsCard>
        <SettingsSelect
          label="To project"
          hint={unoffered > 0 ? "Projects without a root path are not offered: no agent can be started there." : undefined}
          value={to}
          options={targetOptions}
          onValueChange={setTo}
        />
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
        <SettingsAction label="Allow messages to the chosen project" actionLabel="Add" disabled={page.saving} onPress={add} />
        {formError ? <SettingsRow label="Not added" error={formError} /> : null}
      </SettingsCard>
      <SettingsCard>
        {incoming.length === 0 ? (
          <SettingsRow label="Receives from no project" hint="A rule to this project is added in the sending project." />
        ) : null}
        {incoming.map((rule) => (
          <SettingsRow
            key={ruleKey(rule)}
            label={`Receives from ${projectName(rule.fromProject)}`}
            hint={[
              `${agentOf(rule)}.`,
              stateOf(rule).reason,
              listed(rule.fromProject) ? `Edited in ${projectName(rule.fromProject)}.` : "Removed with that project under Removed projects.",
            ]
              .filter((part) => part !== null)
              .join(" ")}
            error={notesOn(notes, rule)}
          >
            {pill(rule)}
          </SettingsRow>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
