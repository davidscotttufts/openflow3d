#!/usr/bin/env node
// Print every example scenario's KPIs (its own seed, up to one simulated hour),
// one line per file, from the built library (dist/). Default results must not
// change, so run it on main and on your change and diff the two (no `git stash`:
// see AGENTS.md; use a second worktree of main instead):
//
//   git worktree add ../of3d-main origin/main      # once; then npm ci && npm run build there
//   (cd ../of3d-main && node scripts/kpi-snapshot.mjs) > /tmp/kpis-before.txt
//   npm run build && node scripts/kpi-snapshot.mjs > /tmp/kpis-after.txt
//   diff /tmp/kpis-before.txt /tmp/kpis-after.txt     # must print nothing
//
// The last number on each line is the length of the metrics snapshot: a change
// in any counter, not only a KPI, usually shows there.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (!existsSync(`${root}dist/core/index.js`)) {
  console.error('kpi-snapshot: build first (npm run build)');
  process.exit(1);
}
const { Simulation, assertScenario, buildScenario } = await import('../dist/core/index.js');
const dir = `${root}examples/scenarios`;
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const spec = assertScenario(JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')));
  const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt, streams: spec.streams });
  const built = buildScenario(sim, spec);
  sim.run(Math.min(spec.duration ?? 3600, 3600));
  console.log(f, JSON.stringify(built.kpis.map((k) => [k.name, k.value(sim)])), JSON.stringify(sim.metrics.snapshot()).length);
}
