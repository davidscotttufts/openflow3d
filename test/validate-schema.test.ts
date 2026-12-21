import { describe, expect, it } from 'vitest';
import { scenarioJsonSchema, validateScenario } from '../src/core/index.js';

type Sch = { properties?: Record<string, unknown>; oneOf?: Sch[]; items?: Sch };

describe('validator and JSON Schema agree on field names', () => {
  it('never calls a schema-documented node field "unknown"', () => {
    const alts = (scenarioJsonSchema.properties.nodes.items as unknown as Sch).oneOf!;
    expect(alts.length).toBeGreaterThan(5);
    const bad: string[] = [];
    for (const alt of alts) {
      const t = (alt.properties!.type as { const: string }).const;
      for (const k of Object.keys(alt.properties!)) {
        const n: Record<string, unknown> = { type: t, id: 'x' };
        if (!(k in n)) n[k] = 0;
        const issues = validateScenario({ version: 1, nodes: [n, { type: 'sink', id: 's' }] }).filter((i) => /unknown field/.test(i.message) && i.path === `nodes[0].${k}`);
        if (issues.length) bad.push(`${t}.${k}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('never calls a schema-documented top-level, failure or KPI field "unknown"', () => {
    const top = Object.keys(scenarioJsonSchema.properties);
    const issues = validateScenario(Object.fromEntries(top.map((k) => [k, k === 'version' ? 1 : undefined]))).filter((i) => /unknown field/.test(i.message));
    expect(issues).toEqual([]);
    const sub = (s: Sch) => Object.keys((s.items?.oneOf?.[0] ?? s.items)?.properties ?? {});
    const props = scenarioJsonSchema.properties as unknown as Record<string, Sch>;
    for (const [key, list] of [
      ['failures', sub(props.failures!)],
      ['kpis', sub(props.kpis!)],
      ['demand', sub(props.demand!)],
    ] as const) {
      for (const k of list) {
        const item: Record<string, unknown> = key === 'demand' ? { type: 'orders' } : {};
        item[k] = item[k] ?? 0;
        const found = validateScenario({ version: 1, nodes: [{ type: 'sink', id: 's' }], [key]: [item] }).filter((i) => /unknown field/.test(i.message));
        expect(found, `${key}.${k}`).toEqual([]);
      }
    }
  });

  it('both refuse an empty id or KPI name', () => {
    const none: string[] = [];
    const walk = (s: unknown, at: string): void => {
      if (!s || typeof s !== 'object') return;
      for (const [k, v] of Object.entries(s)) {
        if (k === 'id' && (v as { type?: string }).type === 'string' && (v as { minLength?: number }).minLength !== 1) none.push(`${at}.id`);
        walk(v, `${at}.${k}`);
      }
    };
    walk(scenarioJsonSchema, '$');
    expect(none).toEqual([]);
    expect(validateScenario({ version: 1, nodes: [{ type: 'sink', id: '' }] })).toEqual([expect.objectContaining({ path: 'nodes[0].id', message: 'must be a non-empty string' })]);
  });

  it('checks the values of supports, operatorAt, carry, trailer and unloadTo', () => {
    const issues = validateScenario({
      version: 1,
      nodes: [
        { type: 'track', id: 't', path: { start: [0, 0, 0], segments: [{ straight: 5 }] }, supports: 'stilts', exits: ['s'] },
        { type: 'workstation', id: 'w', position: [0, 0, 0], operatorAt: [1] },
        { type: 'fleet', id: 'f', vehicles: 1, waypoints: { a: [0, 0, 0], b: [1, 0, 0] }, lanes: [['a', 'b']], pickups: [{ id: 'pu', at: 'a' }], dropoffs: [{ id: 'do', at: 'b', output: 's' }], carry: { ahead: 'far', up: 1 } },
        { type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 60, output: 's', trailer: { length: -1 }, unloadTo: [1, 2, 3] },
        { type: 'sink', id: 's' },
      ],
    });
    const paths = issues.map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['nodes[0].supports', 'nodes[1].operatorAt', 'nodes[2].carry.ahead', 'nodes[2].carry.up', 'nodes[3].trailer.length', 'nodes[3].unloadTo']));
    expect(issues.filter((i) => /unknown field for/.test(i.message))).toEqual([]);
  });
});

describe('validator and JSON Schema agree on values (round 10 nits)', () => {
  const s = scenarioJsonSchema as unknown as { properties: { $schema: { type: string } } };
  const constAlt = JSON.parse(JSON.stringify(scenarioJsonSchema)) as { properties: { nodes: { items: { oneOf: Sch[] } } } };
  it('$schema must be a string in both', () => {
    expect(s.properties.$schema.type).toBe('string');
    expect(validateScenario({ version: 1, $schema: 5, nodes: [{ type: 'sink', id: 's' }] }).map((i) => i.path)).toEqual(['$.$schema']);
  });
  it('a { const } time below 0 is refused by both', () => {
    const station = constAlt.properties.nodes.items.oneOf.find((a) => (a.properties!.type as { const: string }).const === 'station')!;
    const pt = station.properties!.processTime as { oneOf: { properties?: { const?: { minimum?: number } } }[] };
    expect(pt.oneOf.find((x) => x.properties?.const)!.properties!.const!.minimum).toBe(0);
    const v = validateScenario({ version: 1, nodes: [{ type: 'station', id: 'st', position: [0, 0, 0], processTime: { const: -3 }, output: 's' }, { type: 'sink', id: 's' }] });
    expect(v.map((i) => i.path)).toContain('nodes[0].processTime');
  });
});
