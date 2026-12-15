// A cinema script: the camera, sky, trucks, building and cutaway of a film,
// as plain JSON beside a scenario. This file holds its format, checks and JSON
// Schema (no three.js, so the CLI can check a script without loading it);
// src/cinema/apply.ts puts one on a FlowView.
import { type PointOfInterest, type Shot, type TourOptions, shotIssues, tour } from './camera.js';
import type { BuildingShellOptions, DollhouseOptions, WallFaderOptions } from './cutaway.js';
import type { EnvironmentSpec } from './environment.js';
import { EASES } from './math.js';
import { QUALITY_NAMES, type QualityName } from './quality.js';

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
  script: ['cinema', '$schema', 'title', 'camera', 'sky', 'quality', 'trucks', 'wrappers', 'building', 'cutaway', 'fadeWalls', 'captions', 'speed'],
  tour: ['tour', 'start', 'stop', 'move', 'drift', 'arc', 'loops'],
  poi: ['at', 'distance', 'azimuth', 'elevation', 'stop', 'title', 'caption'],
  sky: ['hour', 'latitude', 'day', 'north', 'weather', 'seed'],
  weather: ['cloud', 'rain', 'fog', 'lightning', 'variation'],
  building: ['x0', 'x1', 'z0', 'z1', 'height', 'storeys', 'openings', 'wallColor', 'roofColor', 'yardColor', 'thickness'],
  opening: ['wall', 'at', 'width', 'height'],
  cutaway: ['open', 'lift', 'stagger', 'fade', 'ease'],
  fadeWalls: ['min', 'margin', 'amount'],
} as const;

const suggest = (k: string, known: readonly string[]) => {
  const near = known.find((x) => x.toLowerCase() === k.toLowerCase() || (x.startsWith(k) && k.length > 2));
  return near ? ` (did you mean "${near}"?)` : '';
};

/**
 * Every problem in a cinema script, with paths (empty when it is valid). With
 * `scenario`, names of nodes and docks (`node:`, `truck:`, `trucks`) are
 * checked against it.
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

  const ids = opts.scenario?.nodes ? new Set(opts.scenario.nodes.map((n) => String(n?.id))) : null;
  const docks = opts.scenario?.nodes ? new Set(opts.scenario.nodes.filter((n) => n?.type === 'dock').map((n) => String(n.id))) : null;
  const ref = (a: unknown, path: string) => {
    if (typeof a !== 'string') return;
    const [kind, id] = [a.slice(0, a.indexOf(':')), a.slice(a.indexOf(':') + 1)];
    if (kind === 'node' && ids && !ids.has(id)) err(path, `no node "${id}" in the scenario`);
    if (kind === 'vehicle' && ids && !ids.has(id.split('/')[0]!)) err(path, `no fleet "${id.split('/')[0]}" in the scenario`);
    if (kind === 'truck' && docks && !docks.has(id)) err(path, `no dock "${id}" in the scenario`);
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
          for (const k of ['around', 'target'] as const) if (k in sh) ref((sh as unknown as Record<string, unknown>)[k], `${p}.${k}`);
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
      known(s.sky, CINEMA_FIELDS.sky, 'sky');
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
          });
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
  return out;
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
