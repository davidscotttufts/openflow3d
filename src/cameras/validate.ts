// Checks a cameras file (`cameras: 1`) against its scenario, with messages
// that name the field. The JSON Schema (schema.ts) says the same things that
// a schema can; keep the two in step.
import { editDistance } from '../core/keys.js';
import { ScenarioError, type ScenarioIssue } from '../scenario/error.js';
import { SCENARIO_LIMITS as L } from '../scenario/limits.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import { validateScenario } from '../scenario/validate.js';
import { aimAt } from './model.js';
import { CAMERA_KINDS, type CamerasFile } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPoint = (v: unknown, n: 2 | 3) => Array.isArray(v) && v.length === n && v.every((x) => isNum(x) && Math.abs(x) <= L.maxExtent);
const pointMsg = (n: 2 | 3) => (n === 3 ? `must be [x, y, z] in metres, within ±${L.maxExtent}` : `must be [x, z] in metres, within ±${L.maxExtent}`);
const suggest = (k: string, known: readonly string[]) => {
  const near = known.find((x) => editDistance(k.toLowerCase(), x.toLowerCase()) <= Math.max(1, k.length / 3));
  return near ? ` (did you mean "${near}"?)` : '';
};

const TOP = ['cameras', '$schema', 'scenario', 'list', 'zones', 'occluders'];
const CAMERA = ['id', 'name', 'kind', 'position', 'target', 'pan', 'tilt', 'roll', 'lens', 'mount', 'range', 'stream', 'sensitive', 'zone', 'alignment'];
const ALIGNMENT = ['points', 'error', 'lens', 'delay', 'at'];
const LENS = ['fov', 'fx', 'fy', 'cx', 'cy', 'width', 'height', 'distortion', 'near'];
const BROWN = ['model', 'k1', 'k2', 'k3', 'p1', 'p2'];
const FISHEYE = ['model', 'k1', 'k2', 'k3', 'k4'];
const MOUNTS: Record<string, string[]> = { fixed: ['type'], ptz: ['type', 'pan', 'tilt', 'zoom'], attached: ['type', 'to', 'offset'] };
const ZONE = ['id', 'name', 'polygon'];
const WALL = ['type', 'id', 'from', 'to', 'height', 'thickness'];
const BOX = ['type', 'id', 'centre', 'size', 'yaw', 'base'];
/** Largest picture side, pixels. */
const MAX_PIXELS = 16384;

/**
 * Problems with a cameras file, each with the path of the field (like
 * `list[2].lens.fov`). The scenario is checked first (its problems come
 * back as `scenario.…`); then ids in `mount.to` must name its equipment.
 * Pass `null` for the scenario to check the file on its own (equipment ids
 * are then not checked).
 */
export function validateCameras(input: unknown, scenario: unknown): ScenarioIssue[] {
  const issues: ScenarioIssue[] = [];
  const err = (path: string, message: string) => void issues.push({ path, message });
  if (scenario !== null) {
    for (const i of validateScenario(scenario)) err(`scenario.${i.path.replace(/^\$\.?/, '')}`, i.message);
    if (issues.length) return issues;
  }
  const spec = scenario as ScenarioSpec | null;
  if (!isObj(input)) {
    err('$', 'a cameras file must be a JSON object like { "cameras": 1, "list": [ … ] }');
    return issues;
  }
  const keys = (o: Obj, known: readonly string[], path: string) => {
    for (const k of Object.keys(o)) if (k !== '__proto__' && !known.includes(k)) err(`${path}.${k}`, `unknown field${suggest(k, known)} (expected ${known.join(', ')})`);
  };
  keys(input, TOP, '$');
  if (input.cameras !== 1) err('$.cameras', 'must be 1 (the version of the cameras file format)');
  if (input.scenario !== undefined && typeof input.scenario !== 'string') err('$.scenario', 'must be a string (the scenario name)');
  if (input.$schema !== undefined && typeof input.$schema !== 'string') err('$.$schema', 'must be a string');

  // Zones first: cameras name them.
  const zoneIds = new Set<string>();
  if (input.zones !== undefined) {
    if (!Array.isArray(input.zones)) err('zones', 'must be a list of zones');
    else
      input.zones.forEach((z, i) => {
        const p = `zones[${i}]`;
        if (!isObj(z)) return err(p, 'must be an object { id, polygon }');
        keys(z, ZONE, p);
        if (typeof z.id !== 'string' || !z.id) err(`${p}.id`, 'must be a non-empty string');
        else if (zoneIds.has(z.id)) err(`${p}.id`, `"${z.id}" is used by another zone`);
        else zoneIds.add(z.id);
        if (z.name !== undefined && typeof z.name !== 'string') err(`${p}.name`, 'must be a string');
        if (!Array.isArray(z.polygon) || z.polygon.length < 3) err(`${p}.polygon`, 'must be a list of at least 3 floor points [x, z]');
        else
          z.polygon.forEach((q, k) => {
            if (!isPoint(q, 2)) err(`${p}.polygon[${k}]`, pointMsg(2));
          });
      });
  }

  if (input.occluders !== undefined) {
    if (!Array.isArray(input.occluders)) err('occluders', 'must be a list of walls and boxes');
    else
      input.occluders.forEach((o, i) => {
        const p = `occluders[${i}]`;
        if (!isObj(o)) return err(p, 'must be an object: { type: "wall", from, to, height } or { type: "box", centre, size }');
        if (o.id !== undefined && (typeof o.id !== 'string' || !o.id)) err(`${p}.id`, 'must be a non-empty string');
        if (o.type === 'wall') {
          keys(o, WALL, p);
          if (!isPoint(o.from, 2)) err(`${p}.from`, pointMsg(2));
          if (!isPoint(o.to, 2)) err(`${p}.to`, pointMsg(2));
          else if (isPoint(o.from, 2) && Math.hypot((o.to as number[])[0]! - (o.from as number[])[0]!, (o.to as number[])[1]! - (o.from as number[])[1]!) < 1e-6) err(`${p}.to`, 'must not be the same point as from');
          if (!(isNum(o.height) && o.height > 0 && o.height <= 1000)) err(`${p}.height`, 'must be metres above 0 (at most 1000)');
          if (o.thickness !== undefined && !(isNum(o.thickness) && o.thickness > 0 && o.thickness <= 100)) err(`${p}.thickness`, 'must be metres above 0 (at most 100)');
        } else if (o.type === 'box') {
          keys(o, BOX, p);
          if (!isPoint(o.centre, 2)) err(`${p}.centre`, pointMsg(2));
          if (!(Array.isArray(o.size) && o.size.length === 3 && o.size.every((x) => isNum(x) && x > 0 && x <= L.maxExtent))) err(`${p}.size`, `must be [length, width, height] in metres, each above 0 (at most ${L.maxExtent})`);
          if (o.yaw !== undefined && !isNum(o.yaw)) err(`${p}.yaw`, 'must be a number of degrees');
          if (o.base !== undefined && !(isNum(o.base) && o.base >= 0 && o.base <= 1000)) err(`${p}.base`, 'must be metres, 0 or more');
        } else err(`${p}.type`, 'must be "wall" or "box"');
      });
  }

  if (!Array.isArray(input.list)) {
    err('list', 'must be a list of cameras');
    return issues;
  }
  const ids = new Set<string>();
  input.list.forEach((c, i) => {
    const p = `list[${i}]`;
    if (!isObj(c)) return err(p, 'must be a camera object { id, kind, position, … }');
    keys(c, CAMERA, p);
    if (typeof c.id !== 'string' || !c.id) err(`${p}.id`, 'must be a non-empty string');
    else if (ids.has(c.id)) err(`${p}.id`, `"${c.id}" is used by another camera`);
    else ids.add(c.id);
    if (c.name !== undefined && typeof c.name !== 'string') err(`${p}.name`, 'must be a string');
    if (!CAMERA_KINDS.includes(c.kind as never)) err(`${p}.kind`, `must be one of ${CAMERA_KINDS.join(', ')}${typeof c.kind === 'string' ? suggest(c.kind, CAMERA_KINDS) : ''}`);
    if (c.stream !== undefined) {
      if (typeof c.stream !== 'string' || !c.stream) err(`${p}.stream`, 'must be a non-empty string (a stream id or URL)');
      else {
        const bad = streamProblem(c.stream);
        if (bad) err(`${p}.stream`, bad);
      }
    }
    if (c.alignment !== undefined) {
      const a = c.alignment;
      const ap = `${p}.alignment`;
      if (!isObj(a)) err(ap, 'must be an object { points?, error?, lens?, delay?, at? }');
      else {
        keys(a, ALIGNMENT, ap);
        if (a.points !== undefined) {
          if (!Array.isArray(a.points) || !a.points.length) err(`${ap}.points`, 'must be a list of { image: [u, v], world: [x, y, z] }');
          else
            a.points.forEach((q, k) => {
              const qp = `${ap}.points[${k}]`;
              if (!isObj(q)) return err(qp, 'must be { image: [u, v], world: [x, y, z] }');
              keys(q, ['image', 'world'], qp);
              if (!(Array.isArray(q.image) && q.image.length === 2 && q.image.every((x) => isNum(x) && Math.abs(x) <= 1e5))) err(`${qp}.image`, 'must be [u, v] in pixels');
              if (!isPoint(q.world, 3)) err(`${qp}.world`, pointMsg(3));
            });
        }
        if (a.error !== undefined && !(isNum(a.error) && a.error >= 0)) err(`${ap}.error`, 'must be pixels, 0 or more');
        if (a.lens !== undefined && a.lens !== 'spec' && a.lens !== 'checkerboard') err(`${ap}.lens`, 'must be "spec" or "checkerboard"');
        if (a.delay !== undefined && !(isNum(a.delay) && Math.abs(a.delay) <= 86400)) err(`${ap}.delay`, 'must be seconds from -86400 to 86400');
        if (a.at !== undefined && (typeof a.at !== 'string' || Number.isNaN(Date.parse(a.at)))) err(`${ap}.at`, 'must be an ISO 8601 date and time');
      }
    }
    if (c.sensitive !== undefined && typeof c.sensitive !== 'boolean') err(`${p}.sensitive`, 'must be true or false');
    if (c.range !== undefined && !(isNum(c.range) && c.range > 0 && c.range <= L.maxExtent)) err(`${p}.range`, `must be metres above 0 (at most ${L.maxExtent})`);
    if (c.zone !== undefined) {
      if (typeof c.zone !== 'string') err(`${p}.zone`, 'must be a zone id');
      else if (!zoneIds.has(c.zone)) err(`${p}.zone`, `unknown zone "${c.zone}"${suggest(c.zone, [...zoneIds])}${zoneIds.size ? '' : ' (the file has no zones)'}`);
    }

    // Mount.
    const mount = c.mount === undefined ? { type: 'fixed' } : c.mount;
    let attached = false;
    if (!isObj(mount) || typeof mount.type !== 'string' || !MOUNTS[mount.type]) err(`${p}.mount`, 'must be { type: "fixed" }, { type: "ptz", pan?, tilt?, zoom? } or { type: "attached", to, offset? }');
    else {
      keys(mount, MOUNTS[mount.type]!, `${p}.mount`);
      if (mount.type === 'ptz') {
        const range = (k: string, lo: number, hi: number, what: string) => {
          const v = mount[k];
          if (v === undefined) return;
          if (!(Array.isArray(v) && v.length === 2 && v.every(isNum) && v[0]! <= v[1]! && v[0]! >= lo && v[1]! <= hi)) err(`${p}.mount.${k}`, `must be [min, max] ${what}, min ≤ max, within ${lo} to ${hi}`);
        };
        range('pan', -360, 360, 'degrees');
        range('tilt', -90, 90, 'degrees');
        range('zoom', 0.01, 1000, '(1 = the lens as given)');
        if (Array.isArray(mount.zoom) && isNum(mount.zoom[0]) && isNum(mount.zoom[1]) && !(mount.zoom[0] <= 1 && mount.zoom[1] >= 1)) err(`${p}.mount.zoom`, 'must include 1 (the lens as given)');
      } else if (mount.type === 'attached') {
        attached = true;
        if (typeof mount.to !== 'string' || !mount.to) err(`${p}.mount.to`, 'must be the id of the equipment that carries it');
        else if (spec) {
          const bad = equipmentProblem(spec, mount.to);
          if (bad) err(`${p}.mount.to`, bad);
        }
        if (mount.offset !== undefined && !isPoint(mount.offset, 3)) err(`${p}.mount.offset`, pointMsg(3));
      }
    }

    // Where it is and which way it looks.
    if (attached) {
      if (c.position !== undefined) err(`${p}.position`, 'an attached camera has no position of its own: give mount.offset (in the equipment\'s frame)');
      if (c.target !== undefined) err(`${p}.target`, 'an attached camera turns with its equipment: give pan and tilt (relative to the equipment), not target');
    } else if (!isPoint(c.position, 3)) err(`${p}.position`, c.position === undefined ? 'required: where the camera is, [x, y, z] in metres' : pointMsg(3));
    if (c.target !== undefined) {
      if (!isPoint(c.target, 3)) err(`${p}.target`, pointMsg(3));
      else if (isPoint(c.position, 3) && Math.hypot(...(c.target as number[]).map((x, k) => x - (c.position as number[])[k]!)) < 1e-6) err(`${p}.target`, 'must not be the camera\'s own position');
      if (c.pan !== undefined || c.tilt !== undefined) err(`${p}.target`, 'give target or pan and tilt, not both');
    }
    if (c.pan !== undefined && !(isNum(c.pan) && Math.abs(c.pan) <= 360)) err(`${p}.pan`, 'must be degrees from -360 to 360');
    if (c.tilt !== undefined && !(isNum(c.tilt) && Math.abs(c.tilt) <= 90)) err(`${p}.tilt`, 'must be degrees from -90 (straight down) to 90 (straight up)');
    if (c.roll !== undefined && !(isNum(c.roll) && Math.abs(c.roll) <= 180)) err(`${p}.roll`, 'must be degrees from -180 to 180');
    // A PTZ camera's starting direction must be within its limits.
    if (isObj(mount) && mount.type === 'ptz') {
      const aim = isPoint(c.target, 3) && isPoint(c.position, 3) ? aimAt(c.position as [number, number, number], c.target as [number, number, number]) : { pan: isNum(c.pan) ? c.pan : 0, tilt: isNum(c.tilt) ? c.tilt : 0 };
      const pan = mount.pan as number[] | undefined;
      const tilt = mount.tilt as number[] | undefined;
      if (Array.isArray(pan) && pan.length === 2 && ![aim.pan, aim.pan - 360, aim.pan + 360].some((a) => a >= pan[0]! - 1e-9 && a <= pan[1]! + 1e-9)) err(`${p}.mount.pan`, `the camera points at pan ${round(aim.pan)}°, outside its limits [${pan.join(', ')}]`);
      if (Array.isArray(tilt) && tilt.length === 2 && !(aim.tilt >= tilt[0]! - 1e-9 && aim.tilt <= tilt[1]! + 1e-9)) err(`${p}.mount.tilt`, `the camera points at tilt ${round(aim.tilt)}°, outside its limits [${tilt.join(', ')}]`);
    }

    // Lens.
    if (c.lens !== undefined) lensProblems(c.lens, `${p}.lens`, err, keys);
  });
  return issues;
}

const round = (x: number) => Math.round(x * 100) / 100;

/** Query parameters that carry a secret. */
const SECRET_PARAMS = /^(token|access_token|id_token|refresh_token|auth|authorization|key|apikey|api_key|password|pass|pwd|secret|sig|signature|jwt|session|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|sessionid)$/i;

/** Why a stream reference can't be kept in the file (it carries a secret, or its kind's URL is missing), or null. */
function streamProblem(stream: string): string | null {
  const m = /^(whep|hls|mjpeg|file):(.*)$/i.exec(stream);
  const url = m ? m[2]! : /^[a-z][a-z0-9+.-]*:\/\//i.test(stream) ? stream : null;
  if (m && !url) return `"${m[1]}:" must be followed by the stream's URL`;
  if (url === null) return null; // an id the host resolves
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(url)) return 'must not carry a user name or password: the host supplies credentials at run time';
  // Parameters in the query and in the fragment (#access_token=… as OAuth's implicit flow gives them).
  const h = url.indexOf('#');
  const q = url.indexOf('?');
  const query = q >= 0 && (h < 0 || q < h) ? url.slice(q + 1, h > q ? h : undefined) : '';
  const fragment = h >= 0 ? url.slice(h + 1) : '';
  for (const part of [...query.split('&'), ...fragment.split('&')]) {
    if (!part) continue;
    const k = decodeURIComponentSafe(part.split('=')[0] ?? '');
    if (SECRET_PARAMS.test(k)) return `must not carry a secret ("${k}" in the URL): the host supplies tokens at run time`;
  }
  return null;
}

const decodeURIComponentSafe = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function lensProblems(l: unknown, p: string, err: (path: string, m: string) => void, keys: (o: Obj, known: readonly string[], path: string) => void): void {
  if (!isObj(l)) return err(p, 'must be an object: { fov } or { fx, fy, cx?, cy?, width?, height? }, with distortion if any');
  keys(l, LENS, p);
  const px = (k: string) => {
    const v = l[k];
    if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_PIXELS)) err(`${p}.${k}`, `must be whole pixels from 1 to ${MAX_PIXELS}`);
  };
  px('width');
  px('height');
  const width = Number.isInteger(l.width) ? (l.width as number) : 1920;
  const height = Number.isInteger(l.height) ? (l.height as number) : 1080;
  const hasF = l.fx !== undefined || l.fy !== undefined;
  if (l.fov !== undefined) {
    if (!(isNum(l.fov) && l.fov > 0 && l.fov < 180)) err(`${p}.fov`, 'must be degrees above 0 and below 180 (vertical field of view)');
    if (hasF) err(`${p}.fov`, 'give fov or fx and fy, not both');
  }
  if (hasF) {
    for (const k of ['fx', 'fy']) if (!(isNum(l[k]) && (l[k] as number) > 0 && (l[k] as number) <= 1e6)) err(`${p}.${k}`, l[k] === undefined ? 'give fx and fy together (focal lengths in pixels)' : 'must be pixels above 0');
  }
  if ((l.cx !== undefined || l.cy !== undefined) && !hasF) err(`${p}.${l.cx !== undefined ? 'cx' : 'cy'}`, 'a principal point needs fx and fy too');
  if (l.cx !== undefined && !(isNum(l.cx) && l.cx >= 0 && l.cx <= width)) err(`${p}.cx`, `must be pixels from 0 to the width (${width})`);
  if (l.cy !== undefined && !(isNum(l.cy) && l.cy >= 0 && l.cy <= height)) err(`${p}.cy`, `must be pixels from 0 to the height (${height})`);
  if (l.near !== undefined && !(isNum(l.near) && l.near > 0 && l.near <= 100)) err(`${p}.near`, 'must be metres above 0 (at most 100)');
  const d = l.distortion;
  if (d === undefined) return;
  const dp = `${p}.distortion`;
  if (!isObj(d) || (d.model !== 'brown' && d.model !== 'fisheye')) return err(dp, 'must be { model: "brown", k1?, k2?, k3?, p1?, p2? } or { model: "fisheye", k1?, k2?, k3?, k4? }');
  const known = d.model === 'brown' ? BROWN : FISHEYE;
  keys(d, known, dp);
  let ok = true;
  for (const k of known.slice(1))
    if (d[k] !== undefined && !(isNum(d[k]) && Math.abs(d[k] as number) <= 100)) {
      err(`${dp}.${k}`, 'must be a number from -100 to 100');
      ok = false;
    }
  if (!ok || issuesBlockLens(l)) return;
  // The lens must map the picture one-to-one: the distorted radius must keep growing out to the picture's corners.
  const fx = isNum(l.fx) ? l.fx : height / 2 / Math.tan(((isNum(l.fov) ? l.fov : 60) * Math.PI) / 360);
  const fy = isNum(l.fy) ? l.fy : fx;
  const cx = isNum(l.cx) ? l.cx : width / 2;
  const cy = isNum(l.cy) ? l.cy : height / 2;
  const corner = Math.max(...[[0, 0], [width, 0], [0, height], [width, height]].map(([u, v]) => Math.hypot((u! - cx) / fx, (v! - cy) / fy)));
  const g = (r: number): number => {
    if (d.model === 'fisheye') {
      const t2 = r * r;
      return r * (1 + t2 * (num(d.k1) + t2 * (num(d.k2) + t2 * (num(d.k3) + t2 * num(d.k4)))));
    }
    const r2 = r * r;
    return r * (1 + r2 * (num(d.k1) + r2 * (num(d.k2) + r2 * num(d.k3))));
  };
  // Brown: r is the undistorted radius; fisheye: r is the angle θ (up to π).
  const top = d.model === 'fisheye' ? Math.PI : 50;
  const steps = 4000;
  let prev = 0;
  for (let k = 1; k <= steps; k++) {
    const r = (k / steps) * top;
    const v = g(r);
    if (v <= prev) return err(dp, `folds back before the picture's corners (the distorted radius stops growing at ${round(prev)}, short of ${round(corner)}): check the coefficients`);
    if (v >= corner) return;
    prev = v;
  }
  if (d.model === 'brown') err(dp, 'never reaches the picture\'s corners: check the coefficients');
}

const num = (v: unknown) => (isNum(v) ? v : 0);
const issuesBlockLens = (l: Obj) => (l.fx !== undefined && !isNum(l.fx)) || (l.fy !== undefined && !isNum(l.fy)) || (l.fov !== undefined && !isNum(l.fov));

/** Why `ref` names no equipment in the scenario, or null when it does. */
function equipmentProblem(spec: ScenarioSpec, ref: string): string | null {
  const parts = ref.split('/');
  const nodes = spec.nodes ?? [];
  const node = nodes.find((n) => n.id === parts[0]);
  const forms = 'a node id, <fleet>/<vehicle>, <aisle>/lift/<n> or <aisle>/shuttle/<level>';
  if (!node) return `unknown equipment "${parts[0]}"${suggest(parts[0]!, nodes.map((n) => n.id))} (${forms})`;
  if (parts.length === 1) {
    if (['source', 'sink', 'crew', 'track', 'sorter', 'fleet', 'orders'].includes(node.type)) return `"${node.id}" is a ${node.type}, which has no fixed frame to carry a camera; ${node.type === 'fleet' ? `name a vehicle, like "${node.id}/0"` : 'attach it to a station, aisle, workstation, palletizer or dock'}`;
    return null;
  }
  const n = Number(parts[parts.length - 1]);
  const whole = /^\d+$/.test(parts[parts.length - 1]!);
  if (node.type === 'fleet' && parts.length === 2) return whole && n < node.vehicles ? null : `"${node.id}" has vehicles 0 to ${node.vehicles - 1}, not "${parts[1]}"`;
  if (node.type === 'aisle' && parts.length === 3 && (parts[1] === 'lift' || parts[1] === 'shuttle')) {
    const count = parts[1] === 'lift' ? (node.lifts ?? 1) : (node.levels ?? 8);
    return whole && n < count ? null : `"${node.id}" has ${parts[1]}s 0 to ${count - 1}, not "${parts[2]}"`;
  }
  return `"${ref}" names no part of "${node.id}" (${forms})`;
}

/** The cameras file, checked: throws a `ScenarioError` listing every problem. */
export function assertCameras(input: unknown, scenario: unknown): CamerasFile {
  const issues = validateCameras(input, scenario);
  if (issues.length) throw new ScenarioError(issues);
  return input as CamerasFile;
}
