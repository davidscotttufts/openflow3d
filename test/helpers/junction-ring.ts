// Random conveyor rings with diverts (spurs to sinks) and infeeds, from grading round 11 (engine core).
// With `shared`, an infeed may join the ring where a spur leaves it, and is then connected to that spur too,
// as the "ends where ... starts" warning advises: the two approaches share both exits. With `sourceOnRing`,
// a layout without infeeds has its source output straight onto the first ring track. The random draws are in
// the grader's order, so layout numbers match theirs. Used by test/core-r11.test.ts, in a child process.
import { Path, Rng, Simulation, Sink, Source, Track, loadOverlaps, vec3 } from '../../src/core/index.js';

const DEG = Math.PI / 180;

function shift(p: Path, to: { x: number; y: number; z: number }): Path {
  const e = p.end;
  return new Path(p.points.map((q) => vec3(q.x - e.x + to.x, q.y - e.y + to.y, q.z - e.z + to.z)));
}

function build(sim: Simulation, idx: number, shared: boolean, sourceOnRing: boolean): void {
  const r = new Rng(1000 + idx);
  const a = r.range(8, 16);
  const b = r.range(4, 9);
  const rad = r.range(0.6, 2.0);
  const sharp = r.chance(0.3);
  const ringSpeed = r.range(0.5, 1.2);
  const policy = r.chance(0.5) ? 'recirculate' : 'wait';
  const mergePolicy = (['alternate', 'first-come', 'priority'] as const)[r.int(0, 2)];
  const sides = [a, b, a, b];
  const tracks: { path: Path; endP: { x: number; y: number; z: number }; endH: number }[] = [];
  let pos = vec3(0, 0.8, 0);
  let h = 0;
  for (let s = 0; s < 4; s++) {
    const L = sides[s]! - (sharp ? 0 : 2 * rad);
    const ncut = L > 6 ? r.int(0, 2) : 0;
    const cuts = Array.from({ length: ncut }, () => r.range(2.5, L - 2.5)).sort((x, y) => x - y);
    const pts = [0, ...cuts, L].filter((v, i, arr) => i === 0 || i === arr.length - 1 || (v - arr[i - 1]! >= 2.5 && arr[arr.length - 1]! - v >= 2.5));
    for (let k = 0; k < pts.length - 1; k++) {
      const pb = Path.from(pos, h / DEG).straight(pts[k + 1]! - pts[k]!);
      const last = k === pts.length - 2;
      if (last && !sharp) pb.arc(rad, 90);
      const path = pb.build();
      pos = path.end;
      if (last) h += 90 * DEG;
      tracks.push({ path, endP: pos, endH: h });
    }
  }
  const sinks: string[] = [];
  const ring: Track[] = tracks.map((t, i) => sim.track({ id: `R${i}`, path: t.path, speed: ringSpeed, policy, mergePolicy }));
  const spursAt: Track[][] = ring.map(() => []);
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const P = tracks[i]!.endP;
    const H = tracks[i]!.endH;
    const kind0 = r.int(0, 3);
    const kind = kind0 === 3 && !shared ? (r.chance(0.5) ? 1 : 2) : kind0;
    if (kind === 1 || kind === 3) {
      const style = r.int(0, 2);
      const L = r.range(2, 5);
      const p =
        style === 0
          ? Path.from(P, H / DEG - 90).straight(L).build()
          : style === 1
            ? Path.from(P, H / DEG - 45).straight(L).build()
            : Path.from(P, H / DEG).arc(r.range(0.6, 1.5), -90).straight(L).build();
      const sp = sim.track({ id: `S${i}`, path: p, speed: r.range(0.2, 1.0), ...(shared ? { mergePolicy } : {}) });
      const k = new Sink(sim, { id: `K${i}`, position: p.end });
      if (r.chance(0.4)) {
        const slow = sim.track({ id: `S${i}b`, path: Path.from(p.end, p.pointAt(p.length).yaw / DEG).straight(1.5).build(), speed: 0.1 });
        sp.connect(slow);
        slow.connect(k);
      } else sp.connect(k);
      spursAt[i]!.push(sp);
      sinks.push(`K${i}`);
    }
    if (kind === 2 || kind === 3) {
      const th = r.range(30, 90);
      const L = r.range(3, 6);
      let p: Path;
      if (r.chance(0.5)) {
        const phi = H + th * DEG;
        p = Path.line(vec3(P.x - L * Math.cos(phi), P.y, P.z - L * Math.sin(phi)), P);
      } else p = shift(Path.from(vec3(0, P.y, 0), H / DEG + th).straight(L).arc(r.range(0.8, 1.5), -th).build(), P);
      const inf = sim.track({ id: `I${i}`, path: p, speed: r.range(0.4, 1.2), mergePriority: r.int(0, 2), mergeWeight: r.range(0.5, 2) });
      if (shared) inf.connect(...spursAt[i]!, ring[(i + 1) % n]!);
      else inf.connect(ring[(i + 1) % n]!);
    }
  }
  for (let i = 0; i < n; i++) ring[i]!.connect(...spursAt[i]!, ring[(i + 1) % n]!);
  if (!sinks.length) throw new Error(`layout ${idx} has no spur: pick another`);
  const sizes = [
    { length: 0.6, width: 0.4, height: 0.3 },
    { length: 0.4, width: 0.6, height: 0.3 },
    { length: 0.8, width: 0.6, height: 0.5 },
    { length: 0.3, width: 0.3, height: 0.2 },
  ];
  const mixed = r.chance(0.5);
  const infeeds = ring.flatMap((_, i) => (sim.tracks.some((t) => t.id === `I${i}`) ? [sim.node<Track>(`I${i}`)] : []));
  if (!infeeds.length && !sourceOnRing) throw new Error(`layout ${idx} has no infeed: pick another`);
  const feedTo = infeeds.length ? infeeds : [ring[0]!];
  feedTo.forEach((t, j) => {
    const mean = r.range(1.5, 6);
    new Source(sim, { id: `src${j}`, output: t, interval: (_s, g) => g.exp(mean), make: (_s, _m, g) => ({ ...(mixed ? sizes[g.int(0, 3)]! : sizes[0]!), dest: sinks[g.int(0, sinks.length - 1)]! }) });
  });
}

/** Tracks whose loads can meet: the same, one leads into the other, they share an exit or a feeder, or one leads into the other's next. */
function related(a: Track, b: Track): boolean {
  if (a === b) return true;
  const ex = (t: Track) => t.exits.filter((e): e is Track => e instanceof Track);
  return (
    ex(a).includes(b) ||
    ex(b).includes(a) ||
    ex(a).some((e) => ex(b).includes(e)) ||
    a.feeders.some((f) => b.feeders.includes(f)) ||
    ex(a).some((e) => ex(e).includes(b)) ||
    ex(b).some((e) => ex(e).includes(a))
  );
}

export interface JunctionRingResult {
  /** Loads delivered in the last `tail` seconds. */
  late: number;
  /** Samples (every 0.2 s) with loads on related tracks overlapping, that no warning names. */
  overlaps: number;
  warnings: number;
}

/** Runs layout `idx` for `seconds` (seed idx + 1), sampling overlaps every 0.2 s. */
export function runJunctionRings(ids: number[], seconds: number, tail: number, shared = true, sourceOnRing = false): JunctionRingResult[] {
  return ids.map((idx) => {
    const sim = new Simulation({ seed: idx + 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    build(sim, idx, shared, sourceOnRing);
    let overlaps = 0;
    let at = 0;
    for (let k = 1; k * 0.2 <= seconds + 1e-9; k++) {
      const t = k * 0.2;
      sim.advanceTo(t);
      for (const [x, y] of loadOverlaps(sim)) {
        const p = sim.getLoad(+x)!.holder as Track;
        const q = sim.getLoad(+y)!.holder as Track;
        if (!related(p, q) || warnings.some((w) => w.includes(`"${p.id}"`) && w.includes(`"${q.id}"`))) continue;
        overlaps++;
        break;
      }
      if (Math.abs(t - (seconds - tail)) < 0.1) at = sim.loadsRemoved;
    }
    return { late: sim.loadsRemoved - at, overlaps, warnings: warnings.length };
  });
}
