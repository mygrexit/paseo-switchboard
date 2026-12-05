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
