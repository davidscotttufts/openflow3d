/**
 * A building's sensors (doors, heating and cooling, lighting, weather…) and
 * rules over them in a small JSON language, for conditions that hold over time:
 * "door D3 open for more than 10 minutes while zone 2 is heating". JSON Schema:
 * schema/building-v1.json.
 */

export type SensorKind = 'door' | 'heating' | 'cooling' | 'lighting' | 'weather' | 'other';
export const SENSOR_KINDS: readonly SensorKind[] = ['door', 'heating', 'cooling', 'lighting', 'weather', 'other'];

export interface Sensor {
  kind: SensorKind;
  name?: string;
  /** Where to show it, metres [x, y, z]. */
  position?: [number, number, number];
  /** For a sensor with named states (such as ["open", "closed"]): the states it may report. */
  states?: string[];
  /** For a sensor that reports numbers: the unit shown, such as "°C". */
  unit?: string;
}

/** A reading's value: a number, a named state, or on/off. */
export type ReadingValue = number | string | boolean;

/**
 * A condition. Leaves test one sensor's latest value:
 * `{ "sensor": "d3", "is": "open" }`, `{ "sensor": "t1", "above": 25 }`, `{ "sensor": "t1", "below": 5 }`.
 * `{ "all": [ … ] }`, `{ "any": [ … ] }` and `{ "not": … }` combine them, and
 * `{ "for": 600, "when": … }` holds once its condition has held without a break for that many seconds.
 */
export type Condition =
  | { sensor: string; is: ReadingValue }
  | { sensor: string; above: number }
  | { sensor: string; below: number }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { for: number; when: Condition };

export type AlertLevel = 'info' | 'warning' | 'critical';

export interface Rule {
  id: string;
  name?: string;
  when: Condition;
  /** How serious, and what to tell people. */
  alert: { level: AlertLevel; text: string };
  /** Power wasted while the alert stands, kW (such as heating lost through an open door), for its energy, CO₂ and cost. */
  wasteKW?: number;
}

/** `{ "building": 1, "sensors": { … }, "rules": [ … ] }` */
export interface BuildingFile {
  building: 1;
  name?: string;
  sensors: Record<string, Sensor>;
  rules: Rule[];
}

export const BUILDING_LIMITS = { maxSensors: 5000, maxRules: 1000, maxDepth: 12, maxIdLength: 128 } as const;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function checkCondition(c: unknown, at: string, sensors: Record<string, Sensor>, depth: number, out: { path: string; message: string }[]): void {
  if (depth > BUILDING_LIMITS.maxDepth) return void out.push({ path: at, message: `nested more than ${BUILDING_LIMITS.maxDepth} deep` });
  if (!c || typeof c !== 'object' || Array.isArray(c)) return void out.push({ path: at, message: 'must be a condition object' });
  const o = c as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(',');
  if ('sensor' in o) {
    const s = sensors[o.sensor as string];
    if (typeof o.sensor !== 'string' || !s) out.push({ path: `${at}.sensor`, message: `"${String(o.sensor)}" is not a sensor in the file` });
    if (keys === 'is,sensor') {
      if (!['number', 'string', 'boolean'].includes(typeof o.is)) out.push({ path: `${at}.is`, message: 'must be a number, a state name or true/false' });
      else if (s?.states && typeof o.is === 'string' && !s.states.includes(o.is)) out.push({ path: `${at}.is`, message: `"${o.is}" is not one of ${o.sensor}'s states (${s.states.join(', ')})` });
    } else if (keys === 'above,sensor' || keys === 'below,sensor') {
      if (!isNum(o.above ?? o.below)) out.push({ path: at, message: `${'above' in o ? 'above' : 'below'} must be a number` });
    } else out.push({ path: at, message: 'a sensor test is { sensor, is } or { sensor, above } or { sensor, below }' });
    return;
  }
  if (keys === 'all' || keys === 'any') {
    const l = o[keys];
    if (!Array.isArray(l) || !l.length) return void out.push({ path: `${at}.${keys}`, message: 'must be a list of at least one condition' });
    l.forEach((x, i) => checkCondition(x, `${at}.${keys}[${i}]`, sensors, depth + 1, out));
    return;
  }
  if (keys === 'not') return checkCondition(o.not, `${at}.not`, sensors, depth + 1, out);
  if (keys === 'for,when') {
    if (!(isNum(o.for) && o.for > 0)) out.push({ path: `${at}.for`, message: 'must be a number of seconds above 0' });
    return checkCondition(o.when, `${at}.when`, sensors, depth + 1, out);
  }
  out.push({ path: at, message: 'is not a condition ({ sensor, is|above|below }, { all }, { any }, { not }, { for, when })' });
}

/** Problems with a building file, empty when it is good. */
export function validateBuilding(f: unknown): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  if (!f || typeof f !== 'object' || Array.isArray(f)) return [{ path: '', message: 'a building file is an object { building: 1, sensors, rules }' }];
  const o = f as Record<string, unknown>;
  if (o.building !== 1) out.push({ path: 'building', message: 'must be 1 (the format version)' });
  for (const k of Object.keys(o)) if (!['building', 'name', 'sensors', 'rules', '$schema'].includes(k)) out.push({ path: k, message: 'is not a building file key (building, name, sensors, rules)' });
  if (!o.sensors || typeof o.sensors !== 'object' || Array.isArray(o.sensors)) return [...out, { path: 'sensors', message: 'must be an object of sensor id → { kind, … }' }];
  const sensors = o.sensors as Record<string, Sensor>;
  if (Object.keys(sensors).length > BUILDING_LIMITS.maxSensors) out.push({ path: 'sensors', message: `more than ${BUILDING_LIMITS.maxSensors} sensors` });
  for (const [id, s] of Object.entries(sensors)) {
    const at = `sensors.${id}`;
    if (id.length > BUILDING_LIMITS.maxIdLength) out.push({ path: at, message: `id longer than ${BUILDING_LIMITS.maxIdLength} characters` });
    if (!s || typeof s !== 'object') {
      out.push({ path: at, message: 'must be an object' });
      continue;
    }
    for (const k of Object.keys(s)) if (!['kind', 'name', 'position', 'states', 'unit'].includes(k)) out.push({ path: `${at}.${k}`, message: 'is not a sensor key (kind, name, position, states, unit)' });
    if (!SENSOR_KINDS.includes(s.kind)) out.push({ path: `${at}.kind`, message: `must be one of ${SENSOR_KINDS.join(', ')}` });
    if (s.position !== undefined && !(Array.isArray(s.position) && s.position.length === 3 && s.position.every(isNum))) out.push({ path: `${at}.position`, message: 'must be [x, y, z] numbers' });
    if (s.states !== undefined && !(Array.isArray(s.states) && s.states.length > 0 && s.states.every((x) => typeof x === 'string' && x))) out.push({ path: `${at}.states`, message: 'must be a list of state names' });
    for (const k of ['name', 'unit'] as const) if (s[k] !== undefined && typeof s[k] !== 'string') out.push({ path: `${at}.${k}`, message: 'must be a string' });
  }
  if (!Array.isArray(o.rules)) return [...out, { path: 'rules', message: 'must be a list of rules' }];
  if (o.rules.length > BUILDING_LIMITS.maxRules) out.push({ path: 'rules', message: `more than ${BUILDING_LIMITS.maxRules} rules` });
  const ids = new Set<string>();
  o.rules.forEach((r, i) => {
    const at = `rules[${i}]`;
    if (!r || typeof r !== 'object') return void out.push({ path: at, message: 'must be an object' });
    const x = r as Record<string, unknown>;
    for (const k of Object.keys(x)) if (!['id', 'name', 'when', 'alert', 'wasteKW'].includes(k)) out.push({ path: `${at}.${k}`, message: 'is not a rule key (id, name, when, alert, wasteKW)' });
    if (typeof x.id !== 'string' || !x.id || x.id.length > BUILDING_LIMITS.maxIdLength) out.push({ path: `${at}.id`, message: 'must be a non-empty string' });
    else if (ids.has(x.id)) out.push({ path: `${at}.id`, message: `"${x.id}" is used by another rule` });
    else ids.add(x.id);
    checkCondition(x.when, `${at}.when`, sensors, 0, out);
    const a = x.alert as Record<string, unknown> | undefined;
    if (!a || typeof a !== 'object' || !['info', 'warning', 'critical'].includes(a.level as string) || typeof a.text !== 'string' || !a.text) out.push({ path: `${at}.alert`, message: 'must be { level: "info" | "warning" | "critical", text }' });
    if (x.wasteKW !== undefined && !(isNum(x.wasteKW) && x.wasteKW >= 0)) out.push({ path: `${at}.wasteKW`, message: 'must be a number of kW, 0 or more' });
  });
  return out;
}
