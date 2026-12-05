// Seed and number of runs for the property tests. The default seed is fixed, so that `npm test`
// repeats exactly; `FC_SEED` and `FC_RUNS` set seed and runs for one call, for example
// `FC_SEED=7 FC_RUNS=1000 npm test`.
const DEFAULT_SEED = 45;
const DEFAULT_RUNS = 100;

export interface PropertyOptions {
  seed: number;
  numRuns: number;
}

export function propertyOptions(env: NodeJS.ProcessEnv = process.env): PropertyOptions {
  return {
    seed: integer(env, "FC_SEED", DEFAULT_SEED, -(2 ** 31), 2 ** 31 - 1),
    numRuns: integer(env, "FC_RUNS", DEFAULT_RUNS, 1, 1_000_000),
  };
}

/** The variable as a whole number within the bounds, the default when it is unset or empty; else the test fails. */
function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = /^-?[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got ${JSON.stringify(raw)}`);
  }
  return value;
}
