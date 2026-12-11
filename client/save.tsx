import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PluginTheme } from "@getpaseo/plugin";
import type { SettingsState } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsInput, SettingsRow, useToast } from "@getpaseo/plugin/client/ui";
import { settingsDefinition, type Settings } from "../shared/settings";
import {
  afterDiscard,
  afterSave,
  changedFields,
  fieldLabel,
  NO_DRAFT,
  problemOf,
  saveDraft,
  savedText,
  shownText,
  withEdit,
  type Draft,
  type Field,
} from "./draft";
import { latest, useReads, type Reads, type ReadName } from "./reads";
import { AttentionCard, count } from "./visuals";

export type Ready = Extract<SettingsState<typeof settingsDefinition.schema>, { status: "ready" }>;

/**
 * The settings page's one way to save. Switches, selects and add/remove actions save at once through
 * `save`; typed values are a draft (`client/draft.ts`) saved through `saveChanges`. Every failed save
 * shows its error in the `SaveCard` and nowhere else.
 */
export interface Page {
  /** The values saved now. */
  values: Settings;
  revision: string;
  /** A save is under way; inputs and actions that save are locked, so the draft cannot change meanwhile. */
  saving: boolean;
  theme: PluginTheme;
  /**
   * Saves at once: `change` gets the values saved now and returns the document to write. False when the
   * save failed; the error then shows in the save card and the settings are read again.
   */
  save(change: (values: Settings) => Settings): Promise<boolean>;
  /** The typed fields whose text differs from the value saved now. */
  changed: readonly Field[];
  /** The name of a field, as the save cards list it. */
  label(field: Field): string;
  /** Saves the changed fields among `fields` (all when omitted) that pass their checks; the other edits stay. */
  saveChanges(fields?: readonly Field[]): Promise<void>;
  /** Drops the edits to `fields`; they show the values saved now again. */
  discardChanges(fields: readonly Field[]): void;
  /** For `DraftInput`: the typed text, the error of the last failed save, a remount counter. */
  draft: Draft;
  error: string | null;
  inputRound: number;
  edit(field: Field, text: string): void;
  /** The page's status reads, each read once for the page; every section shows these. */
  reads: Reads;
}

const PageContext = createContext<Page | null>(null);

/** The page of the nearest `SettingsPage`. */
export function usePage(): Page {
  const page = useContext(PageContext);
  if (page === null) throw new Error("usePage outside SettingsPage");
  return page;
}

/** What the tabs of one host share: the typed values not saved yet and the error of the last failed save. */
interface Shared {
  draft: Draft;
  error: string | null;
}

/**
 * Per host, the draft and the last save error, outside any tab: Paseo unmounts a tab when another opens, and a typed
 * value must not get lost by looking at another tab.
 */
const shared = new Map<string, Shared>();
const listeners = new Set<() => void>();
const EMPTY: Shared = { draft: NO_DRAFT, error: null };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
function update(hostId: string, change: (current: Shared) => Shared) {
  shared.set(hostId, change(shared.get(hostId) ?? EMPTY));
  for (const listener of listeners) listener();
}

/**
 * Holds the status reads named in `reads` for everything below it, and the draft and the error of the last failed save
 * of host `hostId`, which every tab of that host shares.
 */
export function SettingsPage({
  settings,
  theme,
  hostId,
  reads: needed,
  children,
}: {
  settings: Ready;
  theme: PluginTheme;
  hostId: string;
  reads: ReadonlySet<ReadName>;
  children: ReactNode;
}) {
  const { draft, error } = useSyncExternalStore(subscribe, () => shared.get(hostId) ?? EMPTY);
  const setDraft = useCallback((change: (d: Draft) => Draft) => update(hostId, (c) => ({ ...c, draft: change(c.draft) })), [hostId]);
  const setError = useCallback((next: string | null) => update(hostId, (c) => ({ ...c, error: next })), [hostId]);
  // Inputs keep their own text; a new round remounts them with the text they should show.
  const [inputRound, setInputRound] = useState(0);
  const { values, revision, saving } = settings;
  const reads = useReads(values, revision, needed);
  const lists = latest(reads.lists);

  // A failed save: keep its error (reading the settings again clears the hook's `saveError`) and read the
  // settings again, so a stale revision is replaced. The draft stays on top of the values read.
  // Runs once per error that appears; `reload` is new on every render and must not re-run it.
  const { saveError, reload } = settings;
  useEffect(() => {
    if (saveError === null) return;
    setError(saveError);
    void reload();
  }, [saveError]);

  // A save that worked says so briefly: a switch gives no other sign (a failed one shows in the save card).
  const toast = useToast();
  const save = useCallback(
    async (change: (values: Settings) => Settings) => {
      setError(null);
      const saved = await settings.save(change(settings.values), settings.revision);
      if (saved) toast.show("Saved");
      return saved;
    },
    [settings, setError, toast],
  );

  const changed = useMemo(() => changedFields(draft, values), [draft, values]);

  const label = useCallback(
    (field: Field) =>
      fieldLabel(field, (id) => lists?.projects.find((p) => p.projectId === id)?.name ?? `project ${id}`),
    [lists],
  );

  const saveChanges = useCallback(
    async (fields: readonly Field[] = changed) => {
      const result = saveDraft(values, draft, fields);
      if (result.saved.length === 0) return;
      if (!(await save(() => result.next))) return;
      setDraft((d) => afterSave(d, result.saved));
      setInputRound((r) => r + 1);
    },
    [changed, draft, save, setDraft, values],
  );

  const discardChanges = useCallback(
    (fields: readonly Field[]) => {
      setDraft((d) => afterDiscard(d, fields));
      setInputRound((r) => r + 1);
    },
    [setDraft],
  );

  const edit = useCallback((field: Field, text: string) => setDraft((d) => withEdit(d, values, field, text)), [setDraft, values]);

  const page = useMemo<Page>(
    () => ({ values, revision, saving, theme, save, changed, label, saveChanges, discardChanges, draft, error, inputRound, edit, reads }),
    [values, revision, saving, theme, save, changed, label, saveChanges, discardChanges, draft, error, inputRound, edit, reads],
  );
  return <PageContext.Provider value={page}>{children}</PageContext.Provider>;
}

/** An input for a typed field: shows the draft's text, else the value saved now, and types into the draft. */
export function DraftInput({ field, label, hint, placeholder }: { field: Field; label: string; hint?: string; placeholder?: string }) {
  const page = usePage();
  return (
    <SettingsInput
      // Remounted after a save or discard and when the saved value changes, so it shows what it should.
      key={`${page.inputRound}|${savedText(page.values, field)}`}
      label={label}
      hint={hint}
      placeholder={placeholder}
      initialValue={shownText(page.draft, page.values, field)}
      onChangeText={(text) => page.edit(field, text)}
      disabled={page.saving}
    />
  );
}

const labels = (page: Page, fields: readonly Field[]) => fields.map(page.label).join(", ");

/** Changed fields whose text does not pass its check, with the problem. */
function refusedOf(page: Page, fields: readonly Field[]): { field: Field; problem: string }[] {
  return fields.flatMap((field) => {
    const problem = problemOf(field, page.draft[field] ?? "");
    return problem === null ? [] : [{ field, problem }];
  });
}

/**
 * Under a section with unsaved changes: Save and Discard for that section's `fields` only. Nothing when
 * none of them is changed.
 */
export function SectionSaveCard({ fields }: { fields: readonly Field[] }) {
  const page = usePage();
  const changed = page.changed.filter((field) => fields.includes(field));
  if (changed.length === 0) return null;
  const saveable = changed.length > refusedOf(page, changed).length;
  return (
    <AttentionCard theme={page.theme} tone="warning">
      <SettingsAction
        key="save"
        label="Not saved yet"
        hint={labels(page, changed)}
        actionLabel={page.saving ? "Saving…" : "Save"}
        disabled={page.saving || !saveable}
        onPress={() => void page.saveChanges(changed)}
      />
      <SettingsAction
        key="discard"
        label="Go back to the saved values"
        actionLabel="Discard"
        disabled={page.saving}
        onPress={() => page.discardChanges(changed)}
      />
    </AttentionCard>
  );
}

/**
 * The one card that says what is unsaved and what failed: the number and names of unsaved changes with
 * Save for all of them, each changed value that cannot be saved with its problem, and the error of the
 * last failed save. Its first row has the same shape in both states, so the page does not jump.
 */
export function SaveCard() {
  const page = usePage();
  const n = page.changed.length;
  const refused = refusedOf(page, page.changed);
  return (
    <AttentionCard theme={page.theme} tone={page.error !== null ? "danger" : n > 0 ? "warning" : "neutral"}>
      <SettingsAction
        key="save"
        label={n > 0 ? `You have ${count(n, "unsaved change")}` : "All changes saved"}
        hint={n > 0 ? `${labels(page, page.changed)}.` : "Typed values apply when you save; switches apply right away."}
        actionLabel={page.saving ? "Saving…" : "Save"}
        disabled={page.saving || n === refused.length}
        onPress={() => void page.saveChanges()}
      />
      {refused.map(({ field, problem }) => (
        <SettingsRow key={`refused-${field}`} label={`${page.label(field)} cannot be saved`} error={problem} />
      ))}
      {page.error !== null ? (
        <SettingsRow key="error" label="Not saved" hint="The settings were read again; typed values are kept." error={page.error} />
      ) : null}
    </AttentionCard>
  );
}
