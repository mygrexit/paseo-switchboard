import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** One schedule the owner enabled for stage 1, by Paseo schedule ID. */
export const scheduleSchema = z.object({
  scheduleId: z.string().trim().max(200),
  /** Push for report runs; on by default. */
  push: z.boolean().default(true),
  /**
   * When the owner switched it on (GLOSSARY "Waiting for a first run"); only the page reads it. A value that does not
   * parse is left out and never invalidates the whole document.
   */
  since: z.string().max(64).optional().catch(undefined),
});
export type ScheduleEntry = z.output<typeof scheduleSchema>;

/**
 * One allowed pair "from project → to project", by Paseo project ID, with the provider, model and
 * mode of the agent a message starts. Kept loose here so that an incomplete rule only allows nothing
 * and never invalidates the whole document; `pairRule` decides which rules count.
 */
export const pairSchema = z.object({
  fromProject: z.string().trim().max(200),
  toProject: z.string().trim().max(200),
  provider: z.string().trim().max(200),
  model: z.string().trim().max(200),
  /** The mode of the started agent; plan mode by default. */
  mode: z.string().trim().max(200).default("plan"),
  /**
   * Archive when done: archive the started agent once a reply of it said it is done and a turn of it then
   * completed (GLOSSARY "Archive when done"). Off by default; a value
   * other than `true` counts as off and never invalidates the whole document.
   */
  archiveWhenDone: z.boolean().catch(false).default(false),
});
export type PairRule = z.output<typeof pairSchema>;

/** The highest request rate limit the settings accept, per sending project and hour. */
export const RATE_LIMIT_MAX = 1000;

/** The bounds of a project's stage-3 rules; the settings screen checks them before saving. */
export const AGENT_SCHEDULE_BOUNDS = {
  cap: { min: 1, max: 20 },
  minIntervalMinutes: { min: 5, max: 7 * 24 * 60 },
  maxExpiryDays: { min: 1, max: 90 },
} as const;

/** One approved provider and mode of a project for agent schedules: `provider` is "provider/model". */
export const approvedSchema = z.object({
  provider: z.string().trim().max(200),
  mode: z.string().trim().max(200),
});
export type ApprovedProviderMode = z.output<typeof approvedSchema>;

const bounded = (bounds: { min: number; max: number }, fallback: number) =>
  z.number().int().min(bounds.min).max(bounds.max).default(fallback);

/** A project's stage-3 rules. Off, cap 3, 30 minutes, 30 days and nothing approved by default. */
export const agentScheduleRulesSchema = z.object({
  enabled: z.boolean().default(false),
  cap: bounded(AGENT_SCHEDULE_BOUNDS.cap, 3),
  minIntervalMinutes: bounded(AGENT_SCHEDULE_BOUNDS.minIntervalMinutes, 30),
  maxExpiryDays: bounded(AGENT_SCHEDULE_BOUNDS.maxExpiryDays, 30),
  allowed: z.array(approvedSchema).max(50).default([]),
});
export type AgentScheduleRules = z.output<typeof agentScheduleRulesSchema>;

/** The rules of a project without an entry: stage 3 off with the spec's defaults. */
export const AGENT_SCHEDULE_DEFAULTS: AgentScheduleRules = agentScheduleRulesSchema.parse({});

/**
 * The host settings document. Paseo sends it to every connected client, so it never holds a
 * secret.
 */
export const settingsSchema = z.object({
  schedules: z.array(scheduleSchema).max(500).default([]),
  /** The language of push texts. */
  pushLanguage: z.enum(["en", "de"]).default("en"),
  /** Stage 2: badges for agents and the listener. Off by default. */
  stage2Enabled: z.boolean().default(false),
  /**
   * The address and port the listener binds to. Kept loose here so that a bad value only keeps the
   * listener off (with a log entry) and never invalidates the whole document; the listener checks them.
   */
  listenAddress: z.string().trim().max(255).nullable().default(null),
  listenPort: z.number().nullable().default(null),
  /**
   * Stage 2: the address agents send their requests to through Agent Vault, as the agent instructions
   * name it; null for the listen address and port. Kept loose here; `agentUrl` decides what counts.
   */
  agentAddress: z.string().trim().max(255).nullable().default(null),
  /**
   * Stage 2: per project ID, whether an agent may message an agent in its own project (still only under
   * an A → A pair). All off by default. A value other than `true` counts as off and never
   * invalidates the whole document.
   */
  allowSameProject: z
    .record(z.string().max(200), z.boolean().catch(false))
    .refine((map) => Object.keys(map).length <= 500, "too many projects")
    .default({}),
  /** Stage 2: the allowed pairs. Empty by default, so no project can message another. */
  pairs: z.array(pairSchema).max(500).default([]),
  /** Stage 2: requests per sending project within any hour; every identified request counts. */
  rateLimitPerHour: z.number().int().min(1).max(RATE_LIMIT_MAX).default(6),
  /**
   * Stage 3: per project ID, whether and under which guard rails its agents may create schedules for
   * it. All off by default. An entry that does not parse counts as off and never invalidates the
   * whole document.
   */
  agentSchedules: z
    .record(
      z.string().max(200),
      agentScheduleRulesSchema.catch(() => ({ ...AGENT_SCHEDULE_DEFAULTS, allowed: [] })),
    )
    .refine((map) => Object.keys(map).length <= 500, "too many projects")
    .default({}),
  /**
   * Stage 1: per schedule ID, the owner's "The prompt already has it" to the settings page's question about silent, as the start of
   * the schedule's newest run then (GLOSSARY "Silent confirmed"). Only the page reads it. A value that does not parse
   * counts as nothing confirmed and never invalidates the whole document.
   */
  silentConfirmed: z
    .record(z.string().max(200), z.string().max(64))
    .refine((map) => Object.keys(map).length <= 500, "too many schedules")
    .catch({}),
});
export type PushLanguage = Settings["pushLanguage"];
export type Settings = z.output<typeof settingsSchema>;

export const settingsDefinition = defineSettings({
  id: "switchboard",
  scope: "host",
  version: 1,
  schema: settingsSchema,
});

/**
 * The entry that enables `scheduleId`, if any. An empty or blank ID enables nothing. The owner's own
 * entry wins, so an agent schedule's push is switched off by listing it with push off; an agent
 * schedule without an entry of the owner (`agentScheduleIds`: those Paseo's list showed with a valid
 * mark) is enabled with push on.
 */
export function enabledSchedule(
  settings: Settings,
  scheduleId: string,
  agentScheduleIds: ReadonlySet<string> = new Set(),
): ScheduleEntry | null {
  if (scheduleId.trim() === "") return null;
  const own = settings.schedules.find((s) => s.scheduleId === scheduleId);
  if (own) return own;
  return agentScheduleIds.has(scheduleId) ? { scheduleId, push: true } : null;
}

/** A project's stage-3 rules while its switch is on, else null. Only the value `true` turns it on. */
export function agentScheduleRules(settings: Settings, projectId: string): AgentScheduleRules | null {
  if (projectId === "" || !Object.hasOwn(settings.agentSchedules, projectId)) return null;
  const rules = settings.agentSchedules[projectId]!;
  return rules.enabled === true ? rules : null;
}

/** The project IDs the settings hold anything for: a pair rule from or to it, an own-project entry, a stage-3 entry. */
export function projectsWithSettings(values: Settings): Set<string> {
  return new Set([
    ...values.pairs.flatMap((rule) => [rule.fromProject, rule.toProject]),
    ...Object.keys(values.allowSameProject),
    ...Object.keys(values.agentSchedules),
  ]);
}

/** A project's stage-3 rules while stage 3 is on for it: stage 2 on and the project's switch on; else null. */
export function stage3Rules(settings: Settings, projectId: string): AgentScheduleRules | null {
  return settings.stage2Enabled ? agentScheduleRules(settings, projectId) : null;
}

/** "provider/model": a provider name, a slash and a model, no whitespace, nothing that reads as an option. */
const PROVIDER_MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[^\s/-]\S*$/;
/** A mode ID: no whitespace, nothing that reads as an option. */
const MODE_ID = /^[A-Za-z0-9]\S*$/;

/** Whether an approved provider and mode is complete. An incomplete one approves nothing. */
export function approvedComplete(entry: ApprovedProviderMode): boolean {
  return PROVIDER_MODEL.test(entry.provider) && MODE_ID.test(entry.mode);
}

/** Whether `provider` and `mode` are exactly a complete entry on the approved list. There is no default mode. */
export function providerModeApproved(rules: AgentScheduleRules, provider: string, mode: string): boolean {
  return rules.allowed.some((entry) => approvedComplete(entry) && entry.provider === provider && entry.mode === mode);
}

/** Whether the owner switched on messages within `projectId`. Off unless set to exactly `true`. */
export function sameProjectAllowed(settings: Settings, projectId: string): boolean {
  return Object.hasOwn(settings.allowSameProject, projectId) && settings.allowSameProject[projectId] === true;
}

/**
 * The one rule that allows `fromProject` → `toProject`, or null. Fails closed: a rule with an empty
 * field, a provider containing "/" (Paseo reads "provider/model"), or two rules for the same pair
 * allow nothing. A pair within one project needs its rule and the project's own-project switch;
 * both are decided here so that new messages and replies cannot disagree.
 */
export function pairRule(settings: Settings, fromProject: string, toProject: string): PairRule | null {
  if (fromProject === "" || toProject === "") return null;
  if (fromProject === toProject && !sameProjectAllowed(settings, fromProject)) return null;
  const rules = settings.pairs.filter((rule) => rule.fromProject === fromProject && rule.toProject === toProject);
  if (rules.length !== 1) return null;
  const rule = rules[0]!;
  if (rule.provider === "" || rule.provider.includes("/") || rule.model === "" || rule.mode === "") return null;
  return rule;
}

/**
 * An address for agents as a plain origin (`http` or `https`, a host, a port at most; no user, path, query
 * or fragment), or null when `text` is not one.
 */
export function agentOrigin(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  if (url.pathname !== "/" || /[?#]$/.test(text.trim())) return null;
  return url.origin;
}

/**
 * The address the agent instructions name (GLOSSARY "Address for agents"): the address for agents when
 * set, else `http://` with the listen address and port; null when the one that applies is not complete or
 * not a plain origin.
 */
export function agentUrl(values: Settings): string | null {
  if (values.agentAddress !== null && values.agentAddress !== "") return agentOrigin(values.agentAddress);
  const { listenAddress, listenPort } = values;
  if (listenAddress === null || listenAddress === "" || listenPort === null) return null;
  return agentOrigin(`http://${listenAddress.includes(":") ? `[${listenAddress}]` : listenAddress}:${listenPort}`);
}
