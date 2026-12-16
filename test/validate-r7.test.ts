// Scenario validation: bugs and gaps found by the seventh independent review (regrade 7).
// Every test here failed before its fix.
import { describe, expect, it } from 'vitest';
import { ScenarioError, Simulation, buildScenario, scenarioJsonSchema, validateScenario } from '../src/core/index.js';
import { fulfilmentCentreSpec } from '../examples/scenarios/fulfilment-centre.js';

type Sch = { properties?: Record<string, Sch>; oneOf?: Sch[]; items?: Sch; required?: string[]; additionalProperties?: unknown; type?: string; const?: unknown };
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every closed object in the schema, as a JSON pointer. */
function closedIn(s: unknown, at = '#', out: string[] = []): string[] {
  if (Array.isArray(s)) s.forEach((x, i) => closedIn(x, `${at}/${i}`, out));
  else if (isObj(s)) {
    if (s.additionalProperties === false) out.push(at);
    for (const [k, v] of Object.entries(s)) closedIn(v, `${at}/${k}`, out);
  }
  return out;
}

/** The branch of a oneOf an instance takes: a node by its type, otherwise the first whose shape and required keys fit. */
function branch(alts: Sch[], v: unknown): number {
  return alts.findIndex((a) => {
    const t = a.properties?.type?.const;
    if (t !== undefined) return isObj(v) && v.type === t;
    if (a.type === 'object') return isObj(v) && (a.required ?? []).every((k) => k in v);
    if (a.type === 'number') return typeof v === 'number';
    if (a.type === 'string') return typeof v === 'string';
    return false;
  });
}

/** Walk an instance with its schema: each closed object reached, with its pointer and the instance path the validator uses. */
function visit(s: Sch, v: unknown, ptr: string, path: (string | number)[], out: { ptr: string; path: (string | number)[] }[]) {
  if (s.oneOf) {
    const k = branch(s.oneOf, v);
    if (k >= 0) visit(s.oneOf[k]!, v, `${ptr}/oneOf/${k}`, path, out);
    return;
  }
  if (isObj(v) && s.properties) {
    if (s.additionalProperties === false) out.push({ ptr, path });
    for (const [key, x] of Object.entries(v)) if (s.properties[key]) visit(s.properties[key]!, x, `${ptr}/properties/${key}`, [...path, key], out);
  } else if (Array.isArray(v) && s.items) v.forEach((x, j) => visit(s.items!, x, `${ptr}/items`, [...path, j], out));
}

const shown = (path: (string | number)[]) => (path.length ? path.map((p, i) => (typeof p === 'number' ? `[${p}]` : i ? `.${p}` : p)).join('') : '$');

// One scenario with every kind of closed object in it: the fulfilment-centre example (aisles, stations, a sorter,
// a fleet, docks, palletizers, demand, KPIs) plus what it lacks.
const base = (): Obj => {
  const s = structuredClone(fulfilmentCentreSpec()) as unknown as Obj;
  const nodes = s.nodes as Obj[];
  const fleet = nodes.find((n) => n.type === 'fleet')!;
  fleet.carry = { ahead: 0.5, height: 1 };
  fleet.policy = { name: 'fleet.nearestIdle' };
  (fleet.pickups as Obj[])[0]!.queueHeading = 90;
  (fleet.dropoffs as Obj[])[0]!.place = [0, 1];
  const sorter = nodes.find((n) => n.type === 'sorter')!;
  sorter.policy = { name: 'sorter.nearest' };
  (sorter.inducts as Obj[])[0]!.place = [0, -1];
  const aisle = nodes.find((n) => n.type === 'aisle')!;
  aisle.policy = { name: 'storage.nearFront' };
  const inDock = nodes.find((n) => n.type === 'dock' && n.mode === 'inbound')!;
  inDock.trailer = { length: 13.6, width: 2.5, height: 2.7 };
  inDock.load = { kind: 'pallet' };
  const release = (s.demand as Obj[])[0]!.release as Obj;
  release.policy = { name: 'release.roundRobin' };
  nodes.push(
    { type: 'sink', id: 'zz-sink' },
    { type: 'track', id: 'zz-track', path: { start: [0, 0.8, -40], segments: [{ straight: 2 }, { arc: [2, 90] }, { climb: [2, 0.5] }, { to: [10, 1.3, -30] }] }, exits: ['zz-st'] },
    { type: 'station', id: 'zz-st', position: [11, 0.8, -30], processTime: 5, output: 'zz-sink', crew: 'zz-crew' },
    { type: 'crew', id: 'zz-crew', home: [11, 0, -28], breaks: { after: 3600, length: 600 }, learning: { first: 1.5, halfLife: 50 }, walkGraph: { waypoints: { a: [11, 0, -28], b: [11, 0, -29] }, lanes: [['a', 'b']] }, policy: { name: 'crew.nearest' } },
    { type: 'source', id: 'zz-src', output: 'zz-track', interval: 30, load: { kind: 'tote' } },
    { type: 'sorter', id: 'zz-sorter', path: { start: [0, 0.8, -60], segments: [{ straight: 5 }, { climb: [2, 0.2] }, { to: [0, 0.8, -55] }, { to: [0, 0.8, -60] }] }, inducts: [{ id: 'zz-induct', at: 1 }], chutes: [{ at: 4, to: 'zz-sink' }] },
    { type: 'dock', id: 'zz-dock', position: [40, 0, -30], mode: 'both', output: 'zz-sink', maxDwell: 60, closures: [{ from: 5, to: 9, reason: 'repair' }], appointments: [{ at: 10, late: 5, loads: 2, takes: 2, load: { kind: 'pallet' } }] },
    { type: 'dock', id: 'zz-door', position: [40, 0, -36], mode: 'inbound', output: 'zz-sink', appointments: [] },
    { type: 'yard', id: 'zz-yard', doors: ['zz-door'], interval: 900, appointments: [{ at: 10, late: 5, doors: ['zz-door'], load: { kind: 'pallet' } }] },
    { type: 'workstation', id: 'zz-ws', position: [20, 0.8, -30], pickTime: 4, sourceOutput: 'zz-sink', orderOutput: 'zz-sink' },
  );
  s.failures = [{ target: 'zz-track', mtbf: 3600, mttr: 60 }];
  s.equipment = [{ node: 'zz-st', id: 'station.generic', version: '1', digest: 'abc' }];
  return s;
};

// One value for each kind of distribution, by its key.
const DISTS: Obj = { const: 5, uniform: [4, 6], exp: 5, normal: [5, 1], triangular: [4, 5, 6], lognormal: [5, 1], choice: [[5, 1]] };

/** The base scenario, and a copy for each other kind of distribution wherever a distribution goes. */
function scenarios(): Obj[] {
  const out = [base()];
  const found: { ptr: string; path: (string | number)[] }[] = [];
  const all = (s: Sch, v: unknown, path: (string | number)[]) => {
    if (s.oneOf) {
      if (s.oneOf.some((a) => a.required?.[0] === 'triangular')) found.push({ ptr: '', path });
      const k = branch(s.oneOf, v);
      if (k >= 0) all(s.oneOf[k]!, v, path);
    } else if (isObj(v) && s.properties) for (const [key, x] of Object.entries(v)) s.properties[key] && all(s.properties[key]!, x, [...path, key]);
    else if (Array.isArray(v) && s.items) v.forEach((x, j) => all(s.items!, x, [...path, j]));
  };
  all(scenarioJsonSchema as unknown as Sch, out[0], []);
  for (const [key, value] of Object.entries(DISTS)) {
    const s = base();
    for (const f of found) {
      const parent = f.path.slice(0, -1).reduce<unknown>((o, k) => (o as Obj)[k as string], s) as Obj;
      parent[f.path.at(-1) as string] = { [key]: value };
    }
    out.push(s);
  }
  return out;
}

describe('closed objects', () => {
  it('the scenarios below are valid as they stand', () => {
    for (const s of scenarios()) expect(validateScenario(s)).toEqual([]);
  });

  it('every object the JSON Schema closes reports a misspelt key, with its path', () => {
    const closed = closedIn(scenarioJsonSchema);
    expect(closed.length).toBeGreaterThan(90);
    const seen = new Set<string>();
    const missed: string[] = [];
    for (const s of scenarios()) {
      const at: { ptr: string; path: (string | number)[] }[] = [];
      visit(scenarioJsonSchema as unknown as Sch, s, '#', [], at);
      for (const { ptr, path } of at) {
        if (seen.has(ptr)) continue;
        seen.add(ptr);
        const copy = structuredClone(s);
        (path.reduce<unknown>((o, k) => (o as Obj)[k as string], copy) as Obj).zzUnknown = 1;
        const where = path.length ? `${shown(path)}.zzUnknown` : '$.zzUnknown';
        const issues = validateScenario(copy);
        if (!issues.some((i) => i.path === where || (i.path === shown(path) && /zzUnknown/.test(i.message)))) missed.push(`${where} (${ptr}): ${JSON.stringify(issues).slice(0, 200)}`);
      }
    }
    expect(missed).toEqual([]);
    // Every closed object was reached: one added to the schema needs a place in the scenarios above.
    expect(closed.filter((p) => !seen.has(p))).toEqual([]);
  });
});

describe('inputs the validator passed and the build then refused without a path', () => {
  const fc = () => structuredClone(fulfilmentCentreSpec()) as unknown as Obj & { nodes: Obj[]; demand: Obj[] };
  const first = (s: { nodes: Obj[] }, type: string) => s.nodes.findIndex((n) => n.type === type);
  const cases: [string, (s: ReturnType<typeof fc>) => string][] = [
    ['a failure on a source', (s) => {
      s.nodes.push({ type: 'source', id: 'zz-src', output: 'reject', interval: 30 });
      s.failures = [{ target: 'zz-src', at: 5, duration: 5 }];
      return 'failures[0].target';
    }],
    ['a whole number of SKUs', (s) => ((s.demand[0]!.skus as Obj).count = 1.5, 'demand[0].skus.count')],
    ['station columns 0', (s) => ((s.nodes[first(s, 'station')]!.columns = 0), `nodes[${first(s, 'station')}].columns`)],
    ['station slotPitch -1', (s) => ((s.nodes[first(s, 'station')]!.slotPitch = -1), `nodes[${first(s, 'station')}].slotPitch`)],
    ['station crewPriority "x"', (s) => ((s.nodes[first(s, 'station')]!.crewPriority = 'x'), `nodes[${first(s, 'station')}].crewPriority`)],
    ['chute reject "yes"', (s) => (((s.nodes[first(s, 'sorter')]!.chutes as Obj[])[0]!.reject = 'yes'), `nodes[${first(s, 'sorter')}].chutes[0].reject`)],
    ['chute beyond the loop', (s) => (((s.nodes[first(s, 'sorter')]!.chutes as Obj[])[0]!.at = 1e5), `nodes[${first(s, 'sorter')}].chutes[0].at`)],
    ['induct beyond the loop', (s) => (((s.nodes[first(s, 'sorter')]!.inducts as Obj[])[0]!.at = 1e5), `nodes[${first(s, 'sorter')}].inducts[0].at`)],
    ['pickup place "x"', (s) => (((s.nodes[first(s, 'fleet')]!.pickups as Obj[])[0]!.place = 'x'), `nodes[${first(s, 'fleet')}].pickups[0].place`)],
    ['dropoff place [1]', (s) => (((s.nodes[first(s, 'fleet')]!.dropoffs as Obj[])[0]!.place = [1]), `nodes[${first(s, 'fleet')}].dropoffs[0].place`)],
    ['pickup queueHeading "n"', (s) => (((s.nodes[first(s, 'fleet')]!.pickups as Obj[])[0]!.queueHeading = 'n'), `nodes[${first(s, 'fleet')}].pickups[0].queueHeading`)],
    ['misspelt chute key', (s) => (((s.nodes[first(s, 'sorter')]!.chutes as Obj[])[0]!.rejct = true), `nodes[${first(s, 'sorter')}].chutes[0].rejct`)],
    ['misspelt induct key', (s) => (((s.nodes[first(s, 'sorter')]!.inducts as Obj[])[0]!.capasity = 3), `nodes[${first(s, 'sorter')}].inducts[0].capasity`)],
    ['misspelt dropoff key', (s) => (((s.nodes[first(s, 'fleet')]!.dropoffs as Obj[])[0]!.outptu = 'reject'), `nodes[${first(s, 'fleet')}].dropoffs[0].outptu`)],
  ];
  for (const [name, change] of cases)
    it(`${name}: reported with its path`, () => {
      const s = fc();
      expect(validateScenario(s)).toEqual([]);
      const path = change(s);
      expect(validateScenario(s).map((i) => i.path)).toEqual([path]);
    });

  it('the loop runs from 0 up to, not including, its length (where it starts again)', () => {
    const s = fc();
    const i = first(s, 'sorter');
    const chute = (s.nodes[i]!.chutes as Obj[])[0]!;
    chute.at = 0;
    expect(validateScenario(s)).toEqual([]);
    chute.at = 101.4; // 101.41 m round
    expect(validateScenario(s)).toEqual([]);
    chute.at = 101.42;
    expect(validateScenario(s).map((x) => x.path)).toEqual([`nodes[${i}].chutes[0].at`]);
  });

  it('what only the build can refuse is a ScenarioError with the path to it', () => {
    // Two waypoints in one place: the validator refuses it (since round 9), naming the waypoint; the fleet refuses it too.
    const s = fc();
    const i = first(s, 'fleet');
    const wp = s.nodes[i]!.waypoints as Record<string, number[]>;
    const [a, b] = Object.keys(wp);
    wp[b!] = [...wp[a!]!];
    expect(validateScenario(s)).toEqual([{ path: `nodes[${i}].waypoints.${b}`, message: `is in the same place as waypoint "${a}"; merge them or move one` }]);
    let e: unknown;
    try {
      buildScenario(new Simulation({ seed: 1 }), s);
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(ScenarioError);
    expect((e as ScenarioError).issues).toEqual([{ path: `nodes[${i}].waypoints.${b}`, message: expect.stringMatching(/same place/) }]);
  });
});
