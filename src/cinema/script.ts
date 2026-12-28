// A cinema script: the camera, sky, trucks, building and cutaway of a film,
// as plain JSON beside a scenario. This file holds its format, checks and JSON
// Schema (no three.js, so the CLI can check a script without loading it);
// src/cinema/apply.ts puts one on a FlowView.
import { type PointOfInterest, type Shot, type TourOptions, shotIssues, shotWarnings, tour } from './camera.js';
import type { BuildingShellOptions, DollhouseOptions, WallFaderOptions } from './cutaway.js';
import type { EnvironmentSpec } from './environment.js';
import { type EditClip, LOOK_NAMES, LOOK_RANGES, type LookSpec } from './look.js';
import { EASES, type Keyed } from './math.js';
import type { InteriorOptions } from './interior.js';
import type { PersonSpec } from './people.js';
import { QUALITY_NAMES, type QualityName } from './quality.js';
import { type CinemaTheme, DEFAULT_COLORS, SURFACE_NAMES, parseColor } from './theme.js';
import type { TractorSpec } from './truck.js';
import type { YardOptions } from './yard.js';
import type { ModelSpec } from '../three/models.js';

/**
 * A model file for a script's `models`: its name in the caller's folder, with
 * how to fit it. `src` may be a list for people (each person is one of them),
 * or a folder ending in "/" that holds openflow3d's own people files.
 */
export interface CinemaModelSpec extends Pick<ModelSpec, 'rotateY' | 'offset' | 'up' | 'scale' | 'rotation' | 'fit' | 'tint' | 'animation'>, Pick<TractorSpec, 'node' | 'hitch' | 'steer' | 'wheels' | 'wheelbase'> {
  src: string | string[];
  /** For `trailer`: names of the parts that can turn see-through. */
  shell?: string[];
  /** For `forklift`: metres from the model's origin forward to the middle of the load on its forks (default 0.6), and what goes up and down: a part's name or, for a model in one piece, how many metres forward its forks begin. */
  reach?: number;
  forks?: string | number;
}

/** A cinema script (version 1). */
export interface CinemaScript {
  cinema: 1;
  $schema?: string;
  /** The film's title (a page's title when built with a scenario). */
  title?: string;
  /** The camera: either `shots`, or a `tour` of points of interest. Without it, the viewer keeps the camera. */
  camera?: { shots: Shot[] } | { tour: PointOfInterest[]; start?: number; stop?: number; move?: number; drift?: number; arc?: number; loops?: number };
  /** Sky, sun and weather. Leave out to keep the view's lighting. */
  sky?: EnvironmentSpec;
  quality?: QualityName;
  /** Trucks that really drive to the dock doors: true for every dock, or a list of dock ids. */
  trucks?: boolean | string[];
  /** Stations drawn as stretch wrappers: a list of station ids. */
  wrappers?: string[];
  /** A building shell round the layout, for the cutaway and fading walls; `yardColor` lays asphalt outside it. */
  building?: BuildingShellOptions & { yardColor?: number };
  /** Lift the building's storeys and roof by time. Needs `building`. */
  cutaway?: DollhouseOptions;
  /** Fade walls between the camera and its subject: true, or options. Needs `building`. */
  fadeWalls?: boolean | WallFaderOptions;
  /** Light and lens: reflections, glow, ambient occlusion, depth of field, grading. true for the defaults. */
  look?: boolean | LookSpec;
  /** Colours, logo and surface materials of the building, yard, trucks and people. */
  theme?: CinemaTheme;
  /**
   * Model files that replace built-in shapes, by key: `tractor`, `trailer`,
   * `forklift`, `agv`, `person`, `pallet`, `case`, or any of the view's model
   * slots (`node:<id>`, `vehicle:<kind>`, `load:<kind>`...). Loaded with
   * `loadCinemaAssets`, or embedded by `openflow3d build`.
   */
  models?: Record<string, string | CinemaModelSpec>;
  /** A yard at dock height round the building: bays, road, parked trailers, lights, trees. true for the defaults. Needs `building`. */
  yard?: boolean | YardOptions;
  /** What fills the hall: racking, floor markings, stock, rails, columns. Needs `building`. */
  interior?: InteriorOptions;
  /** People walking, carrying, pushing, working and lifting. */
  people?: PersonSpec[];
  /** Outbound docks whose trailers a forklift loads, pallet by pallet: a list of dock ids. */
  loaders?: string[];
  /** How see-through the trailers are, 0 to 1. Default 1, or 0 with a `yard`. */
  xray?: Keyed;
  /** The finished film's cut: stretches of simulation time and how fast each plays (see `filmEdit`). */
  edit?: EditClip[];
  /** Captions from the shots' titles: true (default; hidden in a capture), 'always' (burned into captured frames too), or false. */
  captions?: boolean | 'always';
  /** Playback speed of a built page, simulated seconds per second. */
  speed?: number;
}

/** A problem in a cinema script, with the path to the field. */
export interface CinemaIssue {
  path: string;
  message: string;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Fields each part of a script may have (also what the JSON Schema lists). */
export const CINEMA_FIELDS = {
  script: ['cinema', '$schema', 'title', 'camera', 'sky', 'quality', 'trucks', 'wrappers', 'building', 'cutaway', 'fadeWalls', 'captions', 'speed', 'look', 'theme', 'models', 'yard', 'interior', 'people', 'loaders', 'xray', 'edit'],
  tour: ['tour', 'start', 'stop', 'move', 'drift', 'arc', 'loops'],
  poi: ['at', 'distance', 'azimuth', 'elevation', 'stop', 'title', 'caption'],
  sky: ['hour', 'latitude', 'day', 'north', 'weather', 'seed'],
  weather: ['cloud', 'rain', 'fog', 'lightning', 'variation'],
  building: ['x0', 'x1', 'z0', 'z1', 'height', 'storeys', 'openings', 'wallColor', 'roofColor', 'yardColor', 'thickness', 'style', 'sign', 'office'],
  opening: ['wall', 'at', 'width', 'height', 'kind', 'label', 'closed', 'trailer'],
  cutaway: ['open', 'lift', 'stagger', 'fade', 'ease'],
  fadeWalls: ['min', 'margin', 'amount'],
  look: ['preset', 'interior', 'exposure', 'contrast', 'saturation', 'warmth', 'bloom', 'occlusion', 'vignette', 'blur', 'focus'],
  theme: ['colors', 'surfaces', 'logo', 'vests'],
  surface: ['map', 'tile', 'roughness', 'metalness', 'texture'],
  logo: ['src', 'aspect', 'width', 'trailers'],
  model: ['src', 'rotateY', 'offset', 'up', 'scale', 'rotation', 'fit', 'tint', 'animation', 'node', 'hitch', 'steer', 'wheels', 'wheelbase', 'shell', 'reach', 'forks'],
  yard: ['drop', 'depth', 'margin', 'parked', 'surroundings', 'seed'],
  interior: ['racks', 'zones', 'stock', 'rails', 'columns', 'clear', 'seed'],
  racks: ['x0', 'x1', 'z0', 'z1', 'along', 'levels', 'pitch', 'aisle', 'fill'],
  zone: ['kind', 'x0', 'x1', 'z0', 'z1'],
  stock: ['x', 'z', 'yaw', 'height'],
  rail: ['from', 'to'],
  person: ['action', 'path', 'facing', 'start', 'speed', 'loop', 'look'],
  clip: ['from', 'to', 'rate'],
  // `sky` also takes `lamps`: added after 1.5.1, so `sky` keeps the type it was released with.
  lamps: ['at', 'spacing', 'margin', 'height', 'color', 'lights'],
} as const;

const suggest = (k: string, known: readonly string[]) => {
  const near = known.find((x) => x.toLowerCase() === k.toLowerCase() || (x.startsWith(k) && k.length > 2));
  return near ? ` (did you mean "${near}"?)` : '';
};

/**
 * Every problem in a cinema script, with paths (empty when it is valid). With
 * `scenario`, names of nodes and docks (`node:`, `truck:`, `trucks`) are
 * checked against it. Errors only: `cinemaWarnings` lists what works but is
 * probably not meant.
 */
export function validateCinema(script: unknown, opts: { scenario?: { nodes?: { id?: unknown; type?: unknown }[] } } = {}): CinemaIssue[] {
  const out: CinemaIssue[] = [];
  const err = (path: string, message: string) => out.push({ path, message });
  if (!isObj(script)) return [{ path: '', message: 'a cinema script must be a JSON object' }];
  const s = script as Record<string, unknown>;
  if (s.cinema !== 1) err('cinema', `must be 1 (the script version), got ${JSON.stringify(s.cinema)}`);
  const known = (o: Record<string, unknown>, fields: readonly string[], path: string) => {
    for (const k of Object.keys(o)) if (!fields.includes(k)) err(`${path}${path ? '.' : ''}${k}`, `unknown field${suggest(k, fields)} (expected ${fields.join(', ')})`);
  };
  known(s, CINEMA_FIELDS.script, '');
  if (s.title !== undefined && typeof s.title !== 'string') err('title', 'must be text');
  if (s.quality !== undefined && !QUALITY_NAMES.includes(s.quality as QualityName)) err('quality', `must be one of ${QUALITY_NAMES.join(', ')}`);
  if (s.speed !== undefined && (!isNum(s.speed) || s.speed <= 0)) err('speed', 'must be a number > 0');
  if (s.captions !== undefined && typeof s.captions !== 'boolean' && s.captions !== 'always') err('captions', 'must be true, false or "always"');
  const keyed = (v: unknown, path: string, min = -Infinity, max = Infinity) => {
    const ok = (x: unknown) => isNum(x) && x >= min && x <= max;
    const bad = `must be a number${min > -Infinity ? ` from ${min} to ${max}` : ''}, or [time, value] pairs in time order`;
    if (ok(v)) return;
    if (!Array.isArray(v) || !v.length) return err(path, bad);
    let last = -Infinity;
    v.forEach((k: unknown, i) => {
      if (!Array.isArray(k) || k.length !== 2 || !isNum(k[0]) || !ok(k[1])) return err(`${path}[${i}]`, bad);
      if (k[0] < last) err(`${path}[${i}]`, 'times must be in order');
      last = k[0];
    });
  };
  const number = (o: Record<string, unknown>, k: string, path: string, min = -Infinity, max = Infinity) => {
    if (o[k] !== undefined && (!isNum(o[k]) || (o[k] as number) < min || (o[k] as number) > max)) err(`${path}.${k}`, `must be a number${min > -Infinity ? ` from ${min}${max < Infinity ? ` to ${max}` : ''}` : ''}`);
  };

  const flag = (o: Record<string, unknown>, k: string, path: string) => {
    if (o[k] !== undefined && typeof o[k] !== 'boolean') err(`${path}.${k}`, 'must be true or false');
  };

  const ids = opts.scenario?.nodes ? new Set(opts.scenario.nodes.map((n) => String(n?.id))) : null;
  const docks = opts.scenario?.nodes ? new Set(opts.scenario.nodes.filter((n) => n?.type === 'dock').map((n) => String(n.id))) : null;
  const ref = (a: unknown, path: string) => {
    if (typeof a !== 'string') return;
    const [kind, id] = [a.slice(0, a.indexOf(':')), a.slice(a.indexOf(':') + 1)];
    if (kind === 'node' && ids && !ids.has(id)) err(path, `no node "${id}" in the scenario`);
    if (kind === 'vehicle' && ids && !ids.has(id.split('/')[0]!)) err(path, `no fleet "${id.split('/')[0]}" in the scenario`);
    if (kind === 'truck' && docks && !docks.has(id)) err(path, `no dock "${id}" in the scenario`);
    if (kind === 'loader' && !(Array.isArray(s.loaders) && s.loaders.includes(id))) err(path, `"${a}" needs "${id}" in the script's "loaders"`);
    if (kind === 'truck' && !s.trucks) err(path, `"${a}" needs "trucks" in the script`);
  };

  if (s.camera !== undefined) {
    const c = s.camera;
    if (!isObj(c)) err('camera', 'must be { shots: [...] } or { tour: [...] }');
    else if ('shots' in c && 'tour' in c) err('camera', 'give shots or a tour, not both');
    else if ('shots' in c) {
      known(c, ['shots'], 'camera');
      const issues = shotIssues(c.shots, 'camera.shots');
      out.push(...issues);
      if (!issues.length)
        (c.shots as Shot[]).forEach((sh, i) => {
          const p = `camera.shots[${i}]`;
          for (const k of ['around', 'target', 'focus'] as const) if (k in sh) ref((sh as unknown as Record<string, unknown>)[k], `${p}.${k}`);
          if (sh.kind === 'keys') sh.keys.forEach((k, j) => ref(k.target, `${p}.keys[${j}].target`));
        });
    } else if ('tour' in c) {
      known(c, CINEMA_FIELDS.tour, 'camera');
      for (const k of ['start', 'stop', 'move', 'drift', 'arc', 'loops'] as const) number(c, k, 'camera', k === 'start' || k === 'drift' || k === 'arc' ? -Infinity : k === 'stop' ? 0.1 : 0);
      if (!Array.isArray(c.tour) || !c.tour.length) err('camera.tour', 'must be a list of at least one point of interest');
      else
        c.tour.forEach((p: unknown, i) => {
          const pp = `camera.tour[${i}]`;
          if (!isObj(p)) return err(pp, 'must be a point of interest { at, distance?, azimuth?, elevation?, stop?, title?, caption? }');
          known(p, CINEMA_FIELDS.poi, pp);
          if (!(Array.isArray(p.at) && p.at.length === 3 && p.at.every(isNum)) && !(typeof p.at === 'string' && p.at)) err(`${pp}.at`, 'must be a point [x, y, z] or the name of a target');
          else ref(p.at, `${pp}.at`);
          number(p, 'distance', pp, 0.1);
          number(p, 'azimuth', pp);
          number(p, 'elevation', pp, -89, 89);
          number(p, 'stop', pp, 0.1);
          for (const k of ['title', 'caption']) if (p[k] !== undefined && typeof p[k] !== 'string') err(`${pp}.${k}`, 'must be text');
        });
    } else err('camera', 'must be { shots: [...] } or { tour: [...] }');
  }

  if (s.sky !== undefined) {
    if (!isObj(s.sky)) err('sky', 'must be an object');
    else {
      known(s.sky, [...CINEMA_FIELDS.sky, 'lamps'], 'sky');
      if (s.sky.hour !== undefined) keyed(s.sky.hour, 'sky.hour', 0, 24);
      number(s.sky, 'latitude', 'sky', -90, 90);
      number(s.sky, 'day', 'sky', 1, 366);
      number(s.sky, 'north', 'sky');
      number(s.sky, 'seed', 'sky');
      if (s.sky.seed !== undefined && !Number.isInteger(s.sky.seed)) err('sky.seed', 'must be a whole number');
      const w = s.sky.weather;
      if (w !== undefined) {
        if (!isObj(w)) err('sky.weather', 'must be an object');
        else {
          known(w, CINEMA_FIELDS.weather, 'sky.weather');
          for (const k of ['cloud', 'rain', 'fog'] as const) if (w[k] !== undefined) keyed(w[k], `sky.weather.${k}`, 0, 1);
          number(w, 'variation', 'sky.weather', 0, 1);
          if (w.lightning !== undefined && typeof w.lightning !== 'boolean') err('sky.weather.lightning', 'must be true or false');
        }
      }
      const l = s.sky.lamps;
      if (isObj(l)) {
        known(l, CINEMA_FIELDS.lamps, 'sky.lamps');
        if (l.at !== undefined && (!Array.isArray(l.at) || !l.at.length || l.at.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(isNum)))) err('sky.lamps.at', 'must be a list of points [x, z]');
        for (const [k, lo, hi] of [['spacing', 0.5], ['margin', 0], ['height', 1, 40], ['color', 0, 0xffffff], ['lights', 0, 32]] as const) number(l, k, 'sky.lamps', lo, hi);
        for (const k of ['color', 'lights']) if (isNum(l[k]) && !Number.isInteger(l[k])) err(`sky.lamps.${k}`, 'must be a whole number');
      } else flag(s.sky, 'lamps', 'sky');
    }
  }

  if (s.trucks !== undefined && typeof s.trucks !== 'boolean') {
    if (!Array.isArray(s.trucks) || s.trucks.some((x) => typeof x !== 'string')) err('trucks', 'must be true, or a list of dock ids');
    else s.trucks.forEach((id, i) => docks && !docks.has(id as string) && err(`trucks[${i}]`, `no dock "${id as string}" in the scenario`));
  }

  if (s.wrappers !== undefined) {
    const stations = opts.scenario?.nodes ? new Set(opts.scenario.nodes.filter((n) => n?.type === 'station').map((n) => String(n.id))) : null;
    if (!Array.isArray(s.wrappers) || s.wrappers.some((x) => typeof x !== 'string')) err('wrappers', 'must be a list of station ids');
    else s.wrappers.forEach((id, i) => stations && !stations.has(id as string) && err(`wrappers[${i}]`, `no station "${id as string}" in the scenario`));
  }

  const b = s.building;
  if (b !== undefined) {
    if (!isObj(b)) err('building', 'must be an object');
    else {
      known(b, CINEMA_FIELDS.building, 'building');
      for (const k of ['x0', 'x1', 'z0', 'z1'] as const) if (!isNum(b[k])) err(`building.${k}`, 'must be a number of metres');
      if (isNum(b.x0) && isNum(b.x1) && b.x1 <= b.x0) err('building.x1', 'must be > x0');
      if (isNum(b.z0) && isNum(b.z1) && b.z1 <= b.z0) err('building.z1', 'must be > z0');
      number(b, 'height', 'building', 0.5, 1000);
      number(b, 'storeys', 'building', 1, 100);
      number(b, 'thickness', 'building', 0.01, 10);
      for (const k of ['wallColor', 'roofColor', 'yardColor'] as const) if (b[k] !== undefined && (!Number.isInteger(b[k]) || (b[k] as number) < 0 || (b[k] as number) > 0xffffff)) err(`building.${k}`, 'must be a colour 0xRRGGBB as a whole number');
      if (b.openings !== undefined) {
        if (!Array.isArray(b.openings)) err('building.openings', 'must be a list');
        else
          b.openings.forEach((o: unknown, i) => {
            const p = `building.openings[${i}]`;
            if (!isObj(o)) return err(p, 'must be { wall, at, width?, height? }');
            known(o, CINEMA_FIELDS.opening, p);
            if (!['x0', 'x1', 'z0', 'z1'].includes(o.wall as string)) err(`${p}.wall`, 'must be "x0", "x1", "z0" or "z1"');
            if (!isNum(o.at)) err(`${p}.at`, 'must be a number of metres (along the wall)');
            number(o, 'width', p, 0.1);
            number(o, 'height', p, 0.1);
            if (o.kind !== undefined && o.kind !== 'dock' && o.kind !== 'door') err(`${p}.kind`, 'must be "dock" or "door"');
            if (o.label !== undefined && typeof o.label !== 'string') err(`${p}.label`, 'must be text');
            for (const k of ['closed', 'trailer']) flag(o, k, p);
          });
      }
      if (b.style !== undefined && b.style !== 'plain' && b.style !== 'warehouse') err('building.style', 'must be "plain" or "warehouse"');
      flag(b, 'office', 'building');
      if (b.sign !== undefined && b.sign !== false) {
        if (!isObj(b.sign)) err('building.sign', 'must be false or { at? }');
        else {
          known(b.sign, ['at'], 'building.sign');
          number(b.sign, 'at', 'building.sign');
        }
      }
    }
  }
  const needsBuilding = (k: string) => {
    if (b === undefined) err(k, `needs "building" (what it cuts open)`);
  };
  if (s.cutaway !== undefined) {
    needsBuilding('cutaway');
    if (!isObj(s.cutaway)) err('cutaway', 'must be an object');
    else {
      known(s.cutaway, CINEMA_FIELDS.cutaway, 'cutaway');
      if (s.cutaway.open === undefined) err('cutaway.open', 'required: how open it is, 0 to 1, or [time, value] pairs');
      else keyed(s.cutaway.open, 'cutaway.open', 0, 1);
      number(s.cutaway, 'lift', 'cutaway', 0);
      number(s.cutaway, 'stagger', 'cutaway', 0, 1);
      number(s.cutaway, 'fade', 'cutaway', 0, 1);
      if (s.cutaway.ease !== undefined && !EASES.includes(s.cutaway.ease as never)) err('cutaway.ease', `must be one of ${EASES.join(', ')}`);
    }
  }
  if (s.fadeWalls !== undefined && s.fadeWalls !== false) {
    needsBuilding('fadeWalls');
    if (s.fadeWalls !== true) {
      if (!isObj(s.fadeWalls)) err('fadeWalls', 'must be true, false or { min?, margin? }');
      else {
        known(s.fadeWalls, CINEMA_FIELDS.fadeWalls, 'fadeWalls');
        number(s.fadeWalls, 'min', 'fadeWalls', 0, 1);
        number(s.fadeWalls, 'margin', 'fadeWalls', 0, 100);
        if (s.fadeWalls.amount !== undefined) keyed(s.fadeWalls.amount, 'fadeWalls.amount', 0, 1);
      }
    }
  }
  validateScene(s, { err, known, number, keyed, flag, docks, needsBuilding });
  return out;
}

interface Checks {
  err(path: string, message: string): unknown;
  known(o: Record<string, unknown>, fields: readonly string[], path: string): void;
  number(o: Record<string, unknown>, k: string, path: string, min?: number, max?: number): void;
  keyed(v: unknown, path: string, min?: number, max?: number): void;
  flag(o: Record<string, unknown>, k: string, path: string): void;
  docks: Set<string> | null;
  needsBuilding(k: string): void;
}

/** The parts of a script that dress its scene: look, theme, models, yard, interior, people, loaders, edit. */
function validateScene(s: Record<string, unknown>, { err, known, number, keyed, flag, docks, needsBuilding }: Checks): void {
  const object = (v: unknown, path: string, fields: readonly string[], what = 'an object'): Record<string, unknown> | null => {
    if (!isObj(v)) return err(path, `must be ${what}`), null;
    known(v, fields, path);
    return v;
  };
  const list = (v: unknown, path: string, what: string, each: (x: unknown, path: string) => void) => {
    if (!Array.isArray(v)) err(path, `must be a list of ${what}`);
    else v.forEach((x, i) => each(x, `${path}[${i}]`));
  };
  const file = (v: unknown, path: string) => (typeof v !== 'string' || !v) && err(path, 'must be a file name, a URL or a data: URL');
  const pair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(isNum);
  const names = (v: unknown, path: string) => (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) && err(path, 'must be a list of node names');

  if (s.look !== undefined && typeof s.look !== 'boolean') {
    const o = object(s.look, 'look', CINEMA_FIELDS.look, 'true, false or an object');
    if (o) {
      if (o.preset !== undefined && !LOOK_NAMES.includes(o.preset as never)) err('look.preset', `must be one of ${LOOK_NAMES.join(', ')}`);
      for (const [k, [lo, hi]] of Object.entries(LOOK_RANGES)) if (o[k] !== undefined) keyed(o[k], `look.${k}`, lo, hi);
    }
  }
  if (s.xray !== undefined) keyed(s.xray, 'xray', 0, 1);

  const th = s.theme === undefined ? null : object(s.theme, 'theme', CINEMA_FIELDS.theme);
  if (th) {
    flag(th, 'vests', 'theme');
    const c = th.colors === undefined ? null : object(th.colors, 'theme.colors', Object.keys(DEFAULT_COLORS));
    for (const [k, v] of Object.entries(c ?? {})) if (k in DEFAULT_COLORS && parseColor(v) === null) err(`theme.colors.${k}`, 'must be a colour: "#rrggbb", or 0xRRGGBB as a whole number');
    const f = th.surfaces === undefined ? null : object(th.surfaces, 'theme.surfaces', SURFACE_NAMES);
    for (const n of SURFACE_NAMES) {
      const o = f?.[n] === undefined ? null : object(f[n], `theme.surfaces.${n}`, CINEMA_FIELDS.surface);
      if (!o) continue;
      if (o.map !== undefined) file(o.map, `theme.surfaces.${n}.map`);
      number(o, 'tile', `theme.surfaces.${n}`, 0.01);
      for (const k of ['roughness', 'metalness', 'texture']) number(o, k, `theme.surfaces.${n}`, 0, 1);
    }
    const l = th.logo === undefined ? null : object(th.logo, 'theme.logo', CINEMA_FIELDS.logo);
    if (l) {
      file(l.src, 'theme.logo.src');
      number(l, 'aspect', 'theme.logo', 0.01);
      number(l, 'width', 'theme.logo', 0.1);
      flag(l, 'trailers', 'theme.logo');
    }
  }

  if (s.models !== undefined) {
    if (!isObj(s.models)) err('models', 'must be an object of key: model file');
    else
      for (const [k, v] of Object.entries(s.models)) {
        const p = `models.${k}`;
        if (typeof v === 'string') {
          if (!v) err(p, 'the file name is empty');
          if (v.endsWith('/') && k !== 'person' && k !== 'operator') err(p, 'only "person" takes a folder');
          continue;
        }
        const o = object(v, p, CINEMA_FIELDS.model, 'a file name or { src, ... }');
        if (!o) continue;
        if (Array.isArray(o.src) ? !o.src.length || o.src.some((x) => typeof x !== 'string' || !x) : typeof o.src !== 'string' || !o.src) err(`${p}.src`, 'must be a file name, or a list of them');
        for (const n of ['rotateY', 'hitch', 'wheelbase', 'reach']) number(o, n, p);
        if (o.forks !== undefined && !isNum(o.forks) && (typeof o.forks !== 'string' || !o.forks)) err(`${p}.forks`, 'must be a node name, or metres');
        for (const n of ['steer', 'wheels', 'shell']) if (o[n] !== undefined) names(o[n], `${p}.${n}`);
      }
  }

  if (s.yard !== undefined && s.yard !== false) {
    needsBuilding('yard');
    if (s.yard !== true) {
      const o = object(s.yard, 'yard', CINEMA_FIELDS.yard, 'true, false or an object');
      if (o) {
        number(o, 'drop', 'yard', 0, 5);
        number(o, 'depth', 'yard', 20, 400);
        number(o, 'margin', 'yard', 2, 400);
        number(o, 'parked', 'yard', 0, 60);
        number(o, 'seed', 'yard');
        flag(o, 'surroundings', 'yard');
      }
    }
  }
  const it = s.interior === undefined ? null : object(s.interior, 'interior', CINEMA_FIELDS.interior);
  if (it) {
    needsBuilding('interior');
    const area = (x: unknown, p: string, fields: readonly string[]) => {
      const o = object(x, p, fields);
      if (!o) return null;
      for (const k of ['x0', 'x1', 'z0', 'z1']) if (!isNum(o[k])) err(`${p}.${k}`, 'must be a number of metres');
      if (isNum(o.x0) && isNum(o.x1) && o.x1 <= o.x0) err(`${p}.x1`, 'must be > x0');
      if (isNum(o.z0) && isNum(o.z1) && o.z1 <= o.z0) err(`${p}.z1`, 'must be > z0');
      return o;
    };
    if (it.racks !== undefined)
      list(it.racks, 'interior.racks', 'rack blocks', (x, p) => {
        const o = area(x, p, CINEMA_FIELDS.racks);
        if (!o) return;
        if (o.along !== undefined && o.along !== 'x' && o.along !== 'z') err(`${p}.along`, 'must be "x" or "z"');
        number(o, 'levels', p, 1, 12);
        number(o, 'pitch', p, 0.5, 10);
        number(o, 'aisle', p, 1, 20);
        number(o, 'fill', p, 0, 1);
      });
    if (it.zones !== undefined)
      list(it.zones, 'interior.zones', 'floor areas', (x, p) => {
        const o = area(x, p, CINEMA_FIELDS.zone);
        if (o && !['staging', 'hatch', 'walkway'].includes(o.kind as string)) err(`${p}.kind`, 'must be "staging", "hatch" or "walkway"');
      });
    if (it.stock !== undefined)
      list(it.stock, 'interior.stock', 'pallets { x, z }', (x, p) => {
        const o = object(x, p, CINEMA_FIELDS.stock);
        if (!o) return;
        for (const k of ['x', 'z']) if (!isNum(o[k])) err(`${p}.${k}`, 'must be a number of metres');
        number(o, 'yaw', p);
        number(o, 'height', p, 0.05, 5);
      });
    if (it.rails !== undefined)
      list(it.rails, 'interior.rails', 'rails { from, to }', (x, p) => {
        const o = object(x, p, CINEMA_FIELDS.rail);
        for (const k of ['from', 'to']) if (o && !pair(o[k])) err(`${p}.${k}`, 'must be a point [x, z]');
      });
    if (it.columns !== undefined && !pair(it.columns)) err('interior.columns', 'must be [spacing across x, across z] in metres');
    if (it.clear !== undefined) list(it.clear, 'interior.clear', 'points [x, z]', (x, p) => !pair(x) && err(p, 'must be a point [x, z]'));
    number(it, 'seed', 'interior');
  }

  if (s.people !== undefined)
    list(s.people, 'people', 'people { path, action? }', (x, p) => {
      const o = object(x, p, CINEMA_FIELDS.person);
      if (!o) return;
      const acts = ['walk', 'carry', 'push', 'stand', 'work', 'lift'];
      if (o.action !== undefined && !acts.includes(o.action as string)) err(`${p}.action`, `must be one of ${acts.join(', ')}`);
      if (!Array.isArray(o.path) || !o.path.length || !o.path.every(pair)) err(`${p}.path`, 'must be a list of points [x, z]');
      number(o, 'facing', p);
      number(o, 'start', p);
      number(o, 'speed', p, 0.05, 10);
      number(o, 'look', p);
      flag(o, 'loop', p);
    });
  if (s.loaders !== undefined)
    list(s.loaders, 'loaders', 'dock ids', (id, p) => {
      if (typeof id !== 'string') err(p, 'must be a dock id');
      else if (docks && !docks.has(id)) err(p, `no dock "${id}" in the scenario`);
    });
  if (s.edit !== undefined) {
    if (Array.isArray(s.edit) && !s.edit.length) err('edit', 'must have at least one clip');
    list(s.edit, 'edit', 'clips { from, to, rate? }', (x, p) => {
      const o = object(x, p, CINEMA_FIELDS.clip);
      if (!o) return;
      for (const k of ['from', 'to']) if (!isNum(o[k])) err(`${p}.${k}`, 'must be a simulation time, seconds');
      if (isNum(o.from) && isNum(o.to) && o.to <= o.from) err(`${p}.to`, 'must be after from');
      number(o, 'rate', p, 0.01, 1000);
    });
  }
}

/** The files in openflow3d's people folder, for `person: "people/"`. */
export const PEOPLE_FILES: readonly string[] = ['human-male.glb', 'human-female.glb', ...['male', 'female'].flatMap((s) => ['african', 'asian', 'european', 'medium'].map((k) => `skin-${s}-${k}.webp`))];

/** Every file a script names, in order, without repeats (a people folder gives each of its files). */
export function cinemaFiles(script: CinemaScript): { name: string; key: string }[] {
  const out = new Map<string, string>();
  const add = (name: string | undefined, key: string) => name && !/^(data|blob|https?):/i.test(name) && !out.has(name) && out.set(name, key);
  for (const [key, given] of Object.entries(script.models ?? {}))
    for (const src of [typeof given === 'string' ? given : given.src].flat()) {
      if (src.endsWith('/')) for (const f of PEOPLE_FILES) add(src + f, `models.${key}`);
      else add(src, `models.${key}`);
    }
  add(script.theme?.logo?.src, 'theme.logo');
  for (const n of SURFACE_NAMES) add(script.theme?.surfaces?.[n]?.map, `theme.surfaces.${n}`);
  return [...out].map(([name, key]) => ({ name, key }));
}

/** Does a script name any file? */
export const needsAssets = (script: CinemaScript): boolean => !!(Object.keys(script.models ?? {}).length || script.theme?.logo || SURFACE_NAMES.some((n) => script.theme?.surfaces?.[n]?.map));

/** The credit in a glTF or GLB file: `asset.extras.credit`, else `asset.copyright`, else null. */
export function modelCredit(bytes: ArrayBuffer): string | null {
  try {
    const v = new DataView(bytes);
    const json = v.getUint32(0, true) === 0x46546c67 ? new Uint8Array(bytes, 20, v.getUint32(12, true)) : new Uint8Array(bytes);
    const asset = (JSON.parse(new TextDecoder().decode(json)) as { asset?: { copyright?: unknown; extras?: { credit?: unknown; author?: unknown; license?: unknown } } }).asset;
    const e = asset?.extras;
    // Sketchfab's exports give an author and a licence.
    const c = e?.credit ?? (typeof e?.author === 'string' ? [e.author, e.license].filter(Boolean).join(', ') : undefined) ?? asset?.copyright;
    return typeof c === 'string' && c.trim() ? c.trim() : null;
  } catch {
    return null;
  }
}

/**
 * What works in a cinema script but is probably not meant, with paths (a
 * shot's `fov` beside its `focalLength`: the focal length wins). Not
 * problems: `validateCinema` does not list them and `assertCinema` does not
 * throw for them.
 */
export function cinemaWarnings(script: unknown): CinemaIssue[] {
  const c = isObj(script) ? script.camera : undefined;
  return isObj(c) && 'shots' in c ? shotWarnings(c.shots, 'camera.shots') : [];
}

/** The script, or an error listing every problem with its path. */
export function assertCinema(script: unknown, opts: Parameters<typeof validateCinema>[1] = {}): CinemaScript {
  const issues = validateCinema(script, opts);
  if (issues.length) throw new Error(`Invalid cinema script:\n${issues.map((i) => `  ${i.path || '(root)'}: ${i.message}`).join('\n')}`);
  return script as CinemaScript;
}

/** The shots of a script's camera (a tour as shots), or none. */
export function scriptShots(script: CinemaScript): Shot[] {
  const c = script.camera;
  if (!c) return [];
  if ('shots' in c) return c.shots;
  const { tour: stops, ...rest } = c;
  return tour(stops, rest as TourOptions);
}
