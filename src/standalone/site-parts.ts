// What a page shows of a site run with its operations file: its own timeline,
// the pick areas' racks, labels on the doors, and buttons for everyone's task
// and for where they went. For the built page (site-page.ts), the hosted viewer
// (view.ts) and the view in a chat (mcp-app.ts).
import { Fleet } from '../core/equipment/fleet.js';
import { operationsTimeline } from '../operations/build.js';
import type { Inspected } from '../operations/inspect.js';
import { FLOOR_HEAT_KINDS, type FloorHeat, doorMarkers, floorHeat, pickAreaRenderer, taskLabels, zoneNames, zonesOf } from '../operations/three.js';
import { type MountOptions, el } from './mount.js';
import type { SceneData } from './scene-data.js';

/** `mountScene`'s `site` for a page whose data has an operations file. */
export function siteParts(data: SceneData): NonNullable<MountOptions['site']> {
  return (checkpoints) => {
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
        // With the buttons the bar may take two rows: the figures go below it.
        if (typeof ResizeObserver !== 'undefined')
          new ResizeObserver(() => {
            const kpis = document.getElementById('kpis');
            if (kpis && bar.isConnected) kpis.style.top = `${bar.offsetTop + bar.offsetHeight + 8}px`;
          }).observe(bar);
      },
    };
  };
}
