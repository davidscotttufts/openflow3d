// Puts a cinema script on a FlowView: its building, trucks, cutaway, camera,
// sky and quality. `openflow3d build scenario.json --cinema film.json` makes a
// page that does this; the same t always gives the same frame.
import { TruckDock } from '../core/equipment/dock.js';
import { Station } from '../core/equipment/station.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { Material, Mesh, Object3D } from 'three';
import { ModelLibrary, modelLibrary } from '../three/models.js';
import type { FlowView } from '../three/view.js';
import type { CinemaAssets, ModelCredit } from './assets.js';
import { CameraPath } from './camera.js';
import { type BuildingShell, Dollhouse, type WallOpening, WallFader, buildingShell, yardSurface } from './cutaway.js';
import { type Cinema, attachCinema } from './director.js';
import { type DockTrucks, dockTrucks } from './docks.js';
import { dressMachines } from './dress.js';
import { dressFacade } from './facade.js';
import { type Interior, makeInterior } from './interior.js';
import { type DockLoader, type DockLoaderOptions, dockLoader } from './loader.js';
import { type FilmEdit, filmEdit } from './look.js';
import { makeAgv, makeCarton, makeFigure, makeForklift, makePalletLoad } from './machines.js';
import { type Crowd, makeCrowd } from './people.js';
import { pickQuality } from './quality.js';
import { type CinemaScript, assertCinema, scriptShots } from './script.js';
import { palletStacks } from './stacks.js';
import { surfaceMaterial } from './surface.js';
import { themeColors } from './theme.js';
import { type Yard, makeYard } from './yard.js';
import { recordTargets, shotTargets } from './targets.js';
import { type StretchWrapper, stretchWrapper } from './wrapper.js';

/** A script put on a view: the director, and what it added to the scene. */
export interface AppliedScript {
  cinema: Cinema;
  building: BuildingShell | null;
  trucks: DockTrucks | null;
  wrappers: StretchWrapper[];
  yard: Yard | null;
  interior: Interior | null;
  people: Crowd | null;
  loaders: DockLoader | null;
  /** The finished film's cut, when the script has one: `edit.simTime(s)` is what to draw `s` seconds in. */
  edit: FilmEdit | null;
  /** Credits of the model files in use: show them with the film where a licence asks for it (CC BY does). */
  credits: readonly ModelCredit[];
  /** Remove it all. */
  dispose(): void;
}

/** Options of `applyCinemaScript`. */
export interface ApplyCinemaOptions {
  /** What the view's simulation was built from: needed by follow shots that smooth their target, and by `loaders`. */
  scenario?: ScenarioSpec;
  /** How those runs are built, as the view's was: `(sim, s) => buildOperations(sim, s, operations)` with an operations file. Default the scenario alone. */
  build?: DockLoaderOptions['build'];
  capture?: boolean;
  reducedMotion?: boolean;
  assets?: CinemaAssets | null;
}

/**
 * Put a cinema script on a FlowView: its building, trucks, cutaway, camera,
 * sky and quality. `capture` hides captions unless the script says 'always'.
 * Throws with every problem when the script is invalid.
 *
 * Give `scenario` (what the view's simulation was built from) when a shot
 * follows something that moves: its path is recorded first, so the camera can
 * smooth it the same way forwards, back and at any t. Without it, follow shots
 * hold rigidly to their target. `loaders` needs it too. When the view runs the
 * scenario with more than itself (an operations file), give `build` so those
 * runs are built the same way: `(sim, s) => buildOperations(sim, s, operations)`.
 *
 * `assets` are the files the script names (`await loadCinemaAssets(script,
 * { base })`); without them its built-in shapes stand in.
 */
export function applyCinemaScript(view: FlowView, script: CinemaScript, opts?: { scenario?: ScenarioSpec; capture?: boolean; reducedMotion?: boolean; assets?: CinemaAssets | null }): AppliedScript;
/** As above, with `build`: how the runs that plan forklifts and follow shots are built (an operations file). */
export function applyCinemaScript(view: FlowView, script: CinemaScript, opts?: ApplyCinemaOptions): AppliedScript;
export function applyCinemaScript(view: FlowView, script: CinemaScript, opts: ApplyCinemaOptions = {}): AppliedScript {
  assertCinema(script, { scenario: { nodes: [...view.sim.nodes].map((n) => ({ id: n.id, type: n instanceof TruckDock ? 'dock' : n instanceof Station ? 'station' : undefined })) } });
  const assets = opts.assets ?? null;
  const c = themeColors(script.theme);
  const b = script.building;
  const rich = b?.style === 'warehouse' || !!script.yard || !!script.interior || !!script.loaders?.length;
  const low = (script.quality ?? pickQuality()) === 'phone';
  const textureSize = low ? 256 : 512;
  const undo: (() => void)[] = [];
  const add = (o: Object3D) => {
    view.scene.add(o);
    undo.push(() => o.removeFromParent());
  };

  // Models first: setting them rebuilds the view's equipment. The caller's own, then the script's, then built-in machines for what is left.
  const wasModels = (view as unknown as { models: ModelLibrary | null }).models;
  const kinds = new Set([...view.sim.nodes].map((n) => (n as unknown as { kind?: string }).kind));
  const lib = new ModelLibrary();
  for (const l of [wasModels, assets?.library]) for (const s of l?.slots ?? []) lib.set(s, l!.get(s)!);
  let changed = !!assets?.library.slots.length;
  if (rich)
    for (const [kind, make] of [['forklift', makeForklift], ['agv', makeAgv]] as const) {
      if (!kinds.has(kind) || lib.has(`vehicle:${kind}`) || lib.has('vehicle')) continue;
      lib.set(`vehicle:${kind}`, modelLibrary({ [`vehicle:${kind}`]: { src: make(c), tint: false } }).get(`vehicle:${kind}`)!);
      changed = true;
    }
  if (rich) {
    // Cartons, pallets and people that are not plain blocks, where there is no model for them.
    const plain = { 'load:case': () => ({ src: makeCarton(), tint: false }), 'load:pallet': () => ({ src: makePalletLoad(), tint: false }), operator: () => ({ src: makeFigure(c, 0), tint: false }) };
    for (const [slot, make] of Object.entries(plain)) {
      if (lib.has(slot) || (slot !== 'operator' && lib.has('load'))) continue;
      lib.set(slot, modelLibrary({ [slot]: make() }).get(slot)!);
      changed = true;
    }
  }
  if (changed) view.setModels(lib);

  const logo = assets?.logo ?? null;
  const spec = script.theme?.surfaces ?? {};
  const maps = assets?.surfaces ?? {};
  const building = b
    ? buildingShell(b, b.style === 'warehouse' ? { wall: surfaceMaterial('wall', b.wallColor ?? c.wall, spec.wall, maps.wall ?? null, textureSize) } : {})
    : null;
  const yard = b && script.yard
    ? makeYard(b, script.yard === true ? {} : script.yard, {
        colors: { ...c, ...(b.yardColor !== undefined ? { yard: b.yardColor } : {}) },
        surfaces: spec,
        maps,
        logo: script.theme?.logo?.trailers === false ? null : logo,
        textureSize,
        trailer: assets?.trailer ? () => assets.trailer!.object.clone(true) : null,
      })
    : null;
  const docks = [...view.sim.nodes].filter((n): n is TruckDock => n instanceof TruckDock);
  const wallOf = (d: TruckDock): { wall: WallOpening['wall']; at: number } => {
    const { x, z } = d.frame.origin;
    const out = { x: -Math.cos(d.frame.yaw), z: -Math.sin(d.frame.yaw) };
    return Math.abs(out.x) > Math.abs(out.z) ? { wall: out.x > 0 ? 'x1' : 'x0', at: z } : { wall: out.z > 0 ? 'z1' : 'z0', at: x };
  };
  const facade = building && b!.style === 'warehouse'
    ? dressFacade(building, b!, {
        colors: { ...c, ...(b!.wallColor !== undefined ? { wall: b!.wallColor } : {}), ...(b!.roofColor !== undefined ? { roof: b!.roofColor } : {}) },
        drop: yard?.drop ?? 0,
        logo: logo ? { texture: logo.texture, width: script.theme?.logo?.width ?? 9, height: (script.theme?.logo?.width ?? 9) / logo.aspect } : null,
        live: docks.map(wallOf),
      })
    : null;
  if (building) add(building.group);
  const dollhouse = building && script.cutaway ? new Dollhouse(building.parts, script.cutaway) : null;
  const fader = building && script.fadeWalls ? new WallFader([...building.sides, building.roof], script.fadeWalls === true ? {} : script.fadeWalls) : null;
  const interior = b && script.interior ? makeInterior(b, script.interior, { colors: c, floor: spec.floor, floorMap: maps.floor ?? null, textureSize, low }) : null;
  if (interior) add(interior.group);
  const trucks = script.trucks
    ? dockTrucks(view, {
        docks: Array.isArray(script.trucks) ? script.trucks : undefined,
        ...(yard ? { ground: 'level' as const } : {}),
        xray: script.xray ?? (yard ? 0 : 1),
        ...(script.theme || assets || yard
          ? { truck: { cabColor: c.cab, bodyColor: c.trailer, stripeColor: c.stripe, tractor: assets?.tractor ?? null, trailer: assets?.trailer ?? null, logo: script.theme?.logo?.trailers === false ? null : logo } }
          : {}),
      })
    : null;
  if (yard) add(yard.group);
  const plain = !yard && b?.yardColor !== undefined ? yardSurface(view.scene, b, { color: b.yardColor }) : null;
  if (plain) add(plain);
  // The view's own floor and grid would show through a yard below them, and through a hall's own floor.
  const hidden = yard || interior ? view.scene.children.filter((o) => o.visible && (o.name === 'floor' || o.name === 'grid' || o.type === 'GridHelper')) : [];
  for (const o of hidden) {
    o.visible = false;
    undo.push(() => (o.visible = true));
  }

  const person = (view as unknown as { models: ModelLibrary | null }).models?.get('operator');
  const people = script.people?.length
    ? makeCrowd(script.people, (key) => {
        if (!person) return { object: makeFigure(c, key) };
        const { object, model } = person.copyFor(key);
        if (!model.animations.length && !assets?.library.has('operator') && !wasModels?.has('operator')) return { object: makeFigure(c, key) };
        return { object, animations: model.animations };
      })
    : null;
  if (people) add(people.group);
  const shots = scriptShots(script);
  const end = Math.max(opts.scenario?.duration ?? 0, ...shots.map((s) => s.end));
  let loaders: DockLoader | null = null;
  if (script.loaders?.length) {
    if (!opts.scenario) throw new Error('applyCinemaScript: "loaders" needs the scenario (pass { scenario }), to plan each forklift\'s runs');
    const model = lib.get('vehicle:forklift');
    loaders = dockLoader(view, { docks: script.loaders, scenario: opts.scenario, build: opts.build, until: end, color: c.safety, ...assets?.forklift, vehicle: () => model?.instantiate() ?? makeForklift(c) });
  }
  const machines = b?.style === 'warehouse' || script.interior ? dressMachines(view, c) : null;
  const offsetOf = (id: number) => loaders?.offsetOf(id) ?? trucks?.offsetOf(id) ?? null;
  const stacks = machines ? palletStacks(view, { model: lib.get('load:case') ?? null, offsetOf }) : null;
  const wrappers = (script.wrappers ?? []).map((id) => stretchWrapper(view, id, rich ? { color: c.safety, film: true, offsetOf } : {}));
  const names = shotTargets(shots).filter((n) => n !== 'selected' && !n.startsWith('loader:'));
  const recorded = opts.scenario && names.length ? recordTargets(opts.scenario, names, { until: Math.max(...shots.map((s) => s.end)), find: trucks?.targetIn, build: opts.build }) : null;
  const captions = script.captions === 'always' || (script.captions !== false && !opts.capture);
  const shaded = building ? [building.roof] : [];
  let roofCasts = true;
  const cinema = attachCinema(view, {
    camera: shots.length ? new CameraPath(shots) : null,
    sky: script.sky ?? null,
    look: script.look ?? null,
    mirror: interior?.mirror ?? null,
    quality: script.quality ?? null,
    dollhouse,
    fader,
    actors: [...(trucks ? [(t: number) => trucks.update(t)] : []), ...(loaders ? [loaders.update] : []), ...(people ? [people.update] : []), ...(machines ? [machines.update] : []), ...(stacks ? [stacks.update] : []), ...wrappers.map((w) => w.update)],
    resolve: (name, t) => loaders?.resolve(name, t) ?? recorded?.(name, t) ?? trucks?.resolve(name, t) ?? null,
    onLook: (look, night) => {
      facade?.update(night);
      yard?.update(night);
      // A hall lit from above is lit under its roof: the roof must not shade it.
      const casts = look.interior < 0.5;
      if (casts === roofCasts) return;
      roofCasts = casts;
      for (const r of shaded)
        r.traverse((o) => {
          const m = o as Mesh;
          if (!m.isMesh) return;
          if (m.userData.casts === undefined) m.userData.casts = m.castShadow;
          m.castShadow = casts && (m.userData.casts as boolean);
        });
    },
    captions,
    ...(opts.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
  });
  return {
    cinema,
    building,
    trucks,
    wrappers,
    yard,
    interior,
    people,
    loaders,
    edit: script.edit ? filmEdit(script.edit) : null,
    credits: assets?.credits ?? [],
    dispose() {
      cinema.dispose();
      trucks?.dispose();
      loaders?.dispose();
      machines?.dispose();
      stacks?.dispose();
      for (const w of wrappers) w.dispose();
      for (const f of undo.reverse()) f();
      people?.dispose();
      interior?.dispose();
      yard?.dispose();
      facade?.dispose();
      if (plain) {
        plain.geometry.dispose();
        (plain.material as Material).dispose();
      }
      building?.dispose();
      if (changed && !(view as unknown as { disposed: boolean }).disposed) view.setModels(wasModels ?? null);
    },
  };
}
