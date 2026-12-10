// Every limit of the plugin with its default, in one place. Tests set any of them through
// `PluginDeps.limits`; each module takes the ones it needs.

export interface Limits {
  /** Time for a client to send its headers to the listener. */
  headersTimeoutMs: number;
  /** Time for a client to send its whole request to the listener. */
  requestTimeoutMs: number;
  /** How often Node checks the two timeouts above. */
  checkIntervalMs: number;
  /** Idle time before a kept-alive connection to the listener is closed. */
  keepAliveTimeoutMs: number;
  /**
   * Time limit for one Paseo call: every read (`server/reads.ts`; stage 1's schedule list too) and every
   * write but an agent create. A call over it fails closed.
   */
  paseoCallMs: number;
  /** Time limit for creating an agent; an agent that appears later is archived. */
  paseoCreateMs: number;
  /** Time limit for one CLI call; the call is killed after it. */
  cliMs: number;
  /** The most output read from one CLI call, per stream; more fails the call. */
  cliMaxBufferBytes: number;
  /** Time limit for one RPC, all its calls together; below Paseo's 30 s limit for a plugin request. */
  rpcMs: number;
  /**
   * Time limit for the reads of the agent instructions, all together, in `agent.open.before`: an agent's
   * start waits at most this long for them, and gets no text when they take longer.
   */
  instructionsMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  headersTimeoutMs: 5_000,
  requestTimeoutMs: 10_000,
  checkIntervalMs: 1_000,
  keepAliveTimeoutMs: 1_000,
  paseoCallMs: 10_000,
  paseoCreateMs: 30_000,
  cliMs: 30_000,
  cliMaxBufferBytes: 1024 * 1024,
  rpcMs: 20_000,
  instructionsMs: 2_000,
};
