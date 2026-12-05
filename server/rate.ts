// The request rate limit (spec #1 "Stage 2: endpoint", check 8 and "Rate limit"): a sliding window
// of one hour per sending project, held in memory only, so a restart resets it. It is the only state
// the listener keeps between requests.
import { RATE_LIMIT_MAX } from "../shared/settings";

/** The window: one hour. */
export const RATE_WINDOW_MS = 60 * 60 * 1000;

export function createRateWindow() {
  /** Per project ID: the times of its counted requests within the last hour, oldest first. */
  const seen = new Map<string, number[]>();

  /** Drops what left the window; a time ahead of `now` (a clock set back) stays counted. */
  function prune(now: number): void {
    for (const [project, times] of seen) {
      const kept = times.filter((time) => now - time < RATE_WINDOW_MS);
      if (kept.length === 0) seen.delete(project);
      else seen.set(project, kept);
    }
  }

  return {
    /**
     * Counts one request of `project` at `now` and returns how many of its requests, this one
     * included, fall within the last hour. Only the newest `RATE_LIMIT_MAX` are kept: no limit
     * needs more to decide.
     */
    count(project: string, now: number): number {
      prune(now);
      const times = seen.get(project) ?? [];
      times.push(now);
      if (times.length > RATE_LIMIT_MAX) times.splice(0, times.length - RATE_LIMIT_MAX);
      seen.set(project, times);
      return times.length;
    },
  };
}
