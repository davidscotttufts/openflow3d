import { Path, Simulation, Sink, Source, Station, vec3, loadOverlaps, failures } from './dist2/core/index.js';
// rings with rounded or sharp corners, 1-3 infeeds, 1-3 outs, mixed loads, any merge policy
export function ring(seed, opts = {}, fail = false) {
  let r = ((seed + 11) * 7919) % 2147483647; for (let i = 0; i < 5; i++) r = (r * 48271) % 2147483647;
  const R = () => (r = (r * 48271) % 2147483647) / 2147483647;
  const sim = new Simulation({ seed, dt: 0.05, ...opts });
  const warns = []; sim.on('warning', (w) => warns.push(w.message));
  const w = 8 + R() * 12, h = 6 + R() * 8, speed = 0.4 + R(), spacing = R() * 0.15, policy = R() < 0.6 ? 'recirculate' : 'wait';
  const round = R() < 0.5, rad = 0.8 + R();
  const mp0 = ['first-come', 'alternate', 'priority'][Math.floor(R() * 3)]; const mp = process.env.MP ?? mp0;
  const V = (x, z) => vec3(x, 0.8, z);
  const base = { speed, spacing, policy, mergePolicy: mp };
  const t = (id, path, o = {}) => sim.track({ id, path, ...base, ...o });
  const L = (a, b) => Path.line(V(...a), V(...b));
  const out = new Sink(sim, { id: 'k' });
  // ring: top side split into 3, right, bottom split into 2, left
  const a = t('a', L([0, 0], [w / 3, 0])), a2 = t('a2', L([w / 3, 0], [2 * w / 3, 0])), a3 = t('a3', L([2 * w / 3, 0], [w, 0]));
  const c = t('c', L([w, 0], [w, h])), d = t('d', L([w, h], [w / 2, h])), d2 = t('d2', L([w / 2, h], [0, h])), e = t('e', L([0, h], [0, 0]));
  const pt = () => 1 + R() * 8;
  const st = (id, x, z, yaw) => new Station(sim, { id, position: V(x, z), yaw, processTime: pt(), output: out });
  const s1 = t('s1', L([w / 3, 0], [w / 3, -3])).connect(st('S1', w / 3, -4.2, -Math.PI / 2));
  const s2 = t('s2', L([w, h], [w, h + 3])).connect(st('S2', w, h + 4.2, Math.PI / 2));
  const s3 = t('s3', L([w / 2, h], [w / 2, h + 3])).connect(st('S3', w / 2, h + 4.2, Math.PI / 2));
  a.connect(a2, s1); a2.connect(a3); a3.connect(c); c.connect(d, s2); d.connect(d2, s3); d2.connect(e); e.connect(a);
  const dests = ['S1', 'S2', 'S3'];
  const n = 1 + Math.floor(R() * 2);
  const make = () => ({ length: 0.3 + Math.floor(R() * 4) * 0.2, width: 0.3 + Math.floor(R() * 3) * 0.17, height: 0.3, dest: dests[Math.floor(R() * 3)] });
  const inf = t('i', L([-6, 0], [0, 0]), { mergePriority: 1 }).connect(a);
  new Source(sim, { id: 'src', output: inf, interval: 0.5 + R() * 4, make });
  if (n > 1) { const j = t('j', L([2 * w / 3, -6], [2 * w / 3, 0]), { mergePriority: 1 }).connect(a3); new Source(sim, { id: 'src2', output: j, interval: 0.5 + R() * 4, make }); }
  if (fail) for (const x of ['s1', 'c', 'S2']) failures(sim).random(x, { mtbf: { exp: 200 }, mttr: { exp: 40 } });
  return { sim, warns, desc: { policy, mp, n, speed: +speed.toFixed(2), spacing: +spacing.toFixed(2), w: +w.toFixed(1), h: +h.toFixed(1) } };
}
if (process.argv[1].endsWith('rings-prifix.mjs')) {
  const [from, to, T, fail] = process.argv.slice(2).map(Number);
  let bad = 0;
  for (let s = from; s <= to; s++) {
    const { sim, warns, desc } = ring(s, {}, !!fail);
    let hits = 0, first = null, last = 0, stall = 0, prev = 0;
    for (let x = 1; x <= T; x++) { sim.advanceTo(x); const c = sim.metrics.count('k.consumed'); if (c > prev) { prev = c; last = x; } stall = Math.max(stall, x - last);
      const o = loadOverlaps(sim, 0.01); if (o.length) { hits++; first ??= [x, o[0].map((i) => { const l = sim.getLoad(+i); return `${i}@${l.holder.id}:${l.s.toFixed(2)} ${l.length.toFixed(2)}x${l.width.toFixed(2)}`; })]; } }
    const onNodes = [...sim.loads].filter(l => !l.holder).length;
    if (sim.loadsCreated !== sim.loadsRemoved + sim.loadCount) console.log(s, 'CONSERVATION');
    if (hits || T - last > 120) { bad++; console.log(s, JSON.stringify(desc), 'overlapSecs', hits, JSON.stringify(first), 'lastOut', last, 'unheld', onNodes, warns.slice(0, 2)); }
  }
  console.log('done', from, to, 'bad', bad);
}
