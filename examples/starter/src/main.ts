// A conveyor line with three pick stations, each on its own short spur.
// Edit it and watch the view: add a station, change the arrival rate or the pick time.
import { Path, Simulation, Sink, Source, Station, type Track, vec3 } from 'openflow3d';
import { FlowView } from 'openflow3d/three';

const sim = new Simulation({ seed: 1 });
const H = 0.8; // conveyor height (m)

// Each station takes 20–40 s per tote, then sends it out on its own takeaway
// conveyor; totes leave the system at the end of it.
const xs = [3, 6, 9];
const done = new Sink(sim, { id: 'done' });
const stations = xs.map(
  (x, i) =>
    new Station(sim, {
      id: `pick${i + 1}`,
      position: vec3(x, H, 2.2),
      processTime: (_load, s) => 20 + s.rng.next() * 20,
      output: sim.track({ id: `out${i + 1}`, path: Path.line(vec3(x, H, 2.9), vec3(x, H, 5)) }).connect(done),
    }),
);

// The main line is cut at each station: a tote turns into the spur if the
// station has room, otherwise it carries on (and the last segment waits).
const spurs = xs.map((x, i) => sim.track({ id: `spur${i + 1}`, path: Path.line(vec3(x, H, 0), vec3(x, H, 1.6)) }).connect(stations[i]!));
const prefersSpur = (load: Parameters<Track['canAccept']>[0], track: Track) => track.exits.find((e) => e.canAccept(load)) ?? null;
const segments = xs.map((x, i) => sim.track({ id: `main${i + 1}`, path: Path.line(vec3(i ? xs[i - 1]! : 0, H, 0), vec3(x, H, 0)), speed: 0.6, router: prefersSpur }));
segments.forEach((seg, i) => seg.connect(spurs[i]!, ...(segments[i + 1] ? [segments[i + 1]!] : [])));

// A tote every 8 s on average.
new Source(sim, { id: 'arrivals', output: segments[0]!, interval: (s) => s.rng.exp(8) });

const view = new FlowView({ container: document.getElementById('app')!, source: sim, speed: 5, bottlenecks: { threshold: 0.8 } });

const kpis = document.getElementById('kpis')!;
view.on('frame', () => {
  const busy = stations.map((s) => `${s.id} ${Math.round(s.utilisation() * 100)}%`).join(' · ');
  kpis.textContent = `Totes picked ${sim.metrics.count('done.consumed')} · ${busy}`;
});
