import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** One schedule the owner enabled for stage 1, by Paseo schedule ID. */
export const scheduleSchema = z.object({
  scheduleId: z.string().trim().max(200),
  /** Push for report runs; on by default. */
  push: z.boolean().default(true),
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
});
export type PairRule = z.output<typeof pairSchema>;

/** The highest request rate limit the settings accept, per sending project and hour. */
export const RATE_LIMIT_MAX = 1000;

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
  listenPort: z.number().int().nullable().default(null),
  /**
   * Stage 2: per project ID, whether a chat may message a chat in its own project (still only under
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
});
export type PushLanguage = Settings["pushLanguage"];
export type Settings = z.output<typeof settingsSchema>;

export const settingsDefinition = defineSettings({
  id: "switchboard",
  scope: "host",
  version: 1,
  schema: settingsSchema,
});

/** The entry that enables `scheduleId`, if any. An empty or blank ID enables nothing. */
export function enabledSchedule(settings: Settings, scheduleId: string): ScheduleEntry | null {
  if (scheduleId.trim() === "") return null;
  return settings.schedules.find((s) => s.scheduleId === scheduleId) ?? null;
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
