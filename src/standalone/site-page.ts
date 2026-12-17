// A page that runs a scenario with its operations file (booked trucks, people
// picking, shifts): its own equipment drawn, and buttons for labels and for
// where everyone went. For scene-operations.js and scene-operations-cinema.js.
import { Fleet } from '../core/equipment/fleet.js';
import { serveEmbed } from '../embed/scene-side.js';
import { operationsTimeline } from '../operations/build.js';
import type { Inspected } from '../operations/inspect.js';
import { FLOOR_HEAT_KINDS, type FloorHeat, doorMarkers, floorHeat, pickAreaRenderer, taskLabels, zoneNames, zonesOf } from '../operations/three.js';
import { loadModels } from '../three/models.js';
import { buildSite } from '../operations/build-site.js';
import { showEvidence } from './evidence.js';
import { type MountOptions, el, mountScene } from './mount.js';
import type { SceneData } from './scene-data.js';

/** Show the page's scene; `more` adds the cinema script, for a page that has one. */
export function mountSite(more: Pick<MountOptions, 'cinema'> = {}): void {
  const node = document.getElementById('of3d-scene');
  if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
  const q = new URLSearchParams(location.search);
  const data = JSON.parse(node.textContent) as SceneData;
  const capture = q.has('capture');

  mountScene(data, {
    ...more,
    capture,
    loadModels,
    embed: serveEmbed,
    ...(data.proof || data.equipment ? { evidence: (d, view, t) => showEvidence(d, view, t, (sim, spec) => buildSite(sim, spec, data.operations!)) } : {}),
    site: (checkpoints) => {
      const timeline = operationsTimeline(data.scenario, data.operations, { checkpoints, activities: true, floor: true });
      const site = () => timeline.context;
      return {
        timeline,
        renderers: [pickAreaRenderer],
        added: (view, bar) => {
          // The doors have labels, and a lone area needs no name.
          const zones = zonesOf(site()).filter((z) => !site().doors.some((d) => d.id === z.text));
          if (zones.length > 1) zoneNames(view, zones);
          // A truck's work is on the label of its door.
          const everyone = data.scenario.nodes.flatMap((n): Inspected[] => {
            const [count, kind] = n.type === 'crew' ? [n.size ?? 1, 'person'] : n.type === 'fleet' ? [n.vehicles ?? 1, 'vehicle'] : [0, ''];
            return Array.from({ length: count }, (_, i) => ({ worker: `${n.id}/${kind}/${i}` }));
          });
          const doors = doorMarkers(site);
          const tasks = taskLabels(site, everyone);
          let labels = false;
          view.setMarkers(() => [...doors(), ...(labels ? tasks() : [])]);

          const again = () => view.seek(view.sim.time);
          const tasksOn = el('button', { type: 'button', 'aria-pressed': 'false' }, 'Tasks');
          tasksOn.onclick = () => {
            labels = !labels;
            tasksOn.classList.toggle('on', labels);
            tasksOn.setAttribute('aria-pressed', String(labels));
            if (!view.playing) again();
          };
          const floor = el('span', { class: 'group', role: 'group', 'aria-label': 'Floor' });
          floor.append(el('span', { class: 'label' }, 'Floor'));
          let heat: FloorHeat | null = null;
          const moves = [...site().nodes.values()].some((n) => n instanceof Fleet);
          const picks = site().pickAreas.length > 0;
          const kinds = [null, ...FLOOR_HEAT_KINDS.filter((k) => (k === 'waiting' ? moves : k === 'picks' ? picks : everyone.length > 0))];
          const buttons = kinds.map((kind) => {
            const b = el('button', { type: 'button', 'aria-pressed': String(!kind) }, kind ? { traffic: 'Traffic', waiting: 'Waiting', picks: 'Picks' }[kind] : 'Off');
            b.classList.toggle('on', !kind);
            b.onclick = () => {
              heat?.dispose();
              heat = kind && floorHeat(view, site, kind);
              for (const x of buttons) {
                x.classList.toggle('on', x === b);
                x.setAttribute('aria-pressed', String(x === b));
              }
              if (!view.playing) again();
            };
            return b;
          });
          floor.append(...buttons);
          if (everyone.length) bar.append(tasksOn);
          if (kinds.length > 1) bar.append(floor);
        },
      };
    },
  });
  // With the buttons above the bar may take two rows: the figures go below it.
  const bar = document.getElementById('bar')!;
  new ResizeObserver(() => (document.getElementById('kpis')!.style.top = `${bar.offsetTop + bar.offsetHeight + 8}px`)).observe(bar);
  if (q.has('embed')) document.body.classList.add('capture');
}
