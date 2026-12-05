// Paseo's CLI, the only way a plugin reaches Paseo's schedules (spec #1 "Stage 3"). Called with
// `execFile`, never through a shell, with an argument list the caller builds from checked values,
// a time limit and a bounded output buffer. The environment is the plugin's own without
// `PASEO_AGENT_ID`, so the CLI can never fall back to an agent target.
import { execFile } from "node:child_process";

export interface CliLimits {
  /** Time limit for one CLI call; the call is killed after it. */
  cliMs: number;
  /** The most output read from one CLI call, per stream; more fails the call. */
  cliMaxBufferBytes: number;
}

export const DEFAULT_CLI_LIMITS: CliLimits = { cliMs: 30_000, cliMaxBufferBytes: 1024 * 1024 };

/** What a CLI call gave: its parsed JSON output, or why it failed in words safe for the log. */
export type CliResult = { ok: true; output: unknown } | { ok: false; why: CliFailure };

/** Why a CLI call failed. Never the CLI's message: it can repeat an argument, and a prompt is one. */
export type CliFailure =
  | { kind: "not-started"; code: string }
  | { kind: "timed-out"; ms: number }
  | { kind: "too-much-output" }
  | { kind: "exit"; code: number | null; signal: string | null; error: string | null }
  | { kind: "not-json" }
  /** JSON, but not in the shape the command gives. */
  | { kind: "unexpected-output" };

/** Paseo's error code from `{"error":{"code":…}}`, if the output carries one in the expected shape. */
function errorCode(output: string): string | null {
  try {
    const code = (JSON.parse(output) as { error?: { code?: unknown } } | null)?.error?.code;
    return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** The environment for the CLI: the plugin's own, without the agent ID Paseo sets for agents. */
function cliEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { PASEO_AGENT_ID: _agent, ...rest } = env;
  return rest;
}

/**
 * A text in the form the CLI receives it as an argument. Node passes arguments as UTF-8, which has
 * no unpaired surrogate: each one arrives as U+FFFD, and so it is here. A text an agent sent goes
 * through this once, before anything is built from it, so what the plugin keeps of a request and
 * what Paseo got cannot differ in this.
 */
export function asArgument(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
}

/** Runs `paseo <args>` and parses its `--json` output. Never rejects. */
export function runPaseo(args: readonly string[], env: NodeJS.ProcessEnv, limits: CliLimits): Promise<CliResult> {
  return new Promise((resolve) => {
    const done = (result: CliResult) => resolve(result);
    try {
      execFile(
        "paseo",
        [...args],
        {
          env: cliEnv(env),
          encoding: "utf8",
          shell: false,
          timeout: limits.cliMs,
          killSignal: "SIGKILL",
          maxBuffer: limits.cliMaxBufferBytes,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (error) {
            const failure = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; code?: unknown };
            if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return done({ ok: false, why: { kind: "too-much-output" } });
            if (typeof failure.code === "string") return done({ ok: false, why: { kind: "not-started", code: failure.code } });
            if (failure.killed === true && failure.signal === "SIGKILL") return done({ ok: false, why: { kind: "timed-out", ms: limits.cliMs } });
            return done({
              ok: false,
              why: {
                kind: "exit",
                code: typeof failure.code === "number" ? failure.code : null,
                signal: failure.signal ?? null,
                error: errorCode(stderr) ?? errorCode(stdout),
              },
            });
          }
          try {
            done({ ok: true, output: JSON.parse(stdout) as unknown });
          } catch {
            done({ ok: false, why: { kind: "not-json" } });
          }
        },
      );
    } catch (error) {
      // `execFile` throws for arguments it cannot pass at all, such as one with a NUL byte.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      done({ ok: false, why: { kind: "not-started", code: typeof code === "string" ? code : "unknown" } });
    }
  });
}
