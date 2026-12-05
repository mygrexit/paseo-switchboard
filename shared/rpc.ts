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
