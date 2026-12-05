import {
  AGENT_SCHEDULE_BOUNDS,
  AGENT_SCHEDULE_DEFAULTS,
  RATE_LIMIT_MAX,
  type AgentScheduleRules,
  type Settings,
} from "../shared/settings";

/**
 * The typed values of the settings page as one draft. Pure, so it is tested without a UI; the page
 * locks its inputs while a save runs, so a draft never changes between the start and the end of a save.
 *
 * A draft holds only the text of fields typed since they were last saved or discarded. Nothing else is
 * kept: a field counts as changed while its text differs from the value saved now, so typing the saved
 * value back is no change, and a value saved elsewhere meanwhile shows through every field not typed.
 */

/** One of a project's stage-3 limits. */
export type Limit = "cap" | "minIntervalMinutes" | "maxExpiryDays";

/** A typed field: a listener setting, or a project's stage-3 limit as `limit@projectId`. */
export type Field = "listenAddress" | "listenPort" | "rateLimitPerHour" | `${Limit}@${string}`;

/** The listener's typed fields, in page order. */
export const LISTENER_FIELDS: readonly Field[] = ["listenAddress", "listenPort", "rateLimitPerHour"];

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
