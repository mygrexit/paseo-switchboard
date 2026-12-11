import {
  AGENT_SCHEDULE_BOUNDS,
  AGENT_SCHEDULE_DEFAULTS,
  agentOrigin,
  agentUrl,
  agentScheduleRules,
  enabledSchedule,
  pairRule,
  projectsWithSettings,
  RATE_LIMIT_MAX,
  sameProjectAllowed,
  type AgentScheduleRules,
  type PairRule,
  type ScheduleEntry,
  type Settings,
} from "../shared/settings";
import { defineSettings, type PluginTheme } from "@getpaseo/plugin";
import { defineTranslations, type useTranslation } from "@getpaseo/plugin/client";
import { z } from "zod";
import {
  RECENT_RUNS,
  REPLY_LIMIT,
  RUNS_BACK_DAYS,
  RUNS_BACK_MS,
  THREAD_DAYS,
  type PairNotes,
  type ScheduleListRow,
  type schedulesRpc,
  type ThreadRow,
} from "../shared/rpc";
import type { Tone } from "./visuals";

/**
 * The typed values of the settings page as one draft. Pure, so it is tested without a UI; the page
 * locks its inputs while a save runs, so a draft never changes between the start and the end of a save.
 *
 * A draft holds only the text of fields typed since they were last saved or discarded. Nothing else is
 * kept: a field counts as changed while its text differs from the value saved now, so typing the saved
 * value back is no change, and a value saved elsewhere meanwhile shows through every field not typed.
 *
 * Also the page's other pure decisions, so they are tested the same way: whether the listener setup is
 * folded, the stage-3 row's state, the README links of the stage rows, and per project its summary, whether
 * it is removed, what Remove leaves and the pair form's targets, and each pair rule's state. And the texts and
 * rows of the threads screen and of the schedule list, with a schedule's rhythm in words.
 */

/** One of a project's stage-3 limits. */
export type Limit = "cap" | "minIntervalMinutes" | "maxExpiryDays";

/** A typed field: a listener setting, or a project's stage-3 limit as `limit@projectId`. */
export type Field = "listenAddress" | "listenPort" | "agentAddress" | "rateLimitPerHour" | `${Limit}@${string}`;

/** The listener's typed fields, in page order. */
export const LISTENER_FIELDS: readonly Field[] = ["listenAddress", "listenPort", "agentAddress", "rateLimitPerHour"];

const LIMITS: readonly Limit[] = ["cap", "minIntervalMinutes", "maxExpiryDays"];

/** The typed text per field; a field without an entry shows its saved value. */
export type Draft = Readonly<Partial<Record<Field, string>>>;

export const NO_DRAFT: Draft = {};

export const limitField = (projectId: string, limit: Limit): Field => `${limit}@${projectId}`;

/** A project's three limit fields, in page order. */
export const limitFields = (projectId: string): Field[] => LIMITS.map((limit) => limitField(projectId, limit));

/** The limit and project of a limit field, or null for a listener field. */
function limitOf(field: Field): { limit: Limit; projectId: string } | null {
  const at = field.indexOf("@");
  return at < 0 ? null : { limit: field.slice(0, at) as Limit, projectId: field.slice(at + 1) };
}

/** A project's saved stage-3 rules, or the defaults when it has none. */
export function rulesOf(values: Settings, projectId: string): AgentScheduleRules {
  return Object.hasOwn(values.agentSchedules, projectId) ? values.agentSchedules[projectId]! : AGENT_SCHEDULE_DEFAULTS;
}

/** The saved value of `field` as an input shows it. */
export function savedText(values: Settings, field: Field): string {
  const limit = limitOf(field);
  if (limit) return String(rulesOf(values, limit.projectId)[limit.limit]);
  if (field === "listenAddress") return values.listenAddress ?? "";
  if (field === "listenPort") return values.listenPort === null ? "" : String(values.listenPort);
  if (field === "agentAddress") return values.agentAddress ?? "";
  return String(values.rateLimitPerHour);
}

/** What the input of `field` shows: the typed text, else the saved value. */
export function shownText(draft: Draft, values: Settings, field: Field): string {
  return draft[field] ?? savedText(values, field);
}

/** `text` typed into `field`; text equal to the saved value drops the field from the draft. */
export function withEdit(draft: Draft, values: Settings, field: Field, text: string): Draft {
  const { [field]: _, ...rest } = draft;
  return text === savedText(values, field) ? rest : { ...rest, [field]: text };
}

const LISTENER_LABELS: Record<string, string> = {
  listenAddress: "Listen address",
  listenPort: "Listen port",
  agentAddress: "Address for agents",
  rateLimitPerHour: "Requests per hour",
};
const LIMIT_LABELS: Record<Limit, string> = { cap: "Schedules at a time", minIntervalMinutes: "Minimum interval", maxExpiryDays: "Maximum expiry" };

/** The name of `field` on the page; a limit names its project through `projectName`. */
export function fieldLabel(field: Field, projectName: (projectId: string) => string): string {
  const limit = limitOf(field);
  return limit ? `${LIMIT_LABELS[limit.limit]} for ${projectName(limit.projectId)}` : LISTENER_LABELS[field]!;
}

/** Whether `text` is a whole number within `bounds`. */
function wholeWithin(text: string, bounds: { min: number; max: number }): boolean {
  const value = Number(text.trim());
  return text.trim() !== "" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

const LIMIT_UNITS: Record<Limit, string> = { cap: "A whole number", minIntervalMinutes: "Whole minutes", maxExpiryDays: "Whole days" };
const PORT = { min: 1, max: 65535 };
const RATE = { min: 1, max: RATE_LIMIT_MAX };

/**
 * Why `text` cannot be saved into `field`, or null: the checks the page made before the draft. An empty
 * port means not set. The listen address is not checked here; the server checks it (`TargetProblem`).
 */
export function problemOf(field: Field, text: string): string | null {
  const limit = limitOf(field);
  if (limit) {
    const b = AGENT_SCHEDULE_BOUNDS[limit.limit];
    return wholeWithin(text, b) ? null : `${LIMIT_UNITS[limit.limit]} from ${b.min} to ${b.max}.`;
  }
  if (field === "listenPort") {
    return text.trim() === "" || wholeWithin(text, PORT) ? null : `A whole number from ${PORT.min} to ${PORT.max}, or empty.`;
  }
  if (field === "rateLimitPerHour") return wholeWithin(text, RATE) ? null : `A whole number from ${RATE.min} to ${RATE.max}.`;
  if (field === "agentAddress") {
    return text.trim() === "" || agentOrigin(text) !== null ? null : "An http or https address with a host and at most a port, or empty.";
  }
  return null;
}

/** `text` of `field` written into `values`. */
function written(values: Settings, field: Field, text: string): Settings {
  const limit = limitOf(field);
  if (limit) {
    const rules = { ...rulesOf(values, limit.projectId), [limit.limit]: Number(text.trim()) };
    return { ...values, agentSchedules: { ...values.agentSchedules, [limit.projectId]: rules } };
  }
  const trimmed = text.trim();
  if (field === "listenAddress") return { ...values, listenAddress: trimmed === "" ? null : trimmed };
  if (field === "listenPort") return { ...values, listenPort: trimmed === "" ? null : Number(trimmed) };
  if (field === "agentAddress") return { ...values, agentAddress: trimmed === "" ? null : trimmed };
  return { ...values, rateLimitPerHour: Number(trimmed) };
}

/**
 * The settings to save for `fields`: each of them that is changed is written over `values`, the values
 * saved now, so whatever was saved elsewhere meanwhile stays. A changed field whose text has a problem is
 * not written and listed in `refused`; the valid ones are written all the same and listed in `saved`.
 */
export function saveDraft(values: Settings, draft: Draft, fields: readonly Field[]): { next: Settings; saved: Field[]; refused: Field[] } {
  const changed = changedFields(draft, values).filter((field) => fields.includes(field));
  const refused = changed.filter((field) => problemOf(field, draft[field]!) !== null);
  const saved = changed.filter((field) => !refused.includes(field));
  const next = saved.reduce((v, field) => written(v, field, draft[field]!), values);
  return { next, saved, refused };
}

function without(draft: Draft, fields: readonly Field[]): Draft {
  return Object.fromEntries(Object.entries(draft).filter(([field]) => !fields.includes(field as Field)));
}

/** After the `saved` fields of `saveDraft` were saved: they show the saved values, the other edits stay unsaved. */
export const afterSave = (draft: Draft, saved: readonly Field[]): Draft => without(draft, saved);

/** Drops the edits to `fields`: they show the values saved now again, the other edits stay. */
export const afterDiscard = (draft: Draft, fields: readonly Field[]): Draft => without(draft, fields);

/** The fields whose text differs from the value saved now: listener fields in page order, then limits by project. */
export function changedFields(draft: Draft, values: Settings): Field[] {
  const typed = (Object.keys(draft) as Field[]).filter((field) => draft[field] !== savedText(values, field));
  const listener = LISTENER_FIELDS.filter((field) => typed.includes(field));
  const limits = typed
    .map((field) => ({ field, of: limitOf(field) }))
    .filter((f): f is { field: Field; of: { limit: Limit; projectId: string } } => f.of !== null)
    .sort((a, b) => (a.of.projectId < b.of.projectId ? -1 : a.of.projectId > b.of.projectId ? 1 : LIMITS.indexOf(a.of.limit) - LIMITS.indexOf(b.of.limit)))
    .map((f) => f.field);
  return [...listener, ...limits];
}

/**
 * The project IDs with settings left that Paseo's project list (`listed`, its IDs) does not contain, sorted.
 * None while the list could not be read (`null`): then nothing is known to be removed.
 */
export function removedProjects(values: Settings, listed: ReadonlySet<string> | null): string[] {
  if (listed === null) return [];
  return [...projectsWithSettings(values)].filter((id) => !listed.has(id)).sort();
}

/**
 * Why Remove waits for a project, or null when it may remove it. `agentSchedules` are the rows of Paseo's
 * schedule list as the page read it, null while it is not read or could not be. Remove waits while the list
 * shows agent schedules of the project, or is not read: once neither Paseo nor the settings name the project,
 * the page has no project to check their marks against, and they would run on unseen until they expire.
 */
export function removeWaits(projectId: string, agentSchedules: readonly { projectId: string }[] | null): string | null {
  if (agentSchedules === null) return "Remove waits until Paseo's schedule list can be read.";
  if (agentSchedules.some((row) => row.projectId === projectId)) return "Remove waits until the project's agent schedules, listed below, are deleted.";
  return null;
}

/** `values` without the pair rules from and to `projectId`, its own-project entry and its stage-3 entry. */
export function withoutProject(values: Settings, projectId: string): Settings {
  const { [projectId]: _same, ...allowSameProject } = values.allowSameProject;
  const { [projectId]: _rules, ...agentSchedules } = values.agentSchedules;
  const pairs = values.pairs.filter((rule) => rule.fromProject !== projectId && rule.toProject !== projectId);
  return { ...values, allowSameProject, pairs, agentSchedules };
}

/**
 * The projects the pair form offers as a target: those with a root path, since a message agent cannot be
 * started in one without. The server's root-path note on pair rules uses the same test.
 */
export function pairTargets<P extends { rootPath: string }>(projects: readonly P[]): P[] {
  return projects.filter((p) => p.rootPath !== "");
}

/** The names of `ids` other than `self`, each once, sorted; or "no project". */
function namesOf(ids: readonly string[], self: string, name: (projectId: string) => string): string {
  const names = [...new Set(ids.filter((id) => id !== self).map(name))].sort((a, b) => a.localeCompare(b));
  return names.length === 0 ? "no project" : names.join(", ");
}

/** The projects a pair rule with a note starts in: rules are edited in the sending project, so these are marked. */
export const brokenRuleProjects = (notes: PairNotes): Set<string> =>
  new Set(notes.filter((entry) => entry.notes.length > 0).map((entry) => entry.rule.fromProject));

/**
 * One line about a project's stages 2 and 3: the projects it may message and receives from (by pair rule, itself
 * left out), its own-project switch, and stage 3 with the number of its agent schedules in Paseo's list (`recorded`,
 * null when the list could not be read) of the cap.
 */
export function projectSummary(values: Settings, projectId: string, name: (projectId: string) => string, recorded: number | null): string {
  const to = values.pairs.filter((rule) => rule.fromProject === projectId).map((rule) => rule.toProject);
  const from = values.pairs.filter((rule) => rule.toProject === projectId).map((rule) => rule.fromProject);
  const own = sameProjectAllowed(values, projectId);
  const rules = rulesOf(values, projectId);
  const count = recorded === null ? `at most ${rules.cap}` : `${recorded} of at most ${rules.cap}`;
  return [
    `may message ${namesOf(to, projectId, name)}`,
    `receives from ${namesOf(from, projectId, name)}`,
    `within the project ${own ? "on" : "off"}`,
    `schedules set by agents ${agentScheduleRules(values, projectId) !== null ? "on" : "off"}, ${count}`,
  ].join(" · ");
}

/** What the page knows about the stage-2 listener setup: listen address, listen port, service token, requests per hour. */
export interface SetupState {
  stage2Enabled: boolean;
  /** The listener status reads "listening"; false while it is unknown or could not be read. */
  listening: boolean;
  /** A service token is stored; false while that is unknown. */
  tokenSet: boolean;
  /** The page's changed fields (`Page.changed`); only the listener fields among them count. */
  changed: readonly Field[];
  /** A token is typed and not stored yet. */
  tokenTyped: boolean;
  /** The owner pressed Show and not Hide since. */
  shown: boolean;
}

/**
 * Whether the listener setup is shown: hidden while stage 2 is off; folded once it works (listening, a token
 * set, nothing of it unsaved) unless the owner opened it; open otherwise. What is unknown counts as not
 * working, so a setup that may need the owner is never folded away.
 */
export function setupView(state: SetupState): "hidden" | "open" | "folded" {
  if (!state.stage2Enabled) return "hidden";
  const unsaved = state.tokenTyped || state.changed.some((field) => LISTENER_FIELDS.includes(field));
  return state.listening && state.tokenSet && !unsaved && !state.shown ? "folded" : "open";
}

/** The repository of `homepage` in package.json; the page cannot read package.json, a test keeps the two alike. */
const REPOSITORY = "https://github.com/mygrexit/paseo-switchboard";

/** The README sections the stage rows link to. */
export const README_LINKS = {
  stage2: `${REPOSITORY}#messages-between-projects-off-by-default`,
  stage3: `${REPOSITORY}#schedules-set-by-agents-off-by-default`,
} as const;

/** The projects whose stage-3 switch is on, as `agentScheduleRules` reads them; stage 3 also needs stage 2 on. */
export const stage3Projects = (values: Settings): string[] =>
  Object.keys(values.agentSchedules).filter((projectId) => agentScheduleRules(values, projectId) !== null);

/** The state of schedules set by agents: off while messages between projects are off, off without a project, else on. */
export function stage3State(values: Settings, say: PageSay): string {
  if (!values.stage2Enabled) return say("agentSchedules.offMessages");
  const n = stage3Projects(values).length;
  return n === 0 ? say("agentSchedules.offProjects") : say("agentSchedules.on", { count: n });
}

/** A status the page reads, as a pair rule's state needs it; the page's `Read` fits it. */
export type Known<T> = { state: "reading" } | { state: "failed" } | { state: "read"; value: T };

/** A pair rule's state in a project's dialog: its pill's tone and word, and why when that is not on the row. */
export interface RuleState {
  tone: "success" | "warning" | "muted";
  label: "Active" | "Not active" | "Off" | "Checking" | "Unknown";
  reason: string | null;
}

/**
 * Whether `rule` takes effect now (#2): stage 2 on, the rule the one that allows its pair (`pairRule`, own-project
 * switch included), the listener listening and no note on the rule. A note is shown as the row's error, so it
 * needs no reason here.
 */
/** The status texts the status section and the pair rules share. */
export const STAGE2_OFF = "Messages between projects are off.";
export const LISTENER_UNREAD = "The listener status could not be read.";

export function pairRuleState(
  values: Settings,
  rule: PairRule,
  listener: Known<"listening" | "not-listening" | "off">,
  notes: Known<readonly string[]>,
): RuleState {
  const notActive = (reason: string | null): RuleState => ({ tone: "warning", label: "Not active", reason });
  if (!values.stage2Enabled) return { tone: "muted", label: "Off", reason: STAGE2_OFF };
  const { fromProject, toProject } = rule;
  if (fromProject === toProject && !sameProjectAllowed(values, fromProject)) {
    return notActive("Messages within the project are switched off.");
  }
  if (pairRule(values, fromProject, toProject) === null) {
    const forPair = values.pairs.filter((r) => r.fromProject === fromProject && r.toProject === toProject).length;
    return notActive(forPair > 1 ? "This pair has more than one rule, so none applies; remove one." : "The rule is incomplete.");
  }
  if (listener.state === "reading" || notes.state === "reading") return { tone: "muted", label: "Checking", reason: null };
  if (listener.state === "failed") return { tone: "muted", label: "Unknown", reason: LISTENER_UNREAD };
  if (listener.value !== "listening") return notActive("The listener is not listening.");
  if (notes.state === "failed") return { tone: "muted", label: "Unknown", reason: "The rule could not be checked." };
  if (notes.value.length > 0) return notActive(null);
  return { tone: "success", label: "Active", reason: null };
}

/** The thread limits the threads screen's texts name: the days a thread takes replies and how many. */
export const THREAD_FACTS = { days: THREAD_DAYS, replies: REPLY_LIMIT };

/** The threads screen's texts (GLOSSARY "Threads screen"), resolved in the Paseo app's language; English only. */
export const threadTexts = defineTranslations({
  resources: {
    en: {
      screen: {
        title: "Switchboard threads",
        notePart: "Threads",
        where: "Each message between projects starts a thread. The threads screen lists those of the last {{days}} days.",
        openAction: "Open",
        open: "Open threads",
        noneOpen: "No open threads in the last {{days}} days.",
        finished_one: "{{count}} finished thread",
        finished_other: "{{count}} finished threads",
        show: "Show",
        hide: "Hide",
        unread: "The threads could not be read.",
        readAgain: "Read the threads again",
        refresh: "Refresh",
        openChat: "Open the chat of {{title}}",
      },
      row: {
        untitled: "(no title)",
        route: "{{from}} → {{to}}",
        minutesAgo: "{{count}} min ago",
        hoursAgo: "{{count}} h ago",
        daysAgo_one: "{{count}} day ago",
        daysAgo_other: "{{count}} days ago",
        repliesLeft_zero: "no replies left",
        repliesLeft_one: "{{count}} reply left",
        repliesLeft_other: "{{count}} replies left",
        markedDone: "marked done",
        senderArchived: "sender archived",
        senderGone: "sender gone",
        senderUnknown: "sender unknown",
      },
      state: { working: "Working", waiting: "Idle", done: "Done", error: "Failed", archived: "Archived" },
      meaning: {
        working: "The agent is working on the message or a reply.",
        waiting: "The agent stopped and has not marked the thread done. Open it to see where it stands.",
        done: "The agent marked its last reply as done.",
        error: "The agent's last turn failed. Open it to see why.",
        archived: "The agent is archived; it can still be opened.",
      },
      about: {
        title: "What a thread is",
        what:
          "A thread starts when an agent in one project sends a message to another project. Switchboard starts a new " +
          "agent there, in the project's root, with the provider, model and mode set for that pair of projects. It " +
          "works on the message within that mode and may answer up to {{replies}} times (replies left).",
        when:
          "Threads stay here for {{days}} days; after that they take no more replies. A thread's agent is archived once it " +
          "marks its reply done, when its pair has Archive when done on; otherwise it stays open until you archive it.",
        legend: "States",
        senders:
          'A thread\'s hint says "sender archived" or "sender gone" when the agent that sent the message is archived or ' +
          'no longer exists; replies to it are then dropped. "Sender unknown": it could not be read just now.',
        none: "No threads in the last {{days}} days. One appears when an agent messages another project.",
      },
    },
  },
});

/** The threads screen's texts resolved in the app's language: the `t` of `useTranslation(threadTexts)`. */
export type ThreadSay = ReturnType<typeof useTranslation<(typeof threadTexts.resources)["en"]>>["t"];

const THREAD_ORDER = ["working", "waiting", "done", "error", "archived"] as const;

/** The legend of the thread states, in the order of a thread's life: each state's pill and what it means. */
export function threadLegend(say: ThreadSay): Array<{ tone: Tone; label: string; meaning: string }> {
  return THREAD_ORDER.map((state) => ({ tone: THREAD_TONES[state], label: say(`state.${state}`), meaning: say(`meaning.${state}`) }));
}

/** A thread is finished once its message agent is archived, or at rest with its record done; else it is open. */
const finished = (row: ThreadRow): boolean => row.state === "archived" || row.state === "done";

/** The threads as the screen lists them, newest first: the open ones, those in error first, and the finished ones. */
export function threadGroups(rows: readonly ThreadRow[]): { open: ThreadRow[]; finished: ThreadRow[] } {
  const newest = [...rows].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  const open = newest.filter((row) => !finished(row));
  return {
    open: [...open.filter((row) => row.state === "error"), ...open.filter((row) => row.state !== "error")],
    finished: newest.filter(finished),
  };
}

const THREAD_TONES: Record<ThreadRow["state"], Tone> = {
  working: "active",
  waiting: "warning",
  done: "success",
  error: "danger",
  archived: "muted",
};

/** A span of `ms` (none when negative) in whole minutes below an hour, whole hours below a day, else whole days. */
function spanOf(ms: number): { unit: "minutes" | "hours" | "days"; count: number } {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return { unit: "minutes", count: minutes };
  if (minutes < 24 * 60) return { unit: "hours", count: Math.floor(minutes / 60) };
  return { unit: "days", count: Math.floor(minutes / (24 * 60)) };
}

/** The keys of a span ago, alike in the threads screen's texts and the schedule list's. */
const AGO = { minutes: "row.minutesAgo", hours: "row.hoursAgo", days: "row.daysAgo" } as const;

/** How long ago `created` was at `now`. */
function ago(created: string, now: Date, say: ThreadSay): string {
  const { unit, count } = spanOf(now.getTime() - Date.parse(created));
  return say(AGO[unit], { count });
}

const SENDER = { archived: "row.senderArchived", gone: "row.senderGone", unknown: "row.senderUnknown" } as const;

/**
 * One thread on the screen: its title, its two projects (by name, else by ID), the pill of its message agent's state,
 * and a hint with its age, the replies left, done unless the pill says it, and the origin agent unless open.
 */
export function threadView(row: ThreadRow, now: Date, say: ThreadSay): { heading: string; route: string; hint: string; pill: { tone: Tone; label: string } } {
  const hint = [ago(row.created, now, say), say("row.repliesLeft", { count: row.repliesLeft })];
  if (row.done && row.state !== "done") hint.push(say("row.markedDone"));
  if (row.origin !== "open") hint.push(say(SENDER[row.origin]));
  return {
    heading: row.title ?? say("row.untitled"),
    route: say("row.route", { from: row.fromProject.name ?? row.fromProject.id, to: row.toProject.name ?? row.toProject.id }),
    hint: hint.join(" · "),
    pill: { tone: THREAD_TONES[row.state], label: say(`state.${row.state}`) },
  };
}

/** The schedule list's texts (GLOSSARY "Schedule list"), resolved in the Paseo app's language; English only. */
export const scheduleTexts = defineTranslations({
  resources: {
    en: {
      section: {
        what: "Runs with nothing new go to the archive. For runs with news, you get a push.",
        howTo: "How to set up a schedule (3 steps)",
        howToHide: "Hide the steps",
        step1: "1. Add this sentence to the schedule's prompt",
        step2: '2. In Paseo, open the schedule and turn off "Archive on finish"',
        step3: '3. Turn on "Tidy up" for the schedule below',
        step3Note: "Switchboard then handles its next runs.",
        pushMore: "What the push says",
        pushLess: "Hide",
        info:
          "A run with nothing new is archived together with its workspace when no other agent works there. A worktree " +
          "Paseo made for the run goes with it, as when you archive it yourself; your project's files stay as they are. " +
          "Schedules set by agents are tidied up as long as Paseo lists them, also once their project no longer allows " +
          "new ones.",
        silentNote: "Switchboard archives a run only when its answer starts with the word silent.",
        silentExample: "If there is nothing new since the last run, reply with only the word silent.",
        copyLabel: "Copy the sentence",
        copy: "Copy",
        copied: "Copied",
        notCopied: "Could not copy; select the sentence instead.",
        archiveNote: "Otherwise Paseo archives every run itself, also those with news, and you get no push.",
        listTitle: "Schedules in Paseo",
        pushTitle: "Push",
        pushNote: "You get a push for each run with news. It never shows what the run wrote.",
        pushDetail:
          'Optional: when a report\'s first line is a count with tags, for example "2 deadline reply", the push says "2 ' +
          'new suggestions · Deadline · Reply possible"; the tags are deadline, reply and info. Otherwise it says "New ' +
          'report from a scheduled run". It never shows other text from the answer.',
        pushLanguage: "Language of push texts",
        none: "Paseo lists no schedules.",
        unread: "Paseo's schedule list could not be read; see the plugin log.",
        runsUnread: "The runs could not be read, so projects and results are missing; see the plugin log.",
        enabled: "Switched on here",
        unlisted: "Set to tidy up here, but Paseo no longer has it. Remove only clears it here.",
        remove: "Remove",
        readAgain: "Check again",
        refresh: "Refresh",
      },
      row: {
        waiting:
          "Waiting for its first run. Switchboard sends no push for a failed run, this one or a later one; this page " +
          "and the overview show it.",
        remindTitle: "Before its first run:",
        tidy: "Tidy up",
        tidyHint: "Archives this schedule's runs with nothing new.",
        push: "Push for reports",
        pushHint: "On by default.",
        byAgent: "set up by an agent",
        notRun: "not run yet",
        lastRun: "last run {{when}}",
        lastRunResult: "last run {{when}}: {{result}}",
        nextRun: "next run {{when}}",
        due: "next run due",
        paused: "schedule paused",
        finished: "schedule finished",
        inProject: "{{name}} · in {{project}}",
        minutesAgo: "{{count}} min ago",
        hoursAgo: "{{count}} h ago",
        daysAgo_one: "{{count}} day ago",
        daysAgo_other: "{{count}} days ago",
        inMinutes: "in {{count}} min",
        inHours: "in {{count}} h",
        inDays_one: "in {{count}} day",
        inDays_other: "in {{count}} days",
      },
      result: {
        report: "report",
        nothing: "nothing new",
        running: "running",
        error: "error",
        unchecked: "archived before Switchboard read it",
      },
      doubt: {
        error: "The last run failed. Open it in Paseo to see why.",
        silent:
          "The last {{count}} runs all had news. If one had nothing new, open this schedule in Paseo and add the " +
          "sentence below to its prompt.",
        copyLabel: "Add this to the prompt",
        confirmLabel: "The prompt already has it",
        confirmHint: "Hides this question until a later run is silent, for {{days}} days at most.",
        confirm: "Hide question",
        archive:
          'Paseo archived the last run before Switchboard read it. Is "Archive on finish" still on for this schedule ' +
          "in Paseo? Turn it off.",
      },
      cadence: {
        daily: "daily at {{times}}",
        weekdays: "on weekdays at {{times}}",
        weekends: "on weekends at {{times}}",
        days: "on {{days}} at {{times}}",
        monthly: "monthly on day {{day}} at {{times}}",
        monthDays: "on days {{days}} of each month at {{times}}",
        hourAt: "every hour at :{{minute}}",
        minutes_one: "every minute",
        minutes_other: "every {{count}} minutes",
        hours_one: "every hour",
        hours_other: "every {{count}} hours",
        seconds_one: "every second",
        seconds_other: "every {{count}} seconds",
        cron: "cron {{expression}}",
        zoned: "{{cadence}} ({{zone}})",
        list: "{{rest}} and {{last}}",
      },
      day: {
        sunday: "Sunday",
        monday: "Monday",
        tuesday: "Tuesday",
        wednesday: "Wednesday",
        thursday: "Thursday",
        friday: "Friday",
        saturday: "Saturday",
      },
    },
  },
});

/** The schedule list's texts resolved in the app's language: the `t` of `useTranslation(scheduleTexts)`. */
export type ScheduleSay = ReturnType<typeof useTranslation<(typeof scheduleTexts.resources)["en"]>>["t"];

/** `items` as one list: "a", "a and b", "a, b and c". */
function listOf(items: readonly string[], say: ScheduleSay): string {
  if (items.length < 2) return items.join("");
  return say("cadence.list", { rest: items.slice(0, -1).join(", "), last: items.at(-1)! });
}

/** The whole numbers `field` lists within `min` to `max`, ranges "a-b" only with `ranges`; null for anything else. */
function numbersOf(field: string, min: number, max: number, ranges = false): number[] | null {
  const numbers: number[] = [];
  for (const part of field.split(",")) {
    const range = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(part);
    if (range === null || (range[2] !== undefined && !ranges)) return null;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    if (from < min || to > max || from > to) return null;
    for (let n = from; n <= to; n++) numbers.push(n);
  }
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/**
 * The step of "*" (1) or "*\/N" when it divides `cycle`, else null: cron starts a step again at each hour or day, so
 * any other step is no even rhythm.
 */
function stepOf(field: string, cycle: number): number | null {
  if (field === "*") return 1;
  const step = /^\*\/(\d{1,2})$/.exec(field);
  const n = step === null ? 0 : Number(step[1]);
  return n === 0 || cycle % n !== 0 ? null : n;
}

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
/** The day names by cron's day number, Sunday 0. */
const DAY_KEYS = ["day.sunday", "day.monday", "day.tuesday", "day.wednesday", "day.thursday", "day.friday", "day.saturday"] as const;

/**
 * The words for one of the common cron shapes (GLOSSARY "Cadence in words"), and whether they name a time of day;
 * null for any other expression.
 */
function cronShape(cron: string, say: ScheduleSay): { words: string; timed: boolean } | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  if (month !== "*") return null;
  const minuteStep = stepOf(minute, 60);
  const hourStep = stepOf(hour, 24);
  if (dom === "*" && dow === "*") {
    if (minuteStep !== null && hour === "*") return { words: say("cadence.minutes", { count: minuteStep }), timed: false };
    if (minute === "0" && hourStep !== null && hourStep > 1) return { words: say("cadence.hours", { count: hourStep }), timed: false };
  }
  const minutes = numbersOf(minute, 0, 59);
  if (minutes === null || minutes.length !== 1) return null;
  const mm = String(minutes[0]).padStart(2, "0");
  if (hour === "*" && dom === "*" && dow === "*") return { words: say("cadence.hourAt", { minute: mm }), timed: false };
  const hours = numbersOf(hour, 0, 23);
  if (hours === null) return null;
  const times = listOf(hours.map((h) => `${h}:${mm}`), say);
  if (dom === "*") {
    if (dow === "*") return { words: say("cadence.daily", { times }), timed: true };
    // 7 is Sunday as well as 0.
    const days = numbersOf(dow, 0, 7, true)?.map((d) => d % 7);
    if (days === undefined) return null;
    const set = new Set(days);
    const is = (...want: number[]) => set.size === want.length && want.every((d) => set.has(d));
    if (set.size === 7) return { words: say("cadence.daily", { times }), timed: true };
    if (is(1, 2, 3, 4, 5)) return { words: say("cadence.weekdays", { times }), timed: true };
    if (is(0, 6)) return { words: say("cadence.weekends", { times }), timed: true };
    const named = WEEK_ORDER.filter((d) => set.has(d)).map((d) => say(DAY_KEYS[d]!));
    return { words: say("cadence.days", { days: listOf(named, say), times }), timed: true };
  }
  if (dow !== "*") return null;
  const days = numbersOf(dom, 1, 31);
  if (days === null) return null;
  if (days.length === 1) return { words: say("cadence.monthly", { day: days[0]!, times }), timed: true };
  return { words: say("cadence.monthDays", { days: listOf(days.map(String), say), times }), timed: true };
}

/** An interval in whole hours, else whole minutes, else seconds. */
function everyInWords(everyMs: number, say: ScheduleSay): string {
  if (everyMs % 3_600_000 === 0) return say("cadence.hours", { count: everyMs / 3_600_000 });
  if (everyMs % 60_000 === 0) return say("cadence.minutes", { count: everyMs / 60_000 });
  return say("cadence.seconds", { count: Math.round(everyMs / 1000) });
}

/**
 * A schedule's rhythm in words (GLOSSARY "Cadence in words"), or null when Paseo's list gives none Switchboard can
 * tell. A rhythm at a time of day, and any other cron expression, names the schedule's time zone (UTC without one)
 * unless it is `deviceZone`.
 */
export function cadenceInWords(row: Pick<ScheduleListRow, "cron" | "timezone" | "everyMs">, deviceZone: string, say: ScheduleSay): string | null {
  if (row.everyMs !== null) return everyInWords(row.everyMs, say);
  if (row.cron === null) return null;
  const shape = cronShape(row.cron, say) ?? { words: say("cadence.cron", { expression: row.cron }), timed: true };
  const zone = row.timezone ?? "UTC";
  return shape.timed && zone !== deviceZone ? say("cadence.zoned", { cadence: shape.words, zone }) : shape.words;
}

const SCHEDULE_IN = { minutes: "row.inMinutes", hours: "row.inHours", days: "row.inDays" } as const;
const RESULTS = {
  report: "result.report",
  nothing: "result.nothing",
  running: "result.running",
  error: "result.error",
  unchecked: "result.unchecked",
} as const;

/** A schedule's last run: how long ago and its result, or not run yet. */
function lastRunText(lastRun: ScheduleListRow["lastRun"], now: Date, say: ScheduleSay): string {
  if (lastRun === null) return say("row.notRun");
  const { unit, count } = spanOf(now.getTime() - Date.parse(lastRun.at));
  const when = say(AGO[unit], { count });
  return lastRun.result === null ? say("row.lastRun", { when }) : say("row.lastRunResult", { when, result: say(RESULTS[lastRun.result]) });
}

/** A schedule's next run, due once its time has come, or paused or finished as Paseo's status says; else null. */
function nextRunText(row: ScheduleListRow, now: Date, say: ScheduleSay): string | null {
  if (row.status === "paused") return say("row.paused");
  if (row.status === "completed") return say("row.finished");
  if (row.nextRunAt === null) return null;
  const ms = Date.parse(row.nextRunAt) - now.getTime();
  if (ms <= 0) return say("row.due");
  const { unit, count } = spanOf(ms);
  return say("row.nextRun", { when: say(SCHEDULE_IN[unit], { count }) });
}

/**
 * One schedule on the schedule list: its name (else its ID) and its project (by name, else by ID), and a hint with its
 * rhythm, its last run, its next run, and whether an agent created it.
 */
export function scheduleView(row: ScheduleListRow, now: Date, deviceZone: string, say: ScheduleSay): { heading: string; hint: string } {
  const name = row.name ?? row.id;
  const heading = row.project === null ? name : say("row.inProject", { name, project: row.project.name ?? row.project.id });
  const hint = [cadenceInWords(row, deviceZone, say), lastRunText(row.lastRun, now, say), nextRunText(row, now, say)];
  if (row.agent) hint.push(say("row.byAgent"));
  return { heading, hint: hint.filter((part) => part !== null).join(" · ") };
}

/** The enabled schedule IDs (`enabled`) that Paseo's list (`listed`) does not show, once each, in order, none blank. */
export function unlistedIds(enabled: readonly string[], listed: readonly { id: string }[]): string[] {
  const shown = new Set(listed.map((row) => row.id));
  return [...new Set(enabled.filter((id) => id.trim() !== "" && !shown.has(id)))];
}

/**
 * The settings page's texts outside the schedule list (GLOSSARY "Tasks"), resolved in the Paseo app's language;
 * English only.
 */
export const pageTexts = defineTranslations({
  resources: {
    en: {
      task: { runs: "Tidy up scheduled runs", messages: "Messages between projects", agentSchedules: "Schedules set by agents" },
      tabs: { overview: "Overview", schedules: "Schedules", messages: "Messages", projects: "Advanced" },
      overview: {
        title: "At a glance",
        readAgain: "Check again",
        refresh: "Refresh",
      },
      intro: {
        title: "Welcome to Switchboard",
        text:
          "Switchboard does three jobs. Each has its own tab above. Start with Schedules: pick the scheduled runs " +
          "Switchboard should tidy up. Messages and Advanced stay off until you need them.",
        label: "Hide this welcome",
        done: "Got it",
      },
      tile: {
        threads: "Message threads",
        checking: "Checking…",
        noSchedule: "No schedule picked yet",
        listUnread: "Could not read Paseo's schedules",
        unlisted_one: "{{count}} picked schedule is gone from Paseo",
        unlisted_other: "{{count}} picked schedules are gone from Paseo",
        tidied_one: "Tidies up {{count}} schedule",
        tidied_other: "Tidies up {{count}} schedules",
        oneNeedsLook: '{{tidied}} · "{{name}}" needs a look',
        needsLook_one: "{{tidied}} · {{count}} needs a look",
        needsLook_other: "{{tidied}} · {{count}} need a look",
        oneWaits: '{{tidied}} · "{{name}}" waits for its first run',
        waits_one: "{{tidied}} · {{count}} waits for its first run",
        waits_other: "{{tidied}} · {{count}} wait for their first run",
        off: "Optional: lets projects that run apart message each other",
        notListening: "Set up, but Switchboard is not listening",
        lastStep: "Not finished. Last step: {{step}}. No Agent Vault? Turn it off.",
        nextOnly: "Not finished. Next: {{step}}. No Agent Vault? Turn it off.",
        nextStep: "Not finished. Next: {{step}}, then {{more}} more. No Agent Vault? Turn it off.",
        step: {
          on: "switch it on",
          listener: "tell Switchboard where to listen",
          address: "tell agents where to send messages",
          token: "store the secret Agent Vault sends",
          pair: "allow one project to message another",
        },
        unknown: "Could not check everything",
        rulesBroken_one: "{{count}} project rule does not work",
        rulesBroken_other: "{{count}} project rules do not work",
        on: "On",
        onThreads_one: "On · {{count}} open thread",
        onThreads_other: "On · {{count}} open threads",
        agentsOff: "Optional: agents set up schedules for their own project",
        agentsOn_one: "On in {{count}} project",
        agentsOn_other: "On in {{count}} projects",
        notReachable: "Messages are not reachable, so agents cannot set one up",
        noThreads: "No threads in the last {{days}} days",
        threadCounts: "{{open}} open · {{finished}} finished",
        threadsFailed_one: "{{count}} thread failed",
        threadsFailed_other: "{{count}} threads failed",
        threadsUnread: "Could not read the threads",
        opensTab: "Opens the {{tab}} tab",
        opensThreads: "Opens the threads screen",
      },
      pill: {
        off: "Off",
        working: "All good",
        waiting: "Waiting",
        unfinished: "Not finished",
        doubt: "Needs a look",
        problem: "Needs attention",
        checking: "Checking",
      },
      agentSchedules: {
        offMessages: "Off: messages between projects are off.",
        offProjects: "Off: no project allows it.",
        on_one: "On in {{count}} project.",
        on_other: "On in {{count}} projects.",
      },
      messages: {
        short: "Optional: lets agents in projects that run apart message each other, through Agent Vault.",
        guide: "How to set it up",
        guideHint: "Step by step in the README, Agent Vault included.",
        guideLink: "Open the guide",
        more: "What it is for and what it needs",
        less: "Hide",
        what:
          "An agent in one project can send a message to another project and get replies, only between the pairs of " +
          "projects you allow. Switchboard starts a new agent in the receiving project for each message.",
        who:
          "For projects that run apart, in separate containers or as separate users. If you did not set that up on " +
          "purpose, leave this off: agents that share one user can already reach each other through Paseo's own tools.",
        needs:
          "It needs Infisical Agent Vault, a proxy that adds secrets to agents' requests so the agents never see them, " +
          "a protected network path from it to Switchboard, and a service token. The checklist shows what is missing.",
        info:
          "While on, every agent Paseo starts gets a badge, a secret that proves which agent is asking, and Switchboard " +
          "listens on the address and port below for requests that come through Agent Vault. Agents already open get " +
          "their badge only when Paseo opens them again. The README explains the network path.",
        switchLabel: "Messages between projects",
        switchHint:
          "Without Agent Vault, a separate program, leave this off: your settings stay for later and tidying up runs " +
          "works either way.",
        checklistTitle: "What it needs",
        setup: "Listener setup",
        setupHint: "Listen address, listen port, address for agents and requests per hour.",
        setupLocked: "Save or discard your changes before you hide them.",
        show: "Show",
        hide: "Hide",
        listenAddress: "Listen address",
        listenAddressHint:
          "Where Agent Vault reaches Switchboard. Use 127.0.0.1 when Agent Vault's proxy runs on this computer. " +
          "Otherwise use this computer's address in an encrypted tunnel (for example WireGuard or Tailscale), never one " +
          "on a shared network, and never 0.0.0.0 or ::.",
        listenPort: "Listen port",
        agentAddress: "Address for agents",
        agentAddressHint:
          "Where agents send their requests through Agent Vault. Leave it empty to use the listen address and port; " +
          "set it when Agent Vault reaches Switchboard under another address.",
        rate: "Requests per hour",
        rateHint:
          "How many requests one project's agents may make in any hour, refused ones included; 6 by default. More get " +
          "turned away until the hour is over. A restart of the plugin starts counting anew.",
        listener: "Listener",
        token: "Service token",
        tokenInfo:
          "A secret you choose and set both here and in Agent Vault, which adds it to every request to Switchboard. " +
          "Switchboard stores only a fingerprint of it (SHA-256) on this computer and never shows it again.",
        tokenSet: "Stored",
        tokenNotSet: "Not stored yet",
        tokenUnusable: "The plugin's private folder cannot be used; see the plugin log.",
        tokenHelp:
          "Any long random text works, for example 32 characters from a password manager. Enter the same text in Agent " +
          "Vault for Switchboard; the guide above shows where.",
        tokenInput: "Token",
        tokenReplaceInput: "New token",
        tokenStore: "Store the token",
        tokenReplace: "Replace the stored token",
        tokenStoreAction: "Store",
        tokenReplaceAction: "Replace",
        tokenNotStored: "Not stored",
      },
      agentSchedulesPart: {
        short: "Agents may set up schedules for their own project",
        more: "What it does and needs",
        less: "Hide",
        what:
          "An agent can set up a schedule for its own project, for example a daily check, within the limits you set per " +
          "project. Each new schedule sends you a push, and its runs are tidied up like your own.",
        needs:
          "Like messages, it is for projects that run apart: agents that share one user can already set up schedules " +
          "through Paseo's own tools. It needs Messages between projects, and you switch it on per project under " +
          "Projects. Agents there learn at start how to set one up, only when you ask: ask one in your own words. " +
          "An agent already open learns it once Paseo opens it again.",
      },
      projects: {
        title: "Projects",
        what:
          "Optional: only needed for messages between projects and schedules set by agents; everything here starts off. " +
          "Per project: which projects its agents may message, and whether they may set up schedules. Open one with Edit.",
        ruleBroken: "A rule of this project cannot work; open it with Edit to see why.",
        dialogIntro:
          "Optional: change something here only if this project's agents should message other projects or set up their " +
          "own schedules. Tidying up runs needs nothing here.",
        info:
          "Rules are stored by project ID: a project removed from Paseo and added again needs its rules again. Rules for " +
          "messages are edited in the sending project.",
      },
      pairs: {
        title: "Messages from and to this project",
        info:
          "An agent in this project may message a project it has a rule for. Switchboard then starts a new agent in that " +
          "project's root with the provider, model and mode of the rule; nothing in the message changes them.",
        agent: "The agent started there: {{provider}}, model {{model}}, mode {{mode}}.",
        archived: "It is archived once it marks its answer done.",
        sameProject: "Messages within this project",
        sameProjectHint:
          "Off by default. While on, an agent here may message another agent here, under a rule to this project " +
          "itself, for example when agents of one project work in separate containers. Off also stops replies on " +
          "threads within the project.",
        archiveWhenDone: "Archive when done",
        archiveWhenDoneHint:
          "Off by default. While on, the agent started for a message is archived once it marks its answer as final " +
          "(done) and has finished writing it. While off, it stays open until you archive it.",
        provider: "Provider",
        providerHint: "The AI service the agent started for a message uses.",
        model: "Model",
        mode: "Mode",
        modeHint:
          "What the started agent may do on its own, in this provider's modes. Plan, the default, lets it read and " +
          "plan but not change files.",
        instructions: "What agents here are told",
        instructionsHint:
          "Agents in this project get this text with their instructions; it is for them, you need not do anything with " +
          "it. It holds no secrets, only the names of the variables that hold them.",
        instructionsNone:
          "Agents here get no text: messages between projects are off, no address for agents is set, or no allowed rule " +
          "starts or ends here and the project does not allow schedules set by agents.",
        instructionsUnread: "The text could not be read.",
        addMore: "Allow messages to another project",
        addLess: "Hide",
        showText: "Show the text",
        hideText: "Hide the text",
      },
      rules: {
        title: "Schedules set by agents",
        info:
          "While this switch is on (and Messages between projects is on), agents of this project may set up schedules " +
          "for it through Switchboard: in the project's root, at most the cap at a time, no two runs closer than the " +
          "minimum interval, always ending within the maximum expiry, and only with a provider, model and mode approved " +
          "here. Each new schedule sends you a push.",
        switchHint:
          "Off by default. Needs Messages between projects on. Off stops new schedules here, not those already set up; " +
          "delete those below.",
        cap: "Schedules at a time",
        capHint: "How many schedules agents may have here at once; {{value}} by default.",
        interval: "Minimum interval in minutes",
        intervalHint: "No two runs of a schedule closer than this; {{value}} by default.",
        expiry: "Maximum expiry in days",
        expiryHint: "Every schedule must end within this; {{value}} by default.",
        noneApproved: "Nothing approved",
        noneApprovedHint: "Agents cannot set up schedules here until you approve a provider, model and mode.",
        modeHint: "What a run's agent may do on its own. There is no default here.",
        listInfo:
          "Schedules agents of this project set up through Switchboard, as Paseo lists them now. Their runs are tidied " +
          "up like your own, with a push for each report, until the schedule ends or you delete it. Delete removes a " +
          "schedule from Paseo; switching the project off does not stop its schedules.",
        offHere: "keeps running: this project no longer allows new schedules set by agents",
        pushHint: "On by default. Off: no push for its reports; its runs are tidied up either way.",
        expires: "ends {{date}}",
      },
      checklist: {
        done: "Done",
        todo: "To do",
        unknown: "Unknown",
        on: "Switched on",
        onTodo: "Switch it on above; the setup then appears below.",
        listener: "Listener running",
        listenerTodo: "Enter the listen address and port below, then press Save.",
        listenerFails: "The saved address is not listening, for example because the port is in use; see the plugin log.",
        address: "Address for agents",
        addressDone: "Agents send to {{url}}.",
        addressTodo: "Enter the listen address and port, or an address for agents, in the setup below.",
        token: "Service token stored",
        tokenTodo: "Make up a long secret, store it below, and give Agent Vault the same secret for Switchboard.",
        tokenUnread: "Whether a token is stored could not be read.",
        pair: "A pair of projects allowed",
        pairDone_one: "{{count}} pair active.",
        pairDone_other: "{{count}} pairs active.",
        pairTodo: "In the Advanced tab, open a project and allow it to message another one.",
        pairUnknown: "The pair rules could not be checked.",
        checking: "Checking…",
      },
    },
  },
});

/** The page's texts resolved in the app's language: the `t` of `useTranslation(pageTexts)`. */
export type PageSay = ReturnType<typeof useTranslation<(typeof pageTexts.resources)["en"]>>["t"];

/** The IDs of the schedules the owner picked, blank ones left out. */
export const pickedIds = (values: Settings): string[] => values.schedules.map((s) => s.scheduleId).filter((id) => id.trim() !== "");

/**
 * Whether the schedule of `row` is an enabled schedule (GLOSSARY "Enabled schedule"): the owner switched it on, or it is
 * an agent schedule, whatever its project allows now.
 */
export function scheduleEnabled(values: Settings, row: ScheduleListRow): boolean {
  return row.agent || values.schedules.some((s) => s.scheduleId === row.id);
}

/**
 * The settings' schedule list once the push of schedule `row` is switched to `push`, and nothing else changed: an
 * owner's schedule keeps its entry; an agent schedule is listed with push off while its push is off, and not at all
 * once it is on (GLOSSARY "Enabled schedule").
 */
export function pushChange(
  schedules: readonly ScheduleEntry[],
  row: { id: string; agent: boolean },
  push: boolean,
): ScheduleEntry[] {
  if (row.agent && push) return schedules.filter((s) => s.scheduleId !== row.id);
  const listed = schedules.some((s) => s.scheduleId === row.id);
  if (row.agent && !listed) return [...schedules, { scheduleId: row.id, push }];
  return schedules.map((s) => (s.scheduleId === row.id ? { ...s, push } : s));
}

/** Whether the push of schedule `scheduleId` is on: as its entry says, else on (an agent schedule without one). */
export const pushOn = (values: Settings, scheduleId: string): boolean => enabledSchedule(values, scheduleId)?.push ?? true;

/**
 * The settings once the owner switched schedule `scheduleId` on or off at `now`: it is listed with push on and when it was
 * switched on (GLOSSARY "Waiting for a first run"), or not at all; any "The prompt already has it" for it is dropped either way
 * (GLOSSARY "Silent confirmed").
 */
export function switchSchedule(values: Settings, scheduleId: string, on: boolean, now: Date): Settings {
  const listed = values.schedules.some((s) => s.scheduleId === scheduleId);
  const schedules = on
    ? listed
      ? values.schedules
      : [...values.schedules, { scheduleId, push: true, since: now.toISOString() }]
    : values.schedules.filter((s) => s.scheduleId !== scheduleId);
  const { [scheduleId]: _dropped, ...silentConfirmed } = values.silentConfirmed;
  return { ...values, schedules, silentConfirmed };
}

/**
 * The settings once the owner answered "The prompt already has it" for schedule `row` (GLOSSARY "Silent confirmed"): the start of its
 * newest run is kept for it; those of schedules not in `listed` (Paseo's list now) are dropped.
 */
export function confirmSilent(values: Settings, row: ScheduleListRow, listed: readonly { id: string }[]): Settings {
  if (row.lastRun === null) return values;
  const ids = new Set(listed.map((r) => r.id));
  const kept = Object.entries(values.silentConfirmed).filter(([id]) => ids.has(id) && id !== row.id);
  return { ...values, silentConfirmed: { ...Object.fromEntries(kept), [row.id]: row.lastRun.at } };
}

/** The values the hint below "The prompt already has it" names. */
export const CONFIRM_FACTS = { days: RUNS_BACK_DAYS } as const;

/**
 * Whether the owner's "The prompt already has it" for `row` still holds at `now`: the runs the list reads reach back to it, and none of
 * them that started later was silent. Before those runs, whether one was silent cannot be told.
 */
function silentConfirmed(values: Settings, row: ScheduleListRow, now: Date): boolean {
  if (!Object.hasOwn(values.silentConfirmed, row.id)) return false;
  const confirmed = Date.parse(values.silentConfirmed[row.id]!);
  if (!Number.isFinite(confirmed) || confirmed < now.getTime() - RUNS_BACK_MS) return false;
  return row.lastSilentAt === null || !(Date.parse(row.lastSilentAt) > confirmed);
}

/**
 * A doubt about schedule `row` while it is enabled under `values`, from the results of its newest runs, or null:
 * archived before Switchboard read it asks whether "Archive on finish" is still on (GLOSSARY "Schedule list"); a failed
 * last run says so; all five newest runs reported asks whether its prompt tells the agent to answer silent (GLOSSARY
 * "Silent"), unless the owner answered "The prompt already has it" and it still holds at `now` (GLOSSARY "Silent confirmed").
 * `confirm`: the page offers that answer.
 */
export function scheduleDoubt(
  row: ScheduleListRow,
  values: Settings,
  now: Date,
  say: ScheduleSay,
): { text: string; confirm: boolean } | null {
  const kind = doubtOf(row, values, now);
  if (kind === null) return null;
  return kind === "silent"
    ? { text: say("doubt.silent", { count: RECENT_RUNS }), confirm: true }
    : { text: say(`doubt.${kind}`), confirm: false };
}

/**
 * Whether enabled schedule `row` waits for its first run (GLOSSARY "Waiting for a first run"): the list has no run of it,
 * or its newest run started before the owner switched it on. Never while Paseo paused or finished it (no run is due),
 * and never when the list's runs could not be read (`runsRead` false: no run shows then).
 */
export function scheduleWaiting(row: ScheduleListRow, values: Settings, runsRead: boolean): boolean {
  if (!runsRead || row.status === "paused" || row.status === "completed" || !scheduleEnabled(values, row)) return false;
  if (row.lastRun === null) return true;
  const since = enabledSchedule(values, row.id)?.since;
  return since !== undefined && Date.parse(row.lastRun.at) < Date.parse(since);
}

/**
 * What the card of schedule `row` says while it waits for its first run (GLOSSARY "Waiting for a first run") and has no
 * doubt at `now`, or null: that a failed run sends no push (GLOSSARY "Push"), and for the owner's own schedule the two
 * steps in Paseo to do before it runs (an agent writes its own schedule's prompt).
 */
export function waitingView(
  row: ScheduleListRow,
  values: Settings,
  runsRead: boolean,
  now: Date,
  say: ScheduleSay,
): { text: string; remind: { title: string; lines: string[] } | null } | null {
  if (!scheduleWaiting(row, values, runsRead) || doubtOf(row, values, now) !== null) return null;
  return {
    text: say("row.waiting"),
    // The first two steps of setting up tidying up (`section.step1`, `section.step2`), one home for their words.
    remind: row.agent ? null : { title: say("row.remindTitle"), lines: [say("section.step1"), say("section.step2")] },
  };
}

/** What the page asks about schedule `row` while it is enabled under `values`, at `now`, or null. */
function doubtOf(row: ScheduleListRow, values: Settings, now: Date): "archive" | "error" | "silent" | null {
  if (!scheduleEnabled(values, row)) return null;
  const { recent } = row;
  if (recent[0] === "unchecked") return "archive";
  if (recent[0] === "error") return "error";
  if (recent.length < RECENT_RUNS || recent.some((result) => result !== "report")) return null;
  return silentConfirmed(values, row, now) ? null : "silent";
}

/**
 * The settings tabs in Paseo's order (GLOSSARY "Settings tabs"): one settings screen each. The overview keeps the ID of
 * the one screen before, so a route or link to it still opens. `title` is a key of `pageTexts`.
 */
export const SETTINGS_TABS = [
  { id: "settings", title: "tabs.overview", icon: "LayoutDashboard" },
  { id: "schedules", title: "tabs.schedules", icon: "CalendarClock" },
  { id: "messages", title: "tabs.messages", icon: "MessagesSquare" },
  { id: "projects", title: "tabs.projects", icon: "FolderKanban" },
] as const;
export type TabId = (typeof SETTINGS_TABS)[number]["id"];

/** The tab the push about a schedule an agent set up opens: the schedule list shows it. */
export const SCHEDULE_PUSH_TAB: TabId = "schedules";

/** This device's own settings for the page (GLOSSARY "Overview"): whether the welcome was hidden. Never on the host. */
export const deviceSettings = defineSettings({
  id: "device",
  scope: "device",
  version: 1,
  schema: z.object({ introDone: z.boolean().catch(false).default(false) }),
});

/** A task's state on the overview; the pill's word says it (`pill.*`). */
export type TaskState = "off" | "working" | "waiting" | "unfinished" | "doubt" | "problem" | "checking";

/** One tile of the overview: a task, or the threads; where pressing it goes, its state and one short line. */
export interface OverviewTile {
  id: "runs" | "messages" | "agentSchedules" | "threads";
  title: string;
  target: TabId | "threads";
  status: TaskState;
  line: string;
}

/** What the overview reads besides the settings: each as the page read it. */
export interface OverviewReads {
  schedules: Known<z.output<typeof schedulesRpc.output>>;
  /** The messages checklist while messages are on (`messagesChecklist`); not looked at while they are off. */
  checklist: readonly ChecklistItem[];
  /** How many pair rules have a note, so cannot work. */
  brokenRules: Known<number>;
  listener: Known<"listening" | "not-listening" | "off">;
  threads: Known<readonly ThreadRow[]>;
}

/** The overview's tiles (GLOSSARY "Overview"): one per task, and the threads while messages are on. */
export function overviewTiles(values: Settings, reads: OverviewReads, now: Date, say: PageSay): OverviewTile[] {
  const checking = say("tile.checking");
  const tile = (id: OverviewTile["id"], title: string, target: OverviewTile["target"]) => (status: TaskState, line: string): OverviewTile => ({
    id,
    title,
    target,
    status,
    line,
  });

  const runs = tile("runs", say("task.runs"), "schedules");
  const picked = pickedIds(values);
  const list = reads.schedules;
  // Without the list it is not known whether agents set up schedules, so Off needs it read too.
  const runsTile =
    list.state === "reading"
      ? runs("checking", checking)
      : list.state === "failed" || !list.value.listed
        ? runs("problem", say("tile.listUnread"))
        : (() => {
              const gone = unlistedIds(picked, list.value.schedules).length;
              if (gone > 0) return runs("problem", say("tile.unlisted", { count: gone }));
              // Enabled schedules (GLOSSARY "Enabled schedule"): those the owner picked and those agents set up.
              const enabled = list.value.schedules.filter((row) => scheduleEnabled(values, row)).length;
              if (enabled === 0) return runs("off", say("tile.noSchedule"));
              const tidied = say("tile.tidied", { count: enabled });
              const doubted = doubtedSchedules(values, list.value.schedules, now);
              if (doubted > 0) {
                const [only] = doubtsFirst(values, list.value.schedules, now);
                return runs(
                  "doubt",
                  doubted === 1 && only !== undefined
                    ? say("tile.oneNeedsLook", { tidied, name: only.name ?? only.id })
                    : say("tile.needsLook", { count: doubted, tidied }),
                );
              }
              const waiting = list.value.schedules.filter((row) => scheduleWaiting(row, values, list.value.runsRead));
              const [first] = waiting;
              if (first === undefined) return runs("working", tidied);
              return runs(
                "waiting",
                waiting.length === 1
                  ? say("tile.oneWaits", { tidied, name: first.name ?? first.id })
                  : say("tile.waits", { count: waiting.length, tidied }),
              );
            })();

  const messages = tile("messages", say("task.messages"), "messages");
  const open = reads.threads.state === "read" ? threadGroups(reads.threads.value).open.length : null;
  const broken = reads.brokenRules;
  const todo = reads.checklist.filter((item) => item.state === "todo");
  const left = todo.length;
  // The next step in everyday words (GLOSSARY "Overview"); how many more follow, if any.
  // "Last step" only when nothing else is open: an item still being read or unreadable may be one more.
  const notDone = reads.checklist.filter((item) => item.state !== "done").length;
  const next = (first: ChecklistItem) => {
    const step = say(`tile.step.${first.step}`);
    if (left > 1) return say("tile.nextStep", { step, more: left - 1 });
    return notDone === 1 ? say("tile.lastStep", { step }) : say("tile.nextOnly", { step });
  };
  // A listener with its address and port saved that does not listen was set up and stopped: broken, not unfinished.
  const stopped =
    values.listenAddress !== null && values.listenPort !== null && reads.listener.state === "read" && reads.listener.value === "not-listening";
  const messagesTile = !values.stage2Enabled
    ? messages("off", say("tile.off"))
    : stopped
      ? messages("problem", say("tile.notListening"))
      : left > 0
      ? messages("unfinished", next(todo[0]!))
      : reads.checklist.some((item) => item.state === "checking") || broken.state === "reading"
        ? messages("checking", checking)
        : reads.checklist.some((item) => item.state === "unknown") || broken.state === "failed"
          ? messages("problem", say("tile.unknown"))
          : broken.value > 0
            ? messages("problem", say("tile.rulesBroken", { count: broken.value }))
            : messages("working", open === null ? say("tile.on") : say("tile.onThreads", { count: open }));

  const agents = tile("agentSchedules", say("task.agentSchedules"), "projects");
  const allowing = stage3Projects(values).length;
  const agentsTile =
    !values.stage2Enabled || allowing === 0
      ? agents("off", say("tile.agentsOff"))
      : reads.listener.state === "reading"
        ? agents("checking", checking)
        : reads.listener.state === "failed"
          ? agents("problem", say("tile.unknown"))
          : reads.listener.value === "listening"
            ? agents("working", say("tile.agentsOn", { count: allowing }))
            : agents("problem", say("tile.notReachable"));

  // Threads only while messages work: next to an unfinished setup they would read as if it worked.
  if (messagesTile.status !== "working") return [runsTile, messagesTile, agentsTile];
  const threads = tile("threads", say("tile.threads"), "threads");
  const read = reads.threads;
  const threadsTile =
    read.state === "reading"
      ? threads("checking", checking)
      : read.state === "failed"
        ? threads("problem", say("tile.threadsUnread"))
        : (() => {
            const groups = threadGroups(read.value);
            const failed = groups.open.filter((row) => row.state === "error").length;
            if (failed > 0) return threads("doubt", say("tile.threadsFailed", { count: failed }));
            if (read.value.length === 0) return threads("working", say("tile.noThreads", { days: THREAD_DAYS }));
            return threads("working", say("tile.threadCounts", { open: groups.open.length, finished: groups.finished.length }));
          })();
  return [runsTile, messagesTile, agentsTile, threadsTile];
}

/** Paseo's schedules with those the page has a doubt about at `now` first, otherwise in Paseo's order. */
export function doubtsFirst<Row extends ScheduleListRow>(values: Settings, rows: readonly Row[], now: Date): Row[] {
  const doubted = (row: Row) => doubtOf(row, values, now) !== null;
  return [...rows.filter(doubted), ...rows.filter((row) => !doubted(row))];
}

/** How many of Paseo's schedules (`rows`) are enabled under `values` and have a doubt at `now`: the overview names them. */
export function doubtedSchedules(values: Settings, rows: readonly ScheduleListRow[], now: Date): number {
  return rows.filter((row) => doubtOf(row, values, now) !== null).length;
}

/** The steps of the messages checklist, in its order. */
export type ChecklistStep = "on" | "listener" | "address" | "token" | "pair";

/** One item of the messages checklist: done, to do, still being read, or not readable; and one sentence. */
export interface ChecklistItem {
  step: ChecklistStep;
  label: string;
  state: "done" | "todo" | "checking" | "unknown";
  hint: string;
}

/**
 * What messages between projects need, as a checklist (GLOSSARY "Messages checklist"): switched on, the listener
 * running, an address for agents, a service token stored and a pair of projects allowed by an active rule. Each item
 * not done says what to do; one still being read or not readable never counts as done.
 */
export function messagesChecklist(
  values: Settings,
  reads: { listener: Known<"listening" | "not-listening" | "off">; token: Known<boolean>; pairs: readonly RuleState[] },
  say: PageSay,
): ChecklistItem[] {
  const checking = say("checklist.checking");
  const item = (step: ChecklistStep, state: ChecklistItem["state"], hint: string): ChecklistItem => ({
    step,
    label: say(`checklist.${step}`),
    state,
    hint,
  });
  const known = <T,>(read: Known<T>, step: ChecklistStep, done: (value: T) => boolean, todo: string, unread: string): ChecklistItem =>
    read.state === "reading"
      ? item(step, "checking", checking)
      : read.state === "failed"
        ? item(step, "unknown", unread)
        : done(read.value)
          ? item(step, "done", "")
          : item(step, "todo", todo);
  const url = agentUrl(values);
  const active = reads.pairs.filter((rule) => rule.label === "Active").length;
  const pair: ChecklistItem =
    active > 0
      ? item("pair", "done", say("checklist.pairDone", { count: active }))
      : reads.pairs.some((rule) => rule.label === "Checking")
        ? item("pair", "checking", checking)
        : reads.pairs.some((rule) => rule.label === "Unknown")
          ? item("pair", "unknown", say("checklist.pairUnknown"))
          : item("pair", "todo", say("checklist.pairTodo"));
  return [
    values.stage2Enabled ? item("on", "done", "") : item("on", "todo", say("checklist.onTodo")),
    known(
      reads.listener,
      "listener",
      (state) => state === "listening",
      values.stage2Enabled && values.listenAddress !== null && values.listenPort !== null
        ? say("checklist.listenerFails")
        : say("checklist.listenerTodo"),
      LISTENER_UNREAD,
    ),
    url === null ? item("address", "todo", say("checklist.addressTodo")) : item("address", "done", say("checklist.addressDone", { url })),
    known(reads.token, "token", (set) => set, say("checklist.tokenTodo"), say("checklist.tokenUnread")),
    pair,
  ];
}

/** The icon of each pill tone, a Lucide name Paseo 0.18.2 and 0.20.3 both draw, so a state never rests on colour alone. */
const TONE_ICONS: Record<Tone, string> = {
  active: "Activity",
  success: "CircleCheck",
  warning: "CircleAlert",
  pending: "CircleDotDashed",
  danger: "CircleX",
  muted: "CircleDashed",
};

const HEX = /^#[0-9a-f]{6}$/i;

/** Whether the theme is dark: its base surface is a hex colour darker than mid grey (relative luminance below 0.5). */
function darkTheme(colors: PluginTheme["colors"]): boolean {
  if (!HEX.test(colors.surface0)) return false;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(colors.surface0.slice(i, i + 2), 16) / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 0.5;
}

/**
 * The colours and icon of a pill of `tone`, from the theme only, as GLOSSARY "Status pill" says.
 */
export function pillColors(tone: Tone, colors: PluginTheme["colors"]): { text: string; fill: string; border: string; icon: string } {
  const icon = TONE_ICONS[tone];
  const shell = { fill: colors.surface2, border: colors.border, icon };
  if (tone === "muted") return { text: colors.foregroundMuted, ...shell };
  // Paseo's accent is too dark for text in its dark theme, and plugins get no brighter one: the text colour instead.
  if (tone === "active") return { text: colors.foreground, ...shell };
  if (tone === "pending") return { text: colors.statusWarning, ...shell };
  const text = { success: colors.statusSuccess, warning: colors.statusWarning, danger: colors.statusDanger }[tone];
  if (!HEX.test(text)) return { text, ...shell };
  return { text, fill: `${text}${darkTheme(colors) ? "29" : "1f"}`, border: "transparent", icon };
}
