import { Path, Simulation, Sink, Source, Station, vec3, loadOverlaps, failures } from './dist8/core/index.js';
// trees of belts: sources -> merge -> divert chain -> merge ... right angles / any angle, short and long, mixed loads, stations at ends, failures
export function net(seed, o = {}) {
  let r = ((seed + 17) * 104729) % 2147483647; for (let i = 0; i < 6; i++) r = (r * 48271) % 2147483647;
  const R = () => (r = (r * 48271) % 2147483647) / 2147483647, pick = (a) => a[Math.floor(R() * a.length)];
  const sim = new Simulation({ seed, dt: pick([0.02, 0.05]), streams: 'separate', ...o }); const warns = []; sim.on('warning', (w) => warns.push(w.message));
  const V = (x, z) => vec3(x, 0.8, z); const sp = () => pick([0.4, 0.7, 1, 1.5]);
  const T = (id, pts, e = {}) => sim.track({ id, path: Path.line ? pathOf(pts) : null, speed: sp(), spacing: pick([0, 0.05, 0.1, 0.2]), policy: pick(['wait', 'recirculate']), mergePolicy: pick(['alternate', 'alternate', 'first-come', 'priority']), mergeWeight: pick([1, 2]), mergePriority: pick([0, 1]), ...e });
  const pathOf = (pts) => Path.line(V(...pts[0]), V(...pts[1]));
  const k = new Sink(sim, { id: 'k' });
  const len = () => pick(process.env.SHORT ? [1, 1.5, 2, 3, 5, 8] : [3, 5, 8]); // trunk
  const dests = [];
  let x = 0, z = 0; const trunk = []; let prev = null; const hist = [];
  const nj = process.env.NJ ? +process.env.NJ : 2 + Math.floor(R() * 4);
  for (let j = 0; j < nj; j++) {
    const L = len() + (j ? 0 : 3), nx = x + L; const t = T(`t${j}`, [[x, z], [nx, z]]);
    if (prev) prev.connect(t); else hist.push(t);
    // things at this junction (start of t, if j>0)
    if (j) {
      const kind = pick(process.env.BOTH ? ['both'] : ['div', 'merge', 'none']);
      const ang = pick(process.env.ANG ? [30, 45, 60] : [90]) * Math.PI / 180;
      if (kind !== 'merge' && kind !== 'none') { const l = pick([1.5, 2.5, 4, 7]); const s = T(`s${j}`, [[x, z], [x + l * Math.cos(ang), z + l * Math.sin(ang)]]); const ex = x + (l + 1.3) * Math.cos(ang), ez = z + (l + 1.3) * Math.sin(ang);
        if (R() < 0.6) { const st = new Station(sim, { id: `S${j}`, position: V(ex, ez), yaw: ang, processTime: pick([0.5, 2, 6, 20]), output: k }); s.connect(st); } else s.connect(k === null ? k : new Sink(sim, { id: `S${j}` })); prev.connect(s); dests.push(`S${j}`); }
      if (kind !== 'div' && kind !== 'none') { const l = pick([4, 6, 9]); const a = pick(process.env.ANG ? [30, 45, 60] : [90]) * Math.PI / 180; const f = T(`f${j}`, [[x - l * Math.cos(a), z - l * Math.sin(a)], [x, z]]); f.connect(t); hist.push(f); }
    }
    prev = t; trunk.push(t); x = nx;
  }
  prev.connect(k); dests.push('k');
  const reach = (f) => dests.filter((d) => { const m = sim.distancesTo(d); return m.has(f); });
  const sizes = Array.from({ length: 3 }, () => ({ length: pick([0.3, 0.4, 0.6, 0.8, 1.2]), width: pick([0.3, 0.4, 0.6, 0.8]), height: 0.3 }));
  hist.forEach((f, i) => { const ds = reach(f); new Source(sim, { id: `src${i}`, output: f, interval: (_s, g) => g.exp(pick([0.6, 1.5, 4])), make: (_n, s, g) => ({ ...sizes[Math.floor((g ?? s.rng).next() * 3)], dest: ds[Math.floor((g ?? s.rng).next() * ds.length)] }) }); });
  if (o.f) 0;
  return { sim, warns, dests };
}
export function state(sim) { return JSON.stringify([sim.time, sim.metrics.snapshot(), [...sim.loads].map((l) => [l.id, l.holder?.id, l.s, l.dest])]); }
if (process.argv[1].endsWith('net8.mjs')) {
  const [from, to, T, fail] = process.argv.slice(2).map(Number); let bad = 0, warned = 0;
  for (let s = from; s <= to; s++) {
    const { sim, warns } = net(s);
    if (fail) for (const t of sim.tracks.filter((_, i) => i % 2)) failures(sim).random(t.id, { mtbf: { exp: 120 }, mttr: { exp: 20 } });
    const layoutWarn = warns.filter((w) => /fix the layout/.test(w)).length;
    let hits = 0, first = null, last = 0, prev = 0;
    for (let x = 1; x <= T * 2; x++) { sim.advanceTo(x / 2); const c = sim.loadsRemoved; if (c > prev) { prev = c; last = x / 2; }
      const o = loadOverlaps(sim, 0.01); if (o.length) { hits++; first ??= [x / 2, o[0].map((i) => { const l = sim.getLoad(+i); return `${i}->${l.dest}@${l.holder.id}:${l.s.toFixed(2)} ${l.length}x${l.width}`; })]; } }
    const w2 = warns.filter((w) => /fix the layout/.test(w)).length; if (w2) warned++;
    if (sim.loadsCreated !== sim.loadsRemoved + sim.loadCount) console.log(s, 'CONSERVATION');
    if (hits || T - last > 100) { bad++; console.log(s, 'hits', hits, JSON.stringify(first), 'lastOut', last, 'layoutWarn', layoutWarn, w2, warns.slice(0, 1)); }
  }
  console.log('done', from, to, 'bad', bad, 'warned', warned);
}
