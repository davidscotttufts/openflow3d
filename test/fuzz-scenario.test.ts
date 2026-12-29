// Property-based fuzzing (fast-check) of the scenario format: the validator,
// the builder and the canonical form must cope with any input, not only the
// shapes the hand-written tests think of. A failing property prints the
// smallest input that breaks it and the seed to replay it with.
import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/scenario/fingerprint.js';
import { validateScenario } from '../src/scenario/validate.js';
import { breathe, runScenarioYielding } from './helpers/yielding.js';

const example = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8')) as Record<string, unknown>;

/** Replaces the value at one path of a scenario (a copy) with an arbitrary JSON value. */
function mutate(base: unknown, pick: number[], value: unknown): unknown {
  const copy = structuredClone(base) as Record<string, unknown>;
  let node: unknown = copy;
  for (let depth = 0; depth < pick.length; depth++) {
    if (node === null || typeof node !== 'object') break;
    const keys = Object.keys(node as object);
    if (keys.length === 0) break;
    const key = keys[pick[depth]! % keys.length]!;
    const child = (node as Record<string, unknown>)[key];
    if (depth === pick.length - 1 || child === null || typeof child !== 'object') {
      (node as Record<string, unknown>)[key] = value;
      break;
    }
    node = child;
  }
  return copy;
}

describe('scenario fuzzing (fast-check)', () => {
  it('the validator never throws, whatever it is given, and always answers with a list of issues', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (input) => {
        const issues = validateScenario(input);
        expect(Array.isArray(issues)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('the validator never throws on a real scenario with one value replaced', async () => {
    await fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 6 }), fc.jsonValue({ maxDepth: 2 }), (pick, value) => {
        expect(Array.isArray(validateScenario(mutate(example, pick, value)))).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('a mutated scenario the validator accepts builds and runs, or is refused with an Error, never a crash of another kind', async () => {
    const cases = await fc.sample(fc.tuple(fc.array(fc.nat(), { minLength: 1, maxLength: 6 }), fc.jsonValue({ maxDepth: 1 })), { numRuns: 60, seed: 20261223 });
    let ran = 0;
    for (const [pick, value] of cases) {
      const input = mutate(example, pick, value);
      if (validateScenario(input).length > 0) continue;
      ran++;
      try {
        await runScenarioYielding(input, { duration: 60 });
      } catch (err) {
        expect(err, `input path ${JSON.stringify(pick)} = ${JSON.stringify(value)}`).toBeInstanceOf(Error);
      }
      await breathe();
    }
    // Some mutations (names, colours, labels) leave a valid scenario: those must have run.
    expect(ran).toBeGreaterThan(0);
  });

  it('the canonical form does not depend on the order of keys', async () => {
    const shuffle = (v: unknown, seed: number): unknown => {
      if (Array.isArray(v)) return v.map((x, i) => shuffle(x, seed + i));
      if (v === null || typeof v !== 'object') return v;
      const entries = Object.entries(v as object);
      entries.sort((a, b) => ((a[0].length * 31 + seed) % 7) - ((b[0].length * 31 + seed) % 7) || (seed % 2 ? 1 : -1));
      return Object.fromEntries(entries.map(([k, x]) => [k, shuffle(x, seed + 1)]));
    };
    await fc.assert(
      fc.property(fc.jsonValue(), fc.nat(), (value, seed) => {
        expect(canonicalJson(shuffle(value, seed))).toBe(canonicalJson(value));
      }),
      { numRuns: 300 },
    );
  });
});
