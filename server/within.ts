// The one time limit for Paseo calls. Paseo has no way to cancel a call: a read is limited in `server/reads.ts`, a
// write through `timedWrite` in `server/writes.ts`, which states what happens when it completes after its limit.
import { requestError } from "./texts";

/** `promise`, or a rejection with the fixed time-limit error once `ms` have passed without an answer. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(requestError.timeLimit(ms)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
