// Weight and balance of a delivery truck, stop by stop: where each pallet
// stands on the load floor in metres, the load on each axle group worked out
// by statics (a rigid beam on two supports per body), the gross, the centre of
// the load, and findings against limits the user gives. Static only: no
// braking, cornering, suspension or road; the limits are the user's inputs.
import { caseBox } from './geometry.js';
import type { CaseSpec, LoadPlan } from './plan.js';

/**
 * One axle group, or the kingpin, as a support of a body. A tandem or tridem
 * is one group: give the centre of its axles as `position` and the group's
 * limit. Positions are metres from the front of the load floor, along it;
 * negative is ahead of it (a steer axle under the cab).
 */
export interface AxleGroupSpec {
  /** Centre of the group (or the kingpin), m from the front of the load floor; negative ahead of it. */
  position: number;
  /** Kilograms the empty vehicle puts on this support (per-support form of the empty weight; or give the body's `empty` mass and centre instead). */
  empty?: number;
  /** Most kilograms allowed on this group, as the user sets it (legal, rated or a company limit). No limit when left out. */
  limit?: number;
  /** Track width, m (wheel centre to wheel centre across the group). With it, the group's load is split left and right and its side-to-side imbalance reported. */
  track?: number;
}

/** A weight and where its centre is along the load floor (m from its front). Used for an empty body's weight. */
export interface MassPoint {
  weight: number;
  position: number;
}

/** A point weight that is not cargo: fuel, the driver, a tail lift, a pallet jack carried on board. */
export interface ExtraLoad {
  name?: string;
  /** kg. */
  weight: number;
  /** m from the front of the load floor; negative ahead of it. */
  position: number;
  /** m right of the centreline, looking forward. Default 0. */
  lateral?: number;
  /** For a tractor-trailer: the body it rests on. Required there; not used for a rigid truck. */
  on?: 'tractor' | 'trailer';
}

/**
 * The load floor, and how the plan's rows and lanes sit on it. Rows run from
 * the front of the floor back, in the plan's order over every compartment;
 * a pallet's length (`size[0]`) runs along the floor. A row is as long as its
 * longest place (an empty place counts as the longest pallet of the plan).
 * Lanes go left to right looking forward (lane 0 on the left), each place as
 * wide as its pallet (an empty place as the widest pallet), and each row is
 * centred across the floor.
 */
export interface VehicleFloor {
  /** Inside width of the load floor, m. */
  width: number;
  /** Inside length, m. When given, every row must end on the floor. */
  length?: number;
  /** Space before the first row, m. Default 0. */
  front?: number;
  /** Space between rows, m. Default 0. */
  gap?: number;
  /** Extra space where one compartment meets the next (a bulkhead), m. Default 0. */
  bulkhead?: number;
  /** Space between places side by side in a row, m. Default 0. */
  laneGap?: number;
  /** The front edge of each row, m from the front of the floor, in place of `front`, `gap` and `bulkhead`. One per row of the plan, over every compartment. */
  rows?: number[];
}

/** What every vehicle has. */
export interface VehicleCommon {
  name?: string;
  floor: VehicleFloor;
  /** The steer axle group (the front support of a rigid truck or a tractor). */
  steer: AxleGroupSpec;
  /** The drive axle group (the rear support of a rigid truck or a tractor). */
  drive: AxleGroupSpec;
  /** Most kilograms in all (vehicle, load and extras), as the user sets it. */
  grossLimit?: number;
  /** Least share of the gross, 0 to 1, that must be on the steer axle; a light steer axle steers and brakes poorly. No check when left out. */
  minSteerShare?: number;
  /** Most side-to-side imbalance on an axle group with a `track`, 0 to 1: |right − left| ÷ (right + left). */
  maxLateralShare?: number;
  /** Mass of each pallet itself, kg, at the pallet's centre. It stays on board when the pallet is emptied. Default 0. */
  palletTare?: number;
  /** Point weights that are not cargo (fuel, driver, equipment). */
  extraLoads?: ExtraLoad[];
}

/** A rigid truck: one body on a steer and a drive axle group. */
export interface RigidVehicle extends VehicleCommon {
  kind: 'rigid';
  /** The empty truck's weight and centre, in place of each group's `empty`. */
  empty?: MassPoint;
}

/**
 * A tractor and semi-trailer. The trailer rests on its axle group and the
 * kingpin; the kingpin's load passes to the tractor's steer and drive groups
 * through the fifth wheel, which is at the kingpin. Every position is along
 * the trailer's load floor with the combination straight.
 */
export interface TractorTrailerVehicle extends VehicleCommon {
  kind: 'tractor-trailer';
  /** The kingpin (fifth wheel): its position, the empty trailer's weight on it (`empty`) and an optional limit (a fifth-wheel rating). No `track`. Its position must be behind `steer` and at or ahead of `drive` (the tractor's axle groups). */
  kingpin: Omit<AxleGroupSpec, 'track'>;
  /** The trailer's axle group. */
  trailer: AxleGroupSpec;
  /** The empty tractor's weight and centre, in place of `steer.empty` and `drive.empty`. */
  tractorEmpty?: MassPoint;
  /** The empty trailer's weight and centre, in place of `kingpin.empty` and `trailer.empty`. */
  trailerEmpty?: MassPoint;
}

/** A truck for the weight and balance check. Every figure is the user's. */
export type VehicleSpec = RigidVehicle | TractorTrailerVehicle;

/** The supports reported: the axle groups, and the kingpin of a tractor-trailer. */
export type AxleGroupId = 'steer' | 'drive' | 'trailer' | 'kingpin';

/** A point weight for `weighAxles`. */
export interface PointLoad {
  /** kg. */
  weight: number;
  /** m from the front of the load floor. */
  x: number;
  /** m right of the centreline, looking forward. Default 0. */
  y?: number;
  /** For a tractor-trailer: the body it rests on. Default 'trailer'. */
  on?: 'tractor' | 'trailer';
}

/** The load on one support. */
export interface AxleGroupLoad {
  group: AxleGroupId;
  position: number;
  /** kg on it. For the kingpin, what the trailer puts on the fifth wheel (part of the steer and drive loads, not added to the gross again). */
  load: number;
  /** The group's share of the gross (for the kingpin, of the trailer's weight). */
  share: number;
  limit?: number;
  /** With a `track`: kg on the left and right wheels, and |right − left| ÷ load. */
  left?: number;
  right?: number;
  imbalance?: number;
}

/**
 * What a finding is about:
 * - 'axle-over': an axle group (or the kingpin) carries more than its `limit`;
 * - 'gross-over': the gross is more than `grossLimit`;
 * - 'steer-light': the steer group carries less than `minSteerShare` of the gross;
 * - 'lateral-imbalance': a group's side-to-side imbalance is more than `maxLateralShare`;
 * - 'axle-lifted': a support would carry less than nothing: the load's centre is outside the supports and the vehicle would tip (the other figures do not hold then).
 */
export type BalanceCode = 'axle-over' | 'gross-over' | 'steer-light' | 'lateral-imbalance' | 'axle-lifted';

export interface BalanceFinding {
  code: BalanceCode;
  /** The support it is about (not for 'gross-over'). */
  group?: AxleGroupId;
  /** The measured figure: kg, or a share for 'steer-light' and 'lateral-imbalance'. */
  value: number;
  limit: number;
  message: string;
}

/** The weight and balance at one moment: leaving the depot, or after a stop's unload. */
export interface BalanceState {
  /** 'depot' at departure, else the stop id. */
  at: string;
  /** -1 at departure, else the stop's place in the sequence. */
  index: number;
  /** kg of cases on board. */
  payload: number;
  /** kg of pallets on board (`palletTare` × pallets). */
  tare: number;
  /** kg of `extraLoads`. */
  extra: number;
  /** kg in all: the empty vehicle, cases, pallets and extras. Equals the axle groups' loads added up. */
  gross: number;
  /** Centre of the cases and pallets along the floor, m from its front; null with nothing on board. */
  centre: number | null;
  /** Their centre across the floor, m right of the centreline; null with nothing on board. */
  lateral: number | null;
  axles: AxleGroupLoad[];
  findings: BalanceFinding[];
  ok: boolean;
}

/** Where a pallet stands on the load floor, m: front to back along x, left to right across y (from the centreline). */
export interface FloorPlace {
  pallet: string;
  row: number;
  lane: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** The weight and balance of a load plan: at departure and after each stop. */
export interface BalanceReport {
  kind: VehicleSpec['kind'];
  name?: string;
  departure: BalanceState;
  stops: BalanceState[];
  /** Every state is free of findings. */
  ok: boolean;
  /** Cases without a `weight` (counted as 0 kg). */
  unweighed: number;
  places: FloorPlace[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d || 0;
const fmt = (v: number, d = 1) => String(round(v, d));
const EPS = 1e-9;
const MAX_POS = 100;
const MAX_KG = 1_000_000;

const COMMON = ['name', 'floor', 'steer', 'drive', 'grossLimit', 'minSteerShare', 'maxLateralShare', 'palletTare', 'extraLoads'];
const FIELDS = { rigid: [...COMMON, 'kind', 'empty'], 'tractor-trailer': [...COMMON, 'kind', 'kingpin', 'trailer', 'tractorEmpty', 'trailerEmpty'] };

/**
 * Every problem with a vehicle, as "path: message". With the plan, also
 * checks that the plan's rows fit the floor (`floor.rows` one per row, rows
 * not overlapping, each row no wider than the floor, the last one ending on
 * it when `floor.length` is given). An empty list means it can be used.
 */
export function vehicleIssues(input: unknown, plan?: Pick<LoadPlan, 'pallets' | 'trailer'>): string[] {
  const out: string[] = [];
  const add = (path: string, message: string) => out.push(`${path}: ${message}`);
  if (!isObj(input)) return ['vehicle: must be an object { kind: "rigid" | "tractor-trailer", floor, steer, drive, ... }'];
  const kind = input.kind;
  if (kind !== 'rigid' && kind !== 'tractor-trailer') return [`kind: must be "rigid" or "tractor-trailer", got ${JSON.stringify(kind)}`];
  for (const k of Object.keys(input)) if (!FIELDS[kind].includes(k)) add(k, `unknown field for a ${kind} vehicle (the fields are ${FIELDS[kind].join(', ')})`);
  if (input.name !== undefined && typeof input.name !== 'string') add('name', 'must be a string');
  const pos = (v: unknown) => isNum(v) && Math.abs(v) <= MAX_POS;
  const kg = (v: unknown) => isNum(v) && v >= 0 && v <= MAX_KG;
  const optKg = (o: Obj, k: string, path: string) => {
    if (o[k] !== undefined && !kg(o[k])) add(`${path}${k}`, `must be a mass in kg, from 0 to ${MAX_KG}`);
  };
  const share = (k: string) => {
    if (input[k] !== undefined && !(isNum(input[k]) && (input[k] as number) >= 0 && (input[k] as number) <= 1)) add(k, 'must be a share from 0 to 1');
  };
  const group = (k: string, track = true) => {
    const g = input[k];
    if (!isObj(g)) return add(k, `must be an object { position, empty?, limit?${track ? ', track?' : ''} }`);
    const fields = track ? ['position', 'empty', 'limit', 'track'] : ['position', 'empty', 'limit'];
    for (const f of Object.keys(g)) if (!fields.includes(f)) add(`${k}.${f}`, `unknown field (the fields are ${fields.join(', ')})`);
    if (!pos(g.position)) add(`${k}.position`, `must be metres from the front of the load floor (negative ahead of it), at most ${MAX_POS} either way`);
    optKg(g, 'empty', `${k}.`);
    optKg(g, 'limit', `${k}.`);
    if (track && g.track !== undefined && !(isNum(g.track) && g.track > 0 && g.track <= 10)) add(`${k}.track`, 'must be a width in metres, > 0 and at most 10');
  };
  const mass = (k: string) => {
    const m = input[k];
    if (m === undefined) return;
    if (!isObj(m)) return add(k, 'must be an object { weight, position }');
    for (const f of Object.keys(m)) if (f !== 'weight' && f !== 'position') add(`${k}.${f}`, 'unknown field (the fields are weight, position)');
    if (!kg(m.weight)) add(`${k}.weight`, `must be a mass in kg, from 0 to ${MAX_KG}`);
    if (!pos(m.position)) add(`${k}.position`, 'must be metres from the front of the load floor');
  };
  const both = (massKey: string, groups: string[]) => {
    if (input[massKey] !== undefined && groups.some((g) => isObj(input[g]) && (input[g] as Obj).empty !== undefined)) add(massKey, `give the empty weight either as ${massKey} or as ${groups.map((g) => `${g}.empty`).join(' and ')}, not both`);
  };

  // The floor.
  const f = input.floor;
  if (!isObj(f)) add('floor', 'must be an object { width, length?, front?, gap?, bulkhead?, laneGap?, rows? }');
  else {
    const ff = ['width', 'length', 'front', 'gap', 'bulkhead', 'laneGap', 'rows'];
    for (const k of Object.keys(f)) if (!ff.includes(k)) add(`floor.${k}`, `unknown field (the fields are ${ff.join(', ')})`);
    if (!(isNum(f.width) && f.width > 0 && f.width <= 10)) add('floor.width', 'must be a width in metres, > 0 and at most 10');
    if (f.length !== undefined && !(isNum(f.length) && f.length > 0 && f.length <= MAX_POS)) add('floor.length', `must be a length in metres, > 0 and at most ${MAX_POS}`);
    for (const k of ['front', 'gap', 'bulkhead', 'laneGap']) if (f[k] !== undefined && !(isNum(f[k]) && (f[k] as number) >= 0 && (f[k] as number) <= MAX_POS)) add(`floor.${k}`, 'must be metres, ≥ 0');
    if (f.rows !== undefined && !(Array.isArray(f.rows) && f.rows.every((v) => isNum(v) && v >= 0 && v <= MAX_POS))) add('floor.rows', 'must be a list of row front edges, m from the front of the floor (each ≥ 0)');
  }

  group('steer');
  group('drive');
  for (const k of ['grossLimit', 'palletTare']) optKg(input, k, '');
  share('minSteerShare');
  share('maxLateralShare');
  if (kind === 'rigid') {
    mass('empty');
    both('empty', ['steer', 'drive']);
  } else {
    group('kingpin', false);
    group('trailer');
    mass('tractorEmpty');
    mass('trailerEmpty');
    both('tractorEmpty', ['steer', 'drive']);
    both('trailerEmpty', ['kingpin', 'trailer']);
  }
  const at = (k: string) => (isObj(input[k]) && pos((input[k] as Obj).position) ? ((input[k] as Obj).position as number) : undefined);
  const [s, d] = [at('steer'), at('drive')];
  if (s !== undefined && d !== undefined && !(d > s)) add('drive.position', `must be behind the steer axle group (more than ${s} m), got ${d} m`);
  if (kind === 'tractor-trailer') {
    const [k, t] = [at('kingpin'), at('trailer')];
    if (k !== undefined && t !== undefined && !(t > k)) add('trailer.position', `must be behind the kingpin (more than ${k} m), got ${t} m`);
    // The fifth wheel sits on the tractor between its axle groups: behind the
    // steer group and at most at the drive group's centre. Outside that span
    // the lever rule would lift the steer axle (behind the drive group) or
    // put the trailer ahead of the cab (ahead of the steer group).
    if (k !== undefined && s !== undefined && !(k > s)) add('kingpin.position', `must be behind the tractor's steer axle group (more than ${s} m), got ${k} m`);
    else if (k !== undefined && d !== undefined && s !== undefined && d > s && k > d) add('kingpin.position', `must be at or ahead of the centre of the tractor's drive axle group (at most ${d} m), got ${k} m: a fifth wheel behind the drive axles would take weight off the steer axle`);
  }
  if (input.maxLateralShare !== undefined) {
    const tracks = (kind === 'rigid' ? ['steer', 'drive'] : ['steer', 'drive', 'trailer']).filter((g) => isObj(input[g]) && (input[g] as Obj).track !== undefined);
    if (!tracks.length) add('maxLateralShare', 'needs a track on at least one axle group (the imbalance is worked out from it)');
  }
  if (input.extraLoads !== undefined) {
    if (!Array.isArray(input.extraLoads)) add('extraLoads', 'must be a list of { name?, weight, position, lateral?, on? }');
    else
      input.extraLoads.forEach((e, i) => {
        const p = `extraLoads[${i}]`;
        if (!isObj(e)) return add(p, 'must be an object { name?, weight, position, lateral?, on? }');
        const ef = ['name', 'weight', 'position', 'lateral', 'on'];
        for (const k of Object.keys(e)) if (!ef.includes(k)) add(`${p}.${k}`, `unknown field (the fields are ${ef.join(', ')})`);
        if (e.name !== undefined && typeof e.name !== 'string') add(`${p}.name`, 'must be a string');
        if (!kg(e.weight)) add(`${p}.weight`, `must be a mass in kg, from 0 to ${MAX_KG}`);
        if (!pos(e.position)) add(`${p}.position`, 'must be metres from the front of the load floor');
        if (e.lateral !== undefined && !(isNum(e.lateral) && Math.abs(e.lateral) <= 10)) add(`${p}.lateral`, 'must be metres right of the centreline (negative left), at most 10 either way');
        if (kind === 'rigid' && e.on !== undefined) add(`${p}.on`, 'only for a tractor-trailer (a rigid truck is one body)');
        if (kind === 'tractor-trailer' && e.on !== 'tractor' && e.on !== 'trailer') add(`${p}.on`, `must be "tractor" or "trailer" (the body it rests on), got ${JSON.stringify(e.on)}`);
      });
  }
  if (out.length || !plan) return out;
  // The plan on the floor.
  const v = input as unknown as VehicleSpec;
  const rows = rowCount(plan);
  if (v.floor.rows && v.floor.rows.length !== rows) return [`floor.rows: gives ${v.floor.rows.length} row front${v.floor.rows.length === 1 ? '' : 's'}, but the plan has ${rows} row${rows === 1 ? '' : 's'}`];
  const layout = floorLayout(plan, v.floor);
  layout.rows.forEach((r, i) => {
    if (r.width > v.floor.width + 1e-6) add(`floor.width`, `row ${i + 1} is ${fmt(r.width, 3)} m wide, wider than the floor (${v.floor.width} m)`);
    const next = layout.rows[i + 1];
    if (next && next.x0 < r.x0 + r.length - 1e-6) add('floor.rows', `row ${i + 2} starts at ${fmt(next.x0, 3)} m, before row ${i + 1} ends (${fmt(r.x0 + r.length, 3)} m)`);
  });
  const last = layout.rows[layout.rows.length - 1];
  if (last && v.floor.length !== undefined && last.x0 + last.length > v.floor.length + 1e-6) add('floor.length', `the last row ends at ${fmt(last.x0 + last.length, 3)} m, past the end of the floor (${v.floor.length} m)`);
  return out;
}

function rowCount(plan: Pick<LoadPlan, 'trailer'>): number {
  return plan.trailer.compartments.reduce((n, c) => n + c.rows.length, 0);
}

/** The rows of the plan on the floor and each pallet's place. */
function floorLayout(plan: Pick<LoadPlan, 'pallets' | 'trailer'>, floor: VehicleFloor): { rows: { x0: number; length: number; width: number }[]; places: FloorPlace[] } {
  const byId = new Map(plan.pallets.map((p) => [p.id, p]));
  const longest = Math.max(0, ...plan.pallets.map((p) => p.size[0]));
  const widest = Math.max(0, ...plan.pallets.map((p) => p.size[1]));
  const laneGap = floor.laneGap ?? 0;
  const rows: { x0: number; length: number; width: number }[] = [];
  const places: FloorPlace[] = [];
  let x = floor.front ?? 0;
  let row = 0;
  plan.trailer.compartments.forEach((c, ci) => {
    if (ci > 0) x += floor.bulkhead ?? 0;
    for (const r of c.rows) {
      const x0 = floor.rows ? floor.rows[row]! : x;
      const sizes = r.map((id) => (id === null ? [longest, widest] : byId.get(id)?.size ?? [longest, widest]));
      const length = Math.max(0, ...sizes.map((s) => s[0]!));
      const width = sizes.reduce((w, s) => w + s[1]!, 0) + laneGap * Math.max(0, r.length - 1);
      let y = -width / 2;
      r.forEach((id, lane) => {
        const [l, w] = sizes[lane]! as [number, number];
        if (id !== null) places.push({ pallet: id, row, lane, x0: round(x0, 6), x1: round(x0 + l, 6), y0: round(y, 6), y1: round(y + w, 6) });
        y += w + laneGap;
      });
      rows.push({ x0, length, width });
      x = x0 + length + (floor.gap ?? 0);
      row++;
    }
  });
  return { rows, places };
}

/**
 * Where each pallet of the plan stands on the vehicle's load floor (see
 * `VehicleFloor`): its row and lane, and its footprint in metres, x from the
 * front of the floor, y from the centreline (right positive, looking
 * forward). Pallets with no place in the trailer are left out.
 */
export function floorPlaces(plan: Pick<LoadPlan, 'pallets' | 'trailer'>, vehicle: Pick<VehicleSpec, 'floor'>): FloorPlace[] {
  return floorLayout(plan, vehicle.floor).places;
}

/** Load and side moment on a support. */
interface Acc {
  r: number;
  m: number;
}

/** Share a point weight between a front support at `a` and a rear one at `b` (moments about each). */
function share(acc: [Acc, Acc], a: number, b: number, w: number, x: number, y: number): void {
  const rear = (x - a) / (b - a);
  acc[0].r += w * (1 - rear);
  acc[0].m += w * y * (1 - rear);
  acc[1].r += w * rear;
  acc[1].m += w * y * rear;
}

/**
 * The load on each support from point weights, by statics. Each body is a
 * rigid beam on two supports, so the loads follow from the balance of
 * forces and moments: a weight W at x between a front support at a and a
 * rear one at b puts W·(b − x)/(b − a) on the front one and W·(x − a)/(b − a)
 * on the rear one (outside them, one share goes negative: the vehicle would
 * tip). A rigid truck rests on its steer and drive groups. A tractor-trailer:
 * the trailer rests on the kingpin and its axle group; the kingpin's load is
 * then a point weight on the tractor at the kingpin, shared between steer and
 * drive the same way. The empty vehicle is added per support (`empty`) or as
 * a point weight at its centre. Side to side: each weight's moment about the
 * centreline (W·y) goes to the supports in the same shares as its weight; a
 * group with a `track` t carries load/2 ∓ moment/t on its left and right
 * wheels. The kingpin passes its side moment on to the tractor too (the
 * fifth wheel is taken as stiff in roll). The vehicle is not validated
 * here: check it with `vehicleIssues` first.
 */
export function weighAxles(vehicle: VehicleSpec, loads: readonly PointLoad[]): { axles: AxleGroupLoad[]; gross: number } {
  const z = (): Acc => ({ r: 0, m: 0 });
  const steer = z();
  const drive = z();
  const s = vehicle.steer.position;
  const d = vehicle.drive.position;
  const extras: PointLoad[] = (vehicle.extraLoads ?? []).map((e) => ({ weight: e.weight, x: e.position, y: e.lateral ?? 0, ...(e.on ? { on: e.on } : {}) }));
  const all = [...loads, ...extras];
  steer.r += vehicle.steer.empty ?? 0;
  drive.r += vehicle.drive.empty ?? 0;
  const out: AxleGroupLoad[] = [];
  const row = (group: AxleGroupId, spec: { position: number; limit?: number; track?: number }, a: Acc, total: number): AxleGroupLoad => {
    const g: AxleGroupLoad = { group, position: spec.position, load: round(a.r), share: total > EPS ? round(a.r / total, 6) : 0 };
    if (spec.limit !== undefined) g.limit = spec.limit;
    if (spec.track !== undefined) {
      g.left = round(a.r / 2 - a.m / spec.track);
      g.right = round(a.r / 2 + a.m / spec.track);
      g.imbalance = Math.abs(a.r) > EPS ? round(Math.abs((2 * a.m) / spec.track) / Math.abs(a.r), 6) : 0;
    }
    return g;
  };
  if (vehicle.kind === 'rigid') {
    if (vehicle.empty) share([steer, drive], s, d, vehicle.empty.weight, vehicle.empty.position, 0);
    for (const l of all) share([steer, drive], s, d, l.weight, l.x, l.y ?? 0);
    const gross = steer.r + drive.r;
    out.push(row('steer', vehicle.steer, steer, gross), row('drive', vehicle.drive, drive, gross));
    return { axles: out, gross: round(gross) };
  }
  const king = z();
  const trailer = z();
  const k = vehicle.kingpin.position;
  const t = vehicle.trailer.position;
  king.r += vehicle.kingpin.empty ?? 0;
  trailer.r += vehicle.trailer.empty ?? 0;
  if (vehicle.trailerEmpty) share([king, trailer], k, t, vehicle.trailerEmpty.weight, vehicle.trailerEmpty.position, 0);
  if (vehicle.tractorEmpty) share([steer, drive], s, d, vehicle.tractorEmpty.weight, vehicle.tractorEmpty.position, 0);
  for (const l of all) {
    if (l.on === 'tractor') share([steer, drive], s, d, l.weight, l.x, l.y ?? 0);
    else share([king, trailer], k, t, l.weight, l.x, l.y ?? 0);
  }
  // The kingpin's load, and its side moment, onto the tractor at the fifth wheel.
  const rear = (k - s) / (d - s);
  steer.r += king.r * (1 - rear);
  steer.m += king.m * (1 - rear);
  drive.r += king.r * rear;
  drive.m += king.m * rear;
  const gross = steer.r + drive.r + trailer.r;
  out.push(row('steer', vehicle.steer, steer, gross), row('drive', vehicle.drive, drive, gross), row('trailer', vehicle.trailer, trailer, gross), row('kingpin', vehicle.kingpin, king, king.r + trailer.r));
  return { axles: out, gross: round(gross) };
}

const NAMES: Record<AxleGroupId, string> = { steer: 'steer axle group', drive: 'drive axle group', trailer: 'trailer axle group', kingpin: 'kingpin' };

/** The findings for one state's figures. */
function findingsOf(vehicle: VehicleSpec, axles: AxleGroupLoad[], gross: number): BalanceFinding[] {
  const out: BalanceFinding[] = [];
  for (const a of axles)
    if (a.load < -1e-6) out.push({ code: 'axle-lifted', group: a.group, value: a.load, limit: 0, message: `the ${NAMES[a.group]} would carry ${fmt(a.load)} kg: the load's centre is outside the supports and the ${a.group === 'kingpin' || a.group === 'trailer' ? 'trailer' : 'vehicle'} would tip` });
  for (const a of axles)
    if (a.limit !== undefined && a.load > a.limit + 1e-6) out.push({ code: 'axle-over', group: a.group, value: a.load, limit: a.limit, message: `the ${NAMES[a.group]} carries ${fmt(a.load)} kg, over its ${fmt(a.limit)} kg limit by ${fmt(a.load - a.limit)} kg` });
  if (vehicle.grossLimit !== undefined && gross > vehicle.grossLimit + 1e-6) out.push({ code: 'gross-over', value: gross, limit: vehicle.grossLimit, message: `the gross is ${fmt(gross)} kg, over the ${fmt(vehicle.grossLimit)} kg limit by ${fmt(gross - vehicle.grossLimit)} kg` });
  const steer = axles.find((a) => a.group === 'steer')!;
  if (vehicle.minSteerShare !== undefined && gross > EPS && steer.share < vehicle.minSteerShare - 1e-9)
    out.push({ code: 'steer-light', group: 'steer', value: steer.share, limit: vehicle.minSteerShare, message: `the steer axle group carries ${fmt(steer.share * 100)}% of the gross (${fmt(steer.load)} kg), less than ${fmt(vehicle.minSteerShare * 100)}%` });
  if (vehicle.maxLateralShare !== undefined)
    for (const a of axles)
      if (a.imbalance !== undefined && a.imbalance > vehicle.maxLateralShare + 1e-9)
        out.push({ code: 'lateral-imbalance', group: a.group, value: a.imbalance, limit: vehicle.maxLateralShare, message: `the ${NAMES[a.group]} carries ${fmt(a.left!)} kg on the left and ${fmt(a.right!)} kg on the right: out of balance by ${fmt(a.imbalance * 100)}% of its load, more than ${fmt(vehicle.maxLateralShare * 100)}%` });
  return out;
}

/**
 * The weight and balance with the given cases on board. Each case's weight
 * acts at the centre of its box on the floor, each pallet's tare at the
 * pallet's centre (every pallet stays on board). Used for the departure
 * state and for each stop.
 */
export function balanceOf(vehicle: VehicleSpec, places: readonly FloorPlace[], cases: readonly CaseSpec[], at: string, index: number): BalanceState {
  const placeOf = new Map(places.map((p) => [p.pallet, p]));
  // One point load per case, at its box's centre on the floor. (Not one per pallet at its centre of
  // gravity: that gives the right loads but not the right side moments, which depend on x and y together.)
  const loads: PointLoad[] = [];
  let payload = 0;
  for (const c of cases) {
    const w = c.weight ?? 0;
    const p = placeOf.get(c.pallet);
    if (!w || !p) continue;
    const b = caseBox(c);
    loads.push({ weight: w, x: p.x0 + (b.x0 + b.x1) / 2, y: p.y0 + (b.y0 + b.y1) / 2 });
    payload += w;
  }
  const tareEach = vehicle.palletTare ?? 0;
  const tare = tareEach * places.length;
  if (tareEach > 0) for (const p of places) loads.push({ weight: tareEach, x: (p.x0 + p.x1) / 2, y: (p.y0 + p.y1) / 2 });
  const onFloor = loads.reduce((n, l) => n + l.weight, 0);
  const { axles, gross } = weighAxles(vehicle, loads);
  const findings = findingsOf(vehicle, axles, gross);
  return {
    at,
    index,
    payload: round(payload),
    tare: round(tare),
    extra: round((vehicle.extraLoads ?? []).reduce((n, e) => n + e.weight, 0)),
    gross,
    centre: onFloor > EPS ? round(loads.reduce((n, l) => n + l.weight * l.x, 0) / onFloor, 4) : null,
    lateral: onFloor > EPS ? round(loads.reduce((n, l) => n + l.weight * (l.y ?? 0), 0) / onFloor, 4) : null,
    axles,
    findings,
    ok: !findings.length,
  };
}

/** The vehicle, checked against the plan: throws a RangeError listing every problem. */
export function assertVehicle(vehicle: unknown, plan: Pick<LoadPlan, 'pallets' | 'trailer'>): VehicleSpec {
  const issues = vehicleIssues(vehicle, plan);
  if (issues.length) throw new RangeError(`Invalid vehicle:\n${issues.map((i) => `  ${i}`).join('\n')}`);
  return vehicle as VehicleSpec;
}

/**
 * The weight and balance of a load plan on a vehicle: leaving the depot with
 * everything on board, then after each stop's unload (the stop's cases off;
 * rehandled cases go back where they were, so they weigh where they did).
 * Settling hanging cases (see "Stacking rules") only lowers cases, which
 * changes no figure here. `vehicle` defaults to the plan's own. The plan is
 * not validated here (`simulateDelivery` does that); the vehicle is.
 */
export function checkBalance(plan: LoadPlan, vehicle: VehicleSpec | undefined = plan.vehicle): BalanceReport {
  if (vehicle === undefined) throw new TypeError('checkBalance: give a vehicle, or a plan with one');
  assertVehicle(vehicle, plan);
  const places = floorPlaces(plan, vehicle);
  let onBoard = plan.cases;
  const departure = balanceOf(vehicle, places, onBoard, 'depot', -1);
  const stops = plan.stops.map((stop, k) => {
    onBoard = onBoard.filter((c) => c.stop !== stop);
    return balanceOf(vehicle, places, onBoard, stop, k);
  });
  const report: BalanceReport = { kind: vehicle.kind, departure, stops, ok: departure.ok && stops.every((s) => s.ok), unweighed: plan.cases.filter((c) => c.weight === undefined).length, places };
  if (vehicle.name !== undefined) report.name = vehicle.name;
  return report;
}
