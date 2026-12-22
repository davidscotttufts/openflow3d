// A truck running late, side by side: the invented forklift site of
// examples/operations/forklift-dock.json (a copy is below, as a page can't read
// the file), as it is and with one truck 45 minutes late. The report runs
// here, on a few seeds; the CLI and docs/operations.md run it on ten.
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { type DelayImpact as Impact, delayImpact, delayTimelines } from '../../src/operations/index.js';
import { DelayImpact } from '../../src/operations/react/index.js';
import { linkViews, pickAreaRenderer } from '../../src/operations/three.js';
import { FlowView } from '../../src/three/index.js';

const trucks = Array.from({ length: 14 }, (_, i) => {
  const at = 1200 + i * 810;
  return { id: `R${String(i + 1).padStart(2, '0')}`, at, late: { triangular: [-300, 0, 900] }, noShow: 0.05, loads: [22, 18, 24, 20][i % 4], leaveBy: at + 2700, ...(i % 3 === 0 && { doors: ['door-1'] }) };
});
const scenario = {"version": 1, "name": "Forklifts at two receiving doors", "seed": 7, "duration": 14400, "nodes": [{"type": "dock", "id": "door-1", "position": [-13.5, 0, 0], "mode": "inbound", "interval": 7200, "capacity": 26, "handlingTime": 60, "load": {"kind": "pallet", "length": 1.2, "width": 0.8, "height": 1.2, "dest": ["reserve", "overflow"]}, "output": "infeed"}, {"type": "dock", "id": "door-2", "position": [-13.5, 0, 8], "mode": "inbound", "interval": 7200, "capacity": 26, "handlingTime": 60, "load": {"kind": "pallet", "length": 1.2, "width": 0.8, "height": 1.2, "dest": ["reserve", "overflow"]}, "output": "infeed-2"}, {"type": "track", "id": "infeed", "path": {"start": [-12, 0.4, 0], "heading": 0, "segments": [{"straight": 10}]}, "speed": 0.3, "spacing": 0.3, "exits": ["in"]}, {"type": "track", "id": "infeed-2", "path": {"start": [-12, 0.4, 8], "heading": 0, "segments": [{"straight": 10}]}, "speed": 0.3, "spacing": 0.3, "exits": ["in-2"]}, {"type": "crew", "id": "floor", "home": [4, 0, -6], "size": 3, "speed": 1.3, "breaks": {"after": 7200, "length": 900}}, {"type": "fleet", "id": "forklifts", "kind": "forklift", "vehicles": 3, "speed": 2.2, "handlingTime": 15, "waypoints": {"w-in": [1.1, 0, 0], "n1": [10, 0, 0], "n2": [30, 0, 0], "w-res": [40, 0, 0], "w-over": [40, 0, 8], "s2": [30, 0, 8], "s1": [10, 0, 8], "s0": [1.1, 0, 8], "p1": [14, 0, -4], "p2": [18, 0, -4], "p3": [22, 0, -4], "m": [18, 0, 0]}, "lanes": [["w-in", "n1"], ["n1", "m"], ["m", "n2"], ["n2", "w-res"], ["w-res", "w-over"], ["w-over", "s2"], ["s2", "s1"], ["s1", "s0"], ["s0", "w-in"], ["n2", "s2"], ["n1", "s1"], ["n1", "p1"], ["m", "p2"], ["n2", "p3"]], "homes": ["p1", "p2", "p3"], "pickups": [{"id": "in", "at": "w-in", "capacity": 6, "place": [-1.1, 0], "queueHeading": 180}, {"id": "in-2", "at": "s0", "capacity": 6, "place": [-1.1, 0], "queueHeading": 180}], "dropoffs": [{"id": "to-reserve", "at": "w-res", "output": "reserve", "place": [1.1, 0]}, {"id": "to-overflow", "at": "w-over", "output": "overflow", "place": [1.1, 0]}]}, {"type": "sink", "id": "reserve"}, {"type": "sink", "id": "overflow"}], "kpis": [{"name": "Pallets to reserve", "count": "reserve.consumed"}, {"name": "Pallets to overflow", "count": "overflow.consumed"}]};
const operations = {"operations": 1, "name": "Forklifts at two receiving doors", "fleets": {"forklifts": {"drivers": {"crew": "floor", "boardTime": 15}, "battery": {"runtime": 18000, "chargeTime": 5400, "chargers": ["p1", "p2"], "start": [1, 0.7, 0.4]}}}, "kpis": [{"name": "Times a forklift charged", "count": "forklifts.charges"}, {"name": "Walk to a forklift or task (s)", "mean": "floor.walkTime"}, {"name": "Trucks left late", "count": "yard.leftLate"}, {"name": "Truck wait for a door (s)", "mean": "yard.wait"}], "yards": [{"id": "yard", "doors": ["door-1", "door-2"], "serve": "leaveBy", "appointments": trucks}]};
const late = { truck: 'R05', delay: 2700 };

function App() {
  const [impact, setImpact] = useState<Impact | null>(null);
  const [fixes, setFixes] = useState(false);
  const [{ before, after }] = useState(() => delayTimelines(scenario, operations, { ...late, seed: 1 }));
  const [views, setViews] = useState<[FlowView, FlowView] | null>(null);
  const [boxes] = useState(() => [document.getElementById('before')!, document.getElementById('after')!]);

  useEffect(() => {
    const a = new FlowView({ container: boxes[0]!, source: before, renderers: [pickAreaRenderer], speed: 30 });
    const b = new FlowView({ container: boxes[1]!, source: after, renderers: [pickAreaRenderer], speed: 30, autoplay: false });
    // The delay shows from 1:28 on.
    a.seek(5000);
    const stop = linkViews(a, b);
    setViews([a, b]);
    return () => {
      stop();
      a.dispose();
      b.dispose();
    };
  }, [before, after, boxes]);

  // Runs take a moment: let the page paint first. Looking for a fix takes some 30 runs more.
  useEffect(() => {
    const id = setTimeout(() => setImpact(delayImpact(scenario, operations, { ...late, seeds: [1, 2, 3], fixes })), 50);
    return () => clearTimeout(id);
  }, [fixes]);

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <p style={{ margin: 0 }}>
        Left: the day as it is. Right: the same day with R05 45 minutes late. Drive the left view; the right one follows.{' '}
        {fixes ? null : (
          <button type="button" onClick={() => (setImpact(null), setFixes(true))}>
            Look for a fix
          </button>
        )}
      </p>
      {impact && views ? <DelayImpact impact={impact} before={{ site: () => before.context, view: views[0] }} after={{ site: () => after.context, view: views[1] }} /> : <p>Running the site as it is and with R05 late…</p>}
    </div>
  );
}

createRoot(document.getElementById('report')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
