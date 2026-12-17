import { ring } from './rings.mjs';
for (const seed of [124, 170]) {
  const { sim } = ring(seed);
  sim.advanceTo(seed === 124 ? 1200 : 1200);
  const a = JSON.stringify(sim.tracks.map(t => t.loads.map(l => l.s)));
  sim.advanceTo(3600);
  console.log(seed, 'k', sim.metrics.count('k.consumed'), 'nothing moved 1200->3600 s:', a === JSON.stringify(sim.tracks.map(t => t.loads.map(l => l.s))));
  for (const t of sim.tracks) console.log(t.id, t.length.toFixed(2), 'blocked', t.blocked, t.loads.map(l => `${l.id}:${l.dest}@${l.s.toFixed(2)} ${l.length.toFixed(1)}x${l.width.toFixed(2)}`).join(' | '));
  for (const s of ['S1','S2','S3']) console.log(s, sim.node(s).slots?.size, sim.node(s).down);
}
