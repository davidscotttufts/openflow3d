// Round 10, breaks no test noticed: removing the `<` escape in a built page's data, and the CLI's own check
// for a seed given twice.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const mod = (m: string) => import(m) as Promise<any>;

describe.skipIf(!distFresh())('a built page with a name that closes its script', () => {
  it('keeps the page whole: no "</script" with a space, which ends a script in HTML without any ">"', async () => {
    const { buildScenePage } = await mod(`${root}/bin/build-scene.mjs`);
    const { readFileSync } = await mod('node:fs');
    const scenario = JSON.parse(readFileSync(`${root}/examples/scenarios/distribution-centre.json`, 'utf8'));
    const { html } = buildScenePage({ scenario: { ...scenario, name: 'Hall </script x<!-- one' } });
    expect(html).not.toMatch(/<\/script\s/i);
    expect(html).not.toContain('x<!-- one');
    expect(html).toContain('Hall \\u003c/script x\\u003c!-- one');
  });
});

describe.skipIf(!distFresh())('--seeds with a seed given twice', () => {
  it('is refused by the CLI, naming the option, before any run', async () => {
    const r = await runNode([`${root}/bin/openflow3d.mjs`, 'prove', `${root}/examples/scenarios/distribution-centre.json`, '--seeds', '3,1,3'], { cwd: root, timeout: 60_000 });
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('--seeds: seed 3 is given twice; replications need distinct seeds (the same seed repeats the same run, so the interval would be falsely narrow)');
  });
});
