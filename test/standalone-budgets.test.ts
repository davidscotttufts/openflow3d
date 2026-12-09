// Size budgets of the no-bundler scripts (scripts/standalone-budgets.mjs). The
// build fails a script over its budget; this test also warns, without failing,
// when one is within WARN_WITHIN KiB of it, so trimming starts before a
// feature is blocked.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { BUDGETS, WARN_WITHIN, budgetCheck } = await mod('../scripts/standalone-budgets.mjs');
const root = new URL('..', import.meta.url).pathname;

type Check = { file: string; gz: number; budget: number; headroom: number; over: boolean; close: boolean };

/** The warning for a script close to its budget, or null. */
function closeWarning(c: Check): string | null {
  return c.close ? `dist/standalone/${c.file} is ${c.gz.toFixed(1)} KiB gzipped: ${c.headroom.toFixed(1)} KiB under its ${c.budget} KiB budget (warning at ${WARN_WITHIN} KiB); trim it before adding more` : null;
}

describe('size budget checks', () => {
  it('measures headroom, and flags close and over', () => {
    const x = budgetCheck('scene.js', new Uint8Array(0));
    expect(x.budget).toBe(BUDGETS['scene.js']);
    expect(x.headroom).toBeCloseTo(x.budget - x.gz, 9);
    expect(x.over).toBe(false);
    expect(x.close).toBe(false);
    const at = (headroom: number): Check => ({ file: 'scene.js', gz: 280 - headroom, budget: 280, headroom, over: headroom < 0, close: headroom >= 0 && headroom < WARN_WITHIN });
    expect(closeWarning(at(WARN_WITHIN + 0.1))).toBeNull();
    expect(closeWarning(at(1.5))).toBe(`dist/standalone/scene.js is 278.5 KiB gzipped: 1.5 KiB under its 280 KiB budget (warning at ${WARN_WITHIN} KiB); trim it before adding more`);
  });
});

describe.skipIf(!distFresh())('dist/standalone scripts against their budgets', () => {
  it('each is within its budget; one within WARN_WITHIN KiB of it is a console warning, not a failure', () => {
    for (const file of Object.keys(BUDGETS)) {
      const c: Check = budgetCheck(file, readFileSync(`${root}dist/standalone/${file}`));
      expect(c.over, `${file}: ${c.gz.toFixed(1)} KiB gzipped, over its ${c.budget} KiB budget`).toBe(false);
      const w = closeWarning(c);
      if (w) console.warn(w);
    }
  }, 60_000);
});
