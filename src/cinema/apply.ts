// Puts a cinema script on a FlowView: its building, trucks, cutaway, camera,
// sky and quality. `openflow3d build scenario.json --cinema film.json` makes a
// page that does this; the same t always gives the same frame.
import { TruckDock } from '../core/equipment/dock.js';
import { Station } from '../core/equipment/station.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { Material } from 'three';
import type { FlowView } from '../three/view.js';
import { CameraPath } from './camera.js';
import { type BuildingShell, Dollhouse, WallFader, buildingShell, yardSurface } from './cutaway.js';
import { type Cinema, attachCinema } from './director.js';
import { type DockTrucks, dockTrucks } from './docks.js';
import { type CinemaScript, assertCinema, scriptShots } from './script.js';
import { recordTargets, shotTargets } from './targets.js';
import { type StretchWrapper, stretchWrapper } from './wrapper.js';

/** A script put on a view: the director, and what it added to the scene. */
export interface AppliedScript {
  cinema: Cinema;
  building: BuildingShell | null;
  trucks: DockTrucks | null;
  wrappers: StretchWrapper[];
  /** Remove it all. */
  dispose(): void;
}

/**
 * Put a cinema script on a FlowView: its building, trucks, cutaway, camera,
 * sky and quality. `capture` hides captions unless the script says 'always'.
 * Throws with every problem when the script is invalid.
 *
 * Give `scenario` (what the view's simulation was built from) when a shot
 * follows something that moves: its path is recorded first, so the camera can
 * smooth it the same way forwards, back and at any t. Without it, follow shots
 * hold rigidly to their target.
 */
export function applyCinemaScript(view: FlowView, script: CinemaScript, opts: { scenario?: ScenarioSpec; capture?: boolean; reducedMotion?: boolean } = {}): AppliedScript {
  assertCinema(script, { scenario: { nodes: [...view.sim.nodes].map((n) => ({ id: n.id, type: n instanceof TruckDock ? 'dock' : n instanceof Station ? 'station' : undefined })) } });
  const building = script.building ? buildingShell(script.building) : null;
  if (building) view.scene.add(building.group);
  const dollhouse = building && script.cutaway ? new Dollhouse(building.parts, script.cutaway) : null;
  const fader = building && script.fadeWalls ? new WallFader([...building.sides, building.roof], script.fadeWalls === true ? {} : script.fadeWalls) : null;
  const trucks = script.trucks ? dockTrucks(view, { docks: Array.isArray(script.trucks) ? script.trucks : undefined }) : null;
  const wrappers = (script.wrappers ?? []).map((id) => stretchWrapper(view, id));
  const yard = script.building?.yardColor !== undefined ? yardSurface(view.scene, script.building, { color: script.building.yardColor }) : null;
  if (yard) view.scene.add(yard);
  const shots = scriptShots(script);
  const names = shotTargets(shots).filter((n) => n !== 'selected');
  const recorded = opts.scenario && names.length ? recordTargets(opts.scenario, names, { until: Math.max(...shots.map((s) => s.end)), find: trucks?.targetIn }) : null;
  const captions = script.captions === 'always' || (script.captions !== false && !opts.capture);
  const cinema = attachCinema(view, {
    camera: shots.length ? new CameraPath(shots) : null,
    sky: script.sky ?? null,
    quality: script.quality ?? null,
    dollhouse,
    fader,
    actors: [...(trucks ? [() => trucks.update()] : []), ...wrappers.map((w) => w.update)],
    resolve: (name, t) => recorded?.(name, t) ?? trucks?.resolve(name, t) ?? null,
    captions,
    ...(opts.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
  });
  return {
    cinema,
    building,
    trucks,
    wrappers,
    dispose() {
      cinema.dispose();
      trucks?.dispose();
      for (const w of wrappers) w.dispose();
      if (yard) {
        yard.removeFromParent();
        yard.geometry.dispose();
        (yard.material as Material).dispose();
      }
      if (building) {
        building.group.removeFromParent();
        building.dispose();
      }
    },
  };
}

