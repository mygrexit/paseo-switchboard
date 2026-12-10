import {
  AGENT_SCHEDULE_BOUNDS,
  AGENT_SCHEDULE_DEFAULTS,
  agentOrigin,
  agentScheduleRules,
  pairRule,
  projectsWithSettings,
  RATE_LIMIT_MAX,
  sameProjectAllowed,
  type AgentScheduleRules,
  type PairRule,
  type Settings,
} from "../shared/settings";
import { defineTranslations, type useTranslation } from "@getpaseo/plugin/client";
import type { ScheduleListRow, ThreadRow } from "../shared/rpc";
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
const LIMIT_LABELS: Record<Limit, string> = { cap: "Cap", minIntervalMinutes: "Minimum interval", maxExpiryDays: "Maximum expiry" };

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
  const count = recorded === null ? `cap ${rules.cap}` : `${recorded} of ${rules.cap}`;
  return [
    `may message ${namesOf(to, projectId, name)}`,
    `receives from ${namesOf(from, projectId, name)}`,
    `own project ${own ? "on" : "off"}`,
    `schedules ${agentScheduleRules(values, projectId) !== null ? "on" : "off"}, ${count}`,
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
  stage2: `${REPOSITORY}#stage-2-messages-between-projects-off-by-default`,
  stage3: `${REPOSITORY}#stage-3-schedules-created-by-agents-off-by-default`,
} as const;

/** The projects whose stage-3 switch is on, as `agentScheduleRules` reads them; stage 3 also needs stage 2 on. */
export const stage3Projects = (values: Settings): string[] =>
  Object.keys(values.agentSchedules).filter((projectId) => agentScheduleRules(values, projectId) !== null);

/** The stage-3 row's state: "off, stage 2 is off", "off, no project has it on" or "on in N projects". */
export function stage3State(values: Settings): string {
  if (!values.stage2Enabled) return "off, stage 2 is off";
  const n = stage3Projects(values).length;
  return n === 0 ? "off, no project has it on" : `on in ${n} project${n === 1 ? "" : "s"}`;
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
export const STAGE2_OFF = "Stage 2 is off.";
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
    return notActive(forPair > 1 ? "Several rules for this pair allow nothing." : "The rule is incomplete.");
  }
  if (listener.state === "reading" || notes.state === "reading") return { tone: "muted", label: "Checking", reason: null };
  if (listener.state === "failed") return { tone: "muted", label: "Unknown", reason: LISTENER_UNREAD };
  if (listener.value !== "listening") return notActive("The listener is not listening.");
  if (notes.state === "failed") return { tone: "muted", label: "Unknown", reason: "The rule could not be checked." };
  if (notes.value.length > 0) return notActive(null);
  return { tone: "success", label: "Active", reason: null };
}

/** The threads screen's texts (GLOSSARY "Threads screen"), resolved in the Paseo app's language; English only. */
export const threadTexts = defineTranslations({
  resources: {
    en: {
      screen: {
        title: "Switchboard threads",
        open: "Open threads",
        noneOpen: "No open threads in the last 7 days.",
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
      state: { working: "Working", waiting: "Waiting", done: "Done", error: "Error", archived: "Archived" },
    },
  },
});

/** The threads screen's texts resolved in the app's language: the `t` of `useTranslation(threadTexts)`. */
export type ThreadSay = ReturnType<typeof useTranslation<(typeof threadTexts.resources)["en"]>>["t"];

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
  working: "success",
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
        title: "Schedules",
        info:
          "Every schedule in Paseo. For each one you switch on here, Switchboard reads its runs' first answers: a run " +
          "with nothing new is archived, with its workspace when no other agent works there; a run with a report stays " +
          "open and, with push on, sends you a push. Schedules created by agents follow their project's rules.",
        archiveLabel: "Archive on finish",
        archiveNote:
          'In Paseo, turn "Archive on finish" off for each schedule Switchboard tidies up. Otherwise Paseo archives ' +
          "every run itself, also those with a report, and Switchboard leaves them alone.",
        none: "Paseo lists no schedules.",
        unread: "Paseo's schedule list could not be read; see the plugin log.",
        runsUnread: "The runs could not be read, so projects and results are missing; see the plugin log.",
        enabled: "Switched on here",
        unlisted: "Switched on here, but Paseo does not list it.",
        remove: "Remove",
        readAgain: "Read the schedules again",
        refresh: "Refresh",
      },
      row: {
        tidy: "Switchboard tidies up",
        tidyHint: "Archives runs with nothing new.",
        push: "Push for reports",
        byAgent: "created by an agent",
        notRun: "not run yet",
        lastRun: "last run {{when}}",
        lastRunResult: "last run {{when}}: {{result}}",
        nextRun: "next run {{when}}",
        due: "next run due",
        paused: "paused",
        finished: "finished",
        minutesAgo: "{{count}} min ago",
        hoursAgo: "{{count}} h ago",
        daysAgo_one: "{{count}} day ago",
        daysAgo_other: "{{count}} days ago",
        inMinutes: "in {{count}} min",
        inHours: "in {{count}} h",
        inDays_one: "in {{count}} day",
        inDays_other: "in {{count}} days",
      },
      result: { report: "report", nothing: "nothing new", running: "running", error: "error" },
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
const RESULTS = { report: "result.report", nothing: "result.nothing", running: "result.running", error: "result.error" } as const;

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
  const heading = row.project === null ? name : `${name} · ${row.project.name ?? row.project.id}`;
  const hint = [cadenceInWords(row, deviceZone, say), lastRunText(row.lastRun, now, say), nextRunText(row, now, say)];
  if (row.agent) hint.push(say("row.byAgent"));
  return { heading, hint: hint.filter((part) => part !== null).join(" · ") };
}

/** The enabled schedule IDs (`enabled`) that Paseo's list (`listed`) does not show, once each, in order, none blank. */
export function unlistedIds(enabled: readonly string[], listed: readonly { id: string }[]): string[] {
  const shown = new Set(listed.map((row) => row.id));
  return [...new Set(enabled.filter((id) => id.trim() !== "" && !shown.has(id)))];
}
