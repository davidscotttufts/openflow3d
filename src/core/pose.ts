// Read-only equipment pose state: where the moving parts of a piece of equipment are at the
// simulation's current time (forks, dock doors, sorter trays, load-handling arms, a picking
// station's cycle), for rigs that drive model joints and for the 3D view. Every value is a pure
// function of the simulation state and `sim.time`: reading it changes nothing, draws no random
// number and works the same after a Timeline seek. docs/equipment.md, "Equipment pose state".
// A free function (as `failures(sim)` and `monitor(sim)`), so page scripts that don't use it leave it out.

import { TruckDock } from './equipment/dock.js';
import { Fleet, type FleetDropoff, type FleetPickup, type VehicleKind, type VehicleState } from './equipment/fleet.js';
import { LoopSorter } from './equipment/sorter.js';
import { StorageAisle } from './equipment/storage.js';
import { Workstation } from './equipment/workstation.js';
import type { Load } from './load.js';
import { type Pose, type Vec3, pose } from './math.js';
import type { Simulation } from './simulation.js';

/** A vehicle of a fleet (`equipmentPose(sim, '<fleet>/vehicle/<i>')`, or one of `FleetPose.vehicles`). */
export interface VehiclePose {
  /** The fleet's vehicle kind. */
  kind: VehicleKind;
  /** The fleet's id. */
  fleet: string;
  /** The vehicle's index in its fleet. */
  index: number;
  /** What the vehicle is doing (`Vehicle.state`). */
  state: VehicleState;
  /**
   * Height of the fork tops (forklift) or of the load deck (AMR, AGV) above the vehicle's floor
   * position, metres. While driving it is `carry.height`. While loading or unloading it is an
   * estimate (`estimate: true`): the forks go to the pick or put level in the first 40% of the
   * handling time, stay there for 20% and come back to `carry.height` in the last 40% (smoothstep
   * eased). The engine moves the load onto or off the vehicle at the end of the handling time.
   */
  forkHeight: number;
  /** "still" while driving or standing, else the part of the handling the forks are in: going to the pick or put level, at it, or back to `carry.height` (see `forkHeight`). */
  forkPhase: 'still' | 'toLevel' | 'atLevel' | 'back';
  /** Share of the loading or unloading time gone, 0–1; 0 while not handling. */
  progress: number;
  /** True while `forkHeight` is an estimate (loading or unloading). */
  estimate: boolean;
}

/** A fleet (`equipmentPose(sim, '<fleet>')`): every vehicle, by index. */
export interface FleetPose {
  kind: 'fleet';
  vehicles: VehiclePose[];
}

/** A truck dock door and its leveller. */
export interface DockPose {
  kind: 'dock';
  /** The dock's phase: no truck, one backing up, one at the door, one pulling away. */
  phase: 'empty' | 'arriving' | 'docked' | 'leaving';
  /** The truck's way in, 0 (away) to 1 (at the door); `TruckDock.truckPosition`. */
  truck: number;
  /**
   * How far the door is open, 0 (shut) to 1 (open). 1 while a truck is docked and 0 with none.
   * The engine does not time the door: it opens over the last `min(5 s, maneuverTime / 2)` of
   * the truck's arrival and shuts over the first as long of its departure (an estimate, smoothstep eased).
   */
  doorOpen: number;
  /** True while the leveller is deployed (its lip rests on the trailer floor): while a truck is docked. */
  leveller: boolean;
}

/** A loop sorter's carriers (trays or cross-belt cells), by carrier index. */
export interface SorterPose {
  kind: 'sorter';
  style: 'tilt-tray' | 'cross-belt';
  /**
   * Each carrier's discharge motion, −1 to 1, signed by side: + towards the right of travel
   * (the side a +90° turn of the path heading faces), − towards the left; 0 at rest. The engine
   * hands a load to its chute in one step; this is an estimate of the motion that goes with it:
   * up to full over 0.2 s, held for 0.3 s, back to rest over 0.5 s, from the moment of discharge.
   */
  discharge: number[];
  /** Each tray's tilt in radians (`discharge` × 30°, the same sign); always 0 for "cross-belt". An estimate, as `discharge`. */
  tilt: number[];
}

/** A load-handling device (a shuttle's telescopic arms, a stacker crane's forks). */
export interface LoadHandlerPose {
  /**
   * Signed reach across the aisle, metres, from the device's centre: + towards local +z (the
   * right of the aisle), − towards −z; 0 when retracted.
   */
  reach: number;
  /** |`reach`| as a share of the furthest the device reaches (the centre of the deepest slot), 0–1. */
  extension: number;
  /** The id of the load being handled, or null. */
  load: number | null;
  /** True when `reach` is an estimate rather than taken from a motion the engine times. */
  estimate: boolean;
}

/** One level's shuttle of a storage aisle. */
export interface ShuttlePose {
  level: number;
  /** Position along the aisle in the aisle's frame, metres. */
  x: number;
  /**
   * The load handler. While the shuttle moves a load between its deck and a slot or buffer, the
   * arms follow that load across the aisle (as the engine moves it, `estimate: false`); otherwise
   * they are retracted. The engine does not time the arms' empty strokes, so they snap back at
   * the end of a put and start extended at the start of a pick.
   */
  handler: LoadHandlerPose;
}

/** A storage aisle: each level's shuttle and each lift. */
export interface StoragePose {
  kind: 'storage';
  shuttles: ShuttlePose[];
  /** Each lift's carriage height in the aisle's frame, metres (as `liftStates()`). */
  lifts: { y: number }[];
}

/** A stacker crane (`openflow3d/equipment-extra`). */
export interface StackerPose {
  kind: 'stacker';
  /** Carriage position in the crane's frame: x along the aisle, y up, metres (as `carriage()`). */
  x: number;
  y: number;
  /**
   * The forks. The engine times a pick or set-down as `handlingTime` seconds standing still; the
   * forks' stroke in it is an estimate (`estimate: true`): out in the first 40%, held 20%, back in
   * the last 40% (smoothstep eased), towards the slot's side (1.25 m) or the P/D place (0.7 m).
   */
  handler: LoadHandlerPose;
}

/**
 * A workstation's picking cycle (operator "robot": the arm; "human": the picker). openflow3d
 * times a pick as one block (`units × pickTime`) and computes no joint angles at stations, so
 * the cycle of each unit is split into estimated phases: reach (first 35%), grip (15%), lift
 * (15%), place (35%). For joint angles, drive an arm from `openflow3d/kinematics` with these phases.
 */
export interface WorkstationPose {
  kind: 'workstation';
  operator: 'human' | 'robot';
  /** "idle" when no pick is under way. */
  phase: 'idle' | 'reach' | 'grip' | 'lift' | 'place';
  /** Share of the current phase gone, 0–1; 0 while idle. */
  progress: number;
  /** The unit being picked, from 0; 0 while idle. */
  unit: number;
  /** Units in the pick under way; 0 while idle. */
  units: number;
  /** Always true: the phases are an estimate. */
  estimate: boolean;
}

/** What `equipmentPose(sim, id)` returns, by `kind`. */
export type EquipmentPose = VehiclePose | FleetPose | DockPose | SorterPose | StoragePose | StackerPose | WorkstationPose;

/**
 * Where the moving parts of a piece of equipment are at `sim.time`: a fleet's
 * forks (`"<fleet>"`, or one vehicle as `"<fleet>/vehicle/<i>"`), a truck dock's
 * door and leveller, a loop sorter's trays, a storage aisle's shuttle arms and
 * lifts, a stacker crane's forks (`openflow3d/equipment-extra`), a workstation's
 * picking cycle: one record per kind (`EquipmentPose`). Null for equipment with
 * no such state (a conveyor, a station). Throws for an unknown id.
 *
 * Reads only: it changes nothing and draws no random number, so a run is the
 * same whether or not it is called, and after a Timeline seek to a time it gives
 * what a run that stepped there gives. Fields marked as estimates are shaped
 * from the phase the engine times (docs/equipment.md, "Equipment pose state").
 */
export function equipmentPose(sim: Simulation, id: string): EquipmentPose | null {
  const m = sim.hasId(id) ? null : /^(.*)\/vehicle\/(\d+)$/.exec(id);
  if (m) {
    const f = sim.hasId(m[1] as string) ? sim.failable(m[1] as string) ?? sim.node(m[1] as string) : undefined;
    if (!(f instanceof Fleet)) throw new Error(`Unknown node "${id}"${f ? `: "${m[1]}" is not a fleet` : ''}`);
    return vehiclePose(f, Number(m[2]));
  }
  const item: object = sim.failable(id) ?? sim.node(id);
  const t = sim.time;
  if (item instanceof Fleet) return { kind: 'fleet', vehicles: item.vehicles.map((v) => vehiclePose(item, v.index)) };
  if (item instanceof TruckDock) {
    const man = item['opts'].maneuverTime ?? 60, d = Math.min(5, man / 2), left = item['phaseUntil'] - t, ph = item['phase'];
    // The engine doesn't time the door: open over the end of the truck's arrival, shut over the start of its departure.
    const doorOpen = ph === 'docked' ? 1 : !(d > 0) ? 0 : ph === 'arriving' ? ease(1 - left / d) : ph === 'leaving' ? 1 - ease((man - left) / d) : 0;
    return { kind: 'dock', phase: ph, truck: item.truckPosition, doorOpen, leveller: ph === 'docked' };
  }
  if (item instanceof LoopSorter) {
    const at = pose(), to = pose();
    const discharge = item['carriers'].map((c) => {
      const a = t - c.tiltAt;
      if (!(a >= 0 && a < 1)) return 0;
      // Up over 0.2 s, held 0.3 s, back over 0.5 s; towards the chute's side of the loop.
      const chute = item['chutes'][c.tiltChute]!, path = (chute.node as Partial<{ path: { pointAt(s: number, o: Pose): Pose } }>).path;
      item.path.pointAt(chute.at, at);
      const side = path?.pointAt ? Math.sign(-Math.sin(at.yaw) * (path.pointAt(0, to).x - at.x) + Math.cos(at.yaw) * (to.z - at.z)) || 1 : 1;
      return side * (a < 0.2 ? ease(a / 0.2) : a < 0.5 ? 1 : ease((1 - a) / 0.5)) + 0;
    });
    return { kind: 'sorter', style: item.style, discharge, tilt: discharge.map((d) => (item.style === 'tilt-tray' ? (d * Math.PI) / 6 : 0)) };
  }
  if (item instanceof StorageAisle) {
    const max = item.aisleWidth / 2 + (item.depth - 0.5) * item.slotDepth;
    const shuttles: ShuttlePose[] = item['shuttleList'].map((sh, level) => ({ level, x: sh.mover.positionAt(t), handler: { reach: 0, extension: 0, load: null, estimate: false } }));
    // A shuttle handling a load: a move under way with one end on its deck (z = 0), from its deck, a slot or its in-buffer.
    for (const [load, x] of item['xfer']) {
      const s = x.spot as { k: string; level?: number; slot?: number } | undefined;
      if (!s || t < x.t0 || t >= x.t0 + x.h || !(s.k === 'shuttle' || s.k === 'slot' || (s.k === 'inBuffer' && (Math.abs(x.from[2]) < 1e-6 || Math.abs(x.to()[2]) < 1e-6)))) continue;
      const sp = shuttles[s.k === 'slot' ? item.slotAddress(s.slot as number).level : (s.level as number)];
      if (!sp) continue;
      const reach = item['seenLocal'](load, t)[2] + 0;
      sp.handler = { reach, extension: Math.min(1, Math.abs(reach) / max), load: load.id, estimate: false };
    }
    return { kind: 'storage', shuttles, lifts: item.liftStates().map((l) => ({ y: l.y })) };
  }
  if (item instanceof Workstation) {
    const idle: WorkstationPose = { kind: 'workstation', operator: item.operator, phase: 'idle', progress: 0, unit: 0, units: 0, estimate: true };
    const each = item['pickEach'], units = item['pickUnits'];
    if (!item.picking || !(each > 0)) return idle;
    const c = Math.min(units, Math.max(0, (t - item['pickStart']) / each));
    const unit = Math.max(0, Math.min(Math.floor(c), Math.ceil(units) - 1)), u = c - unit;
    // Reach 35%, grip 15%, lift 15%, place 35% of each unit's time.
    const [phase, a, b] = u < 0.35 ? (['reach', 0, 0.35] as const) : u < 0.5 ? (['grip', 0.35, 0.5] as const) : u < 0.65 ? (['lift', 0.5, 0.65] as const) : (['place', 0.65, 1] as const);
    return { ...idle, phase, progress: Math.min(1, (u - a) / (b - a)), unit, units };
  }
  // A stacker crane (openflow3d/equipment-extra), known by its parts so the core doesn't import it.
  const sc = item as Partial<{ carriage(): { x: number; y: number }; hand: [number, Load | null]; phase: string; t0: number; handlingTime: number }>;
  if (typeof sc.carriage === 'function' && Array.isArray(sc.hand)) {
    const h = sc.handlingTime as number, on = sc.phase === 'pick' || sc.phase === 'drop';
    const e = on && h > 0 ? stroke((t - (sc.t0 as number)) / h) : 0, reach = sc.hand[0] * e + 0;
    return { kind: 'stacker', ...sc.carriage(), handler: { reach, extension: Math.abs(reach) / 1.25, load: on ? (sc.hand[1]?.id ?? null) : null, estimate: true } };
  }
  return null;
}

const _at = pose();

function vehiclePose(f: Fleet, index: number): VehiclePose {
  const v = f['vehicleList'][index];
  if (!v) throw new RangeError(`"${f.id}": no vehicle ${index} (it has ${f.vehicles.length})`);
  const carry = f.carry.height, deck = f.kind === 'forklift' ? 0 : 0.38, H = f.handlingTime;
  const loading = v.state === 'loading', handling = loading || v.state === 'unloading';
  const u = !handling ? 0 : H > 0 ? Math.min(1, Math.max(0, 1 - (v.handleUntil - f.sim.time) / H)) : 1;
  const p: FleetPickup | null = v.pickup, d: FleetDropoff | null = v.dropoff;
  let level = carry;
  if (loading && p) level = (f.waypoints[p.waypoint] as Vec3).y + deck - v.pos.y;
  else if (handling && d) {
    // The put level: the start of a conveyor it hands to, else the drop-off's place on the floor (or a stand at deck height).
    const path = (d.output as Partial<{ path: { pointAt(s: number, o: Pose): Pose } }>).path;
    level = (path?.pointAt ? path.pointAt(0, _at).y : (f.waypoints[d.waypoint] as Vec3).y + deck) - v.pos.y;
  }
  return {
    kind: f.kind,
    fleet: f.id,
    index,
    state: v.state,
    forkHeight: handling ? carry + (Math.max(0, level) - carry) * stroke(u) : carry,
    forkPhase: !handling ? 'still' : u < 0.4 ? 'toLevel' : u < 0.6 ? 'atLevel' : 'back',
    progress: u,
    estimate: handling,
  };
}

/** Smoothstep of `u` clamped to 0–1. */
function ease(u: number): number {
  const v = u < 0 ? 0 : u > 1 ? 1 : u;
  return v * v * (3 - 2 * v);
}

/** Out over the first 40% of `u`, held 20%, back over the last 40%: 0–1. */
function stroke(u: number): number {
  return ease(u < 0.5 ? u / 0.4 : (1 - u) / 0.4);
}
