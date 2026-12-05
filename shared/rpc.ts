import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The schedule IDs on visible (non-archived, non-background) run agents, sorted, each once. */
export const seenSchedulesRpc = defineRpc({
  name: "switchboard.seen-schedules",
  input: z.object({}),
  output: z.object({ scheduleIds: z.array(z.string()) }),
});

/** Whether a service token is set, and whether the private folder can hold one. Never the token. */
export const tokenStatusRpc = defineRpc({
  name: "switchboard.token.status",
  input: z.object({}),
  output: z.object({ set: z.boolean(), usable: z.boolean() }),
});

/**
 * Sets or replaces the service token. The token travels in this call only: the server stores its
 * SHA-256 hash in the private folder and never sends it back or logs it.
 */
export const setTokenRpc = defineRpc({
  name: "switchboard.token.set",
  input: z.object({ token: z.string().trim().min(1).max(4096) }),
  output: z.object({ set: z.literal(true) }),
});

/** Why the stage-2 listener is not listening; `missing`, `address` and `port` are the listener's `TargetProblem`. */
const NOT_LISTENING_REASONS = [
  "store-refused",
  "settings-unread",
  "settings-invalid",
  "missing",
  "address",
  "port",
  "bind-failed",
  "apply-failed",
] as const;

/**
 * The stage-2 listener as the plugin last applied the settings: off, listening on an address and
 * port, or not listening for one reason (a failed bind with the system error code only, never an
 * error message). Read from memory; `text` is the fixed line the settings screen shows.
 */
export const listenerStatusRpc = defineRpc({
  name: "switchboard.listener.status",
  input: z.object({}),
  output: z.discriminatedUnion("state", [
    z.object({ state: z.literal("off"), text: z.string() }),
    z.object({ state: z.literal("listening"), address: z.string(), port: z.number().int(), text: z.string() }),
    z.object({ state: z.literal("not-listening"), reason: z.enum(NOT_LISTENING_REASONS), code: z.string().nullable(), text: z.string() }),
  ]),
});

/**
 * Paseo's lists for the pair rules on the settings screen: the projects (by project ID), sorted by
 * name, and the enabled providers with their models and modes, read through the host's Paseo API.
 */
export const listsRpc = defineRpc({
  name: "switchboard.lists",
  input: z.object({}),
  output: z.object({
    projects: z.array(z.object({ projectId: z.string(), name: z.string(), rootPath: z.string() })),
    providers: z.array(
      z.object({
        provider: z.string(),
        label: z.string(),
        models: z.array(z.object({ id: z.string(), label: z.string(), isDefault: z.boolean() })),
        modes: z.array(z.object({ id: z.string(), label: z.string() })),
      }),
    ),
  }),
});
export type Lists = z.output<typeof listsRpc.output>;

/**
 * The agent schedules the plugin recorded (stage 3), oldest first, with name, cron, time zone, next
 * run and status from Paseo's list; whether the private folder that holds them can be used; and
 * whether Paseo's list could be read (if not, Paseo's fields are null). Never a prompt: the plugin
 * does not keep one and reads none.
 */
export const agentSchedulesRpc = defineRpc({
  name: "switchboard.agent-schedules",
  input: z.object({}),
  output: z.object({
    schedules: z.array(
      z.object({
        id: z.string(),
        projectId: z.string(),
        createdBy: z.string(),
        created: z.string(),
        expiresAt: z.string(),
        name: z.string().nullable(),
        cron: z.string().nullable(),
        timezone: z.string().nullable(),
        nextRunAt: z.string().nullable(),
        status: z.string().nullable(),
      }),
    ),
    usable: z.boolean(),
    listed: z.boolean(),
  }),
});
export type AgentScheduleRow = z.output<typeof agentSchedulesRpc.output>["schedules"][number];

/** Deletes one recorded agent schedule through Paseo's CLI and removes its entry. Any other ID is refused. */
export const deleteAgentScheduleRpc = defineRpc({
  name: "switchboard.agent-schedules.delete",
  input: z.object({ id: z.string().min(1).max(200) }),
  output: z.object({ deleted: z.literal(true) }),
});

/**
 * Notes on the owner's enabled schedules: whether Paseo's schedule list (`paseo schedule ls`) was
 * read, and the IDs of the owner's `schedules` list it does not contain (none when it was not read).
 * Schedule IDs only: nothing else of Paseo's list, and never a prompt.
 */
export const scheduleNotesRpc = defineRpc({
  name: "switchboard.schedule-notes",
  input: z.object({}),
  output: z.object({ listed: z.boolean(), unlisted: z.array(z.string()) }),
});
