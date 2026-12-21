// Round 10, tools finding 11: run, build and size did all their work, then stopped on a missing output
// folder ("no such file or directory"). They now refuse first, as prove does.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const bin = `${root}/bin/openflow3d.mjs`;
const scenario = `${root}/examples/scenarios/distribution-centre.json`;

describe.skipIf(!distFresh())('an output in a folder that does not exist', () => {
  it.each([
    ['run', [scenario, '--csv', 'no-such-folder/kpis.csv'], '--csv'],
    ['build', [scenario, '-o', 'no-such-folder/page.html'], '-o'],
    ['size', ['--demand', '100', '--process', '30', '-o', 'no-such-folder/s.json'], '-o'],
  ])('%s refuses it before the work', async (cmd, args, option) => {
    const r = await runNode([bin, cmd, ...args], { cwd: root, timeout: 60_000 });
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`${option} no-such-folder/${args.at(-1)!.split('/')[1]}: the folder no-such-folder does not exist`);
    expect(r.out).toBe('');
  });
});
