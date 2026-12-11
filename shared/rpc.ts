import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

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

/**
 * Why the stage-2 listener is not listening; `missing`, `address` and `port` are the listener's
 * `TargetProblem`. The one list of reasons: the server's type is derived from it.
 */
export const NOT_LISTENING_REASONS = [
  "store-refused",
  "settings-unread",
  "settings-invalid",
  "missing",
  "address",
  "port",
  "bind-failed",
  "apply-failed",
] as const;

export type NotListeningReason = (typeof NOT_LISTENING_REASONS)[number];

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

/** Why a pair rule cannot work, as Paseo's lists show it now. */
export const PAIR_NOTE_KINDS = ["from-unlisted", "to-unlisted", "to-no-root", "provider-not-offered", "model-not-offered"] as const;
export type PairNoteKind = (typeof PAIR_NOTE_KINDS)[number];

/**
 * Each pair rule of the settings, in their order, with a note for every reason it cannot work,
 * checked against the lists `listsRpc` gives the form: a project Paseo does not list, a target
 * without a root path, a provider or model the form does not offer. Information only; fails when the
 * settings or Paseo's lists cannot be read, and then no rule has a note.
 */
export const pairNotesRpc = defineRpc({
  name: "switchboard.pair-notes",
  input: z.object({}),
  output: z.object({
    rules: z.array(
      z.object({
        rule: z.object({ fromProject: z.string(), toProject: z.string(), provider: z.string(), model: z.string(), mode: z.string() }),
        notes: z.array(z.object({ kind: z.enum(PAIR_NOTE_KINDS), text: z.string() })),
      }),
    ),
  }),
});
export type PairNotes = z.output<typeof pairNotesRpc.output>["rules"];

/** The most replies a thread takes. */
export const REPLY_LIMIT = 5;
/** How many days a thread takes replies, from the message. */
export const THREAD_DAYS = 7;

/** A message agent's state on the threads screen (GLOSSARY "Threads screen"). */
export const THREAD_STATES = ["working", "waiting", "done", "error", "archived"] as const;
/** An origin agent's state on the threads screen. */
export const ORIGIN_STATES = ["open", "archived", "gone", "unknown"] as const;

/**
 * The threads screen's read (GLOSSARY "Threads screen"): the threads of the last 7 days, newest first, each with
 * its message agent, projects (a name only while Paseo lists the project), origin agent, the record's
 * creation time, the replies left, whether it is done, and both agents' states. Never a message or reply
 * text. Fails when Paseo's agent list cannot be read completely or the private folder cannot be used.
 */
export const threadsRpc = defineRpc({
  name: "switchboard.threads",
  input: z.object({}),
  output: z.object({
    threads: z.array(
      z.object({
        agentId: z.string(),
        title: z.string().nullable(),
        fromProject: z.object({ id: z.string(), name: z.string().nullable() }),
        toProject: z.object({ id: z.string(), name: z.string().nullable() }),
        fromAgent: z.string(),
        created: z.string(),
        repliesLeft: z.number(),
        done: z.boolean(),
        state: z.enum(THREAD_STATES),
        origin: z.enum(ORIGIN_STATES),
      }),
    ),
  }),
});
export type ThreadRow = z.output<typeof threadsRpc.output>["threads"][number];

/**
 * The agent schedules (stage 3) as one `paseo schedule ls --json` shows them: every schedule whose mark
 * verifies, with the project its mark names (whether or not Paseo lists that project, the settings
 * name it or stage 3 is on for it), that Paseo has not completed, with name (without the mark), cron,
 * time zone, next run and status from the list, the expiry from the mark, and whether stage 3 is on
 * for the project now (`stage3On`); whether the private folder that holds the secret the marks are
 * signed with can be used; and whether Paseo's list could be read (if not, there are no rows). Fails
 * when the settings cannot be read; Paseo's project list is not read. Never a prompt: the plugin reads
 * none.
 */
export const agentSchedulesRpc = defineRpc({
  name: "switchboard.agent-schedules",
  input: z.object({}),
  output: z.object({
    schedules: z.array(
      z.object({
        id: z.string(),
        projectId: z.string(),
        expiresAt: z.string(),
        name: z.string().nullable(),
        cron: z.string().nullable(),
        timezone: z.string().nullable(),
        nextRunAt: z.string().nullable(),
        status: z.string().nullable(),
        stage3On: z.boolean(),
      }),
    ),
    usable: z.boolean(),
    listed: z.boolean(),
  }),
});
export type AgentScheduleRow = z.output<typeof agentSchedulesRpc.output>["schedules"][number];

/** Deletes one agent schedule, as Paseo's list shows it now with a valid mark, through Paseo's CLI. Any other ID is refused. */
export const deleteAgentScheduleRpc = defineRpc({
  name: "switchboard.agent-schedules.delete",
  input: z.object({ id: z.string().min(1).max(200) }),
  output: z.object({ deleted: z.literal(true) }),
});

/** How many of a schedule's newest runs the schedule list gives the results of; the page asks about silent once all reported. */
export const RECENT_RUNS = 5;

/** How many days back the schedule list reads runs: what is older is not seen, silent runs included. */
export const RUNS_BACK_DAYS = 35;
export const RUNS_BACK_MS = RUNS_BACK_DAYS * 24 * 60 * 60 * 1000;

/** A schedule's last run on the schedule list: when Paseo started it, and its result when one is known. */
const scheduleRun = z.object({ at: z.string(), result: z.enum(["report", "nothing", "running", "error", "unchecked"]).nullable() });
export type ScheduleRun = z.output<typeof scheduleRun>;

/**
 * The schedule list (GLOSSARY "Schedule list"): every schedule `paseo schedule ls --json` lists, in Paseo's order,
 * with its name (an agent schedule's without its mark), whether it is an agent schedule, its project, cadence, status,
 * next run, last run, the results of its last five runs, newest first, and when its newest silent run of those 35 days
 * started; whether the list was read (no schedules when not) and whether the runs were (no projects from runs and no
 * results when not). Never a prompt or a run's answer.
 */
export const schedulesRpc = defineRpc({
  name: "switchboard.schedules",
  input: z.object({}),
  output: z.object({
    listed: z.boolean(),
    runsRead: z.boolean(),
    schedules: z.array(
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        agent: z.boolean(),
        project: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
        cron: z.string().nullable(),
        timezone: z.string().nullable(),
        everyMs: z.number().nullable(),
        status: z.string().nullable(),
        nextRunAt: z.string().nullable(),
        lastRun: scheduleRun.nullable(),
        recent: z.array(scheduleRun.shape.result),
        lastSilentAt: z.string().nullable(),
      }),
    ),
  }),
});
export type ScheduleListRow = z.output<typeof schedulesRpc.output>["schedules"][number];

/**
 * A project's agent instructions (GLOSSARY "Agent instructions"): the text an agent opened in the project would get
 * now, or null when it gets none. It names the variables that hold the badge and the proxy, never their values.
 */
export const instructionsRpc = defineRpc({
  name: "switchboard.instructions",
  input: z.object({ projectId: z.string().max(200) }),
  output: z.object({ text: z.string().nullable() }),
});
