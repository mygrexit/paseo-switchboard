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
 * The host settings document. Paseo sends it to every connected client, so it never holds a
 * secret.
 */
export const settingsSchema = z.object({
  schedules: z.array(scheduleSchema).max(500).default([]),
  /** The language of push texts. */
  pushLanguage: z.enum(["en", "de"]).default("en"),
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
