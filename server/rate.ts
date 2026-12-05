// The request rate limit (spec #1 "Stage 2: endpoint", check 8 and "Rate limit"): a sliding window
// of one hour per sending project, held in memory only, so a restart resets it. It is the only state
// the listener keeps between requests.
import { RATE_LIMIT_MAX } from "../shared/settings";

/** The window: one hour. */
export const RATE_WINDOW_MS = 60 * 60 * 1000;

/**
 * The most times kept per project: one more than the highest limit, so that a project over the
 * highest limit is still seen to be over it.
 */
const KEPT = RATE_LIMIT_MAX + 1;

/** A counted request: whether it is over a limit. The count itself stays in the window. */
export interface Counted {
  /** Whether the project's requests within the last hour, this one included, are more than `limit`. */
  over(limit: number): boolean;
}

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
     * Counts one request of `project` at `now`. Only the newest `KEPT` times are kept, so the count
     * is not handed out: it is compared here, with a limit of at most `RATE_LIMIT_MAX`.
     */
    count(project: string, now: number): Counted {
      prune(now);
      const times = seen.get(project) ?? [];
      times.push(now);
      if (times.length > KEPT) times.splice(0, times.length - KEPT);
      seen.set(project, times);
      const within = times.length;
      return { over: (limit) => within > limit };
    },
  };
}
