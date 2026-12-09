// Checks of the run options shared by replicateScenario, pairedComparison,
// compareScenarios and capacitySweep, so a bad seed list or duration is a clear
// error up front, not a silent 0-second run or a false "significant".
import { SCENARIO_LIMITS } from './limits.js';

const L = SCENARIO_LIMITS;

/** A seed must be a whole number from 0 to 2^32 − 1. */
export function checkSeed(seed: unknown, where: string): void {
  if (!(typeof seed === 'number' && Number.isInteger(seed) && seed >= 0 && seed <= L.maxSeed))
    throw new Error(`${where}: seed ${typeof seed === 'string' ? `"${seed}" is a string; it` : String(seed)} must be a whole number from 0 to ${L.maxSeed} (2^32 − 1)`);
}

/**
 * Replications need distinct seeds: the same seed twice is the same run twice,
 * which shrinks the confidence interval without adding information (and can
 * make a difference look significant when it is not).
 */
export function checkSeeds(seeds: unknown, where: string): void {
  if (!Array.isArray(seeds) || !seeds.length) throw new Error(`${where}: seeds must be a non-empty list of whole numbers`);
  const seen = new Set<number>();
  seeds.forEach((s, i) => {
    checkSeed(s, `${where}: seeds[${i}]`);
    if (seen.has(s)) throw new Error(`${where}: seed ${s} is given twice; replications need distinct seeds (the same seed repeats the same run, so the interval would be falsely narrow)`);
    seen.add(s);
  });
}

/** undefined, "shared" or "separate". */
export function checkStreams(streams: unknown, where: string): void {
  if (streams !== undefined && streams !== 'shared' && streams !== 'separate') throw new Error(`${where}: streams must be "shared" or "separate", not ${JSON.stringify(streams) ?? String(streams)}`);
}

/** undefined, or seconds > 0 and at most SCENARIO_LIMITS.maxDuration. */
export function checkDuration(duration: unknown, where: string): void {
  if (duration === undefined) return;
  if (!(typeof duration === 'number' && Number.isFinite(duration) && duration > 0))
    throw new Error(`${where}: duration must be a number of seconds > 0, not ${String(duration)}`);
  if (duration > L.maxDuration) throw new Error(`${where}: duration ${duration} s is more than the maximum of ${L.maxDuration} s (30 days)`);
}

/** undefined, or seconds ≥ 0 and (when the duration is known) less than it. */
export function checkWarmup(warmup: unknown, duration: number | undefined, where: string): void {
  if (warmup === undefined) return;
  if (!(typeof warmup === 'number' && Number.isFinite(warmup) && warmup >= 0)) throw new Error(`${where}: warmup must be a number of seconds ≥ 0, not ${String(warmup)}`);
  if (warmup > 0 && duration !== undefined && warmup >= duration) throw new Error(`${where}: warmup must be less than the duration (${duration} s), not ${warmup} s`);
}

/** undefined, or a confidence level the t table has: 0.9, 0.95 or 0.99. Checked before any run, so a bad level doesn't waste them. */
export function checkLevel(level: unknown, where: string): void {
  if (level !== undefined && level !== 0.9 && level !== 0.95 && level !== 0.99) throw new Error(`${where}: level must be 0.9, 0.95 or 0.99, not ${String(level)}`);
}
