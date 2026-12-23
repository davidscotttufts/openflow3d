import { describe, expect, it } from 'vitest';
import { validateScenario } from '../src/scenario/index.js';

// Found by test/fuzz-scenario.test.ts: an object whose toString isn't a function made String() throw inside the
// validator, which must return issues instead.
describe('validateScenario with values that cannot be turned into text', () => {
  const odd = { toString: false } as unknown;
  it('reports, not throws, on such a node type, kind or utilisation', () => {
    for (const s of [
      { nodes: [{ id: 'a', type: odd }] },
      { nodes: [{ id: 'a', type: 'fleet', kind: odd }] },
      { nodes: [{ id: 'a', type: 'source' }], kpis: [{ utilisation: odd }] },
    ]) expect(Array.isArray(validateScenario(s))).toBe(true);
  });
});
