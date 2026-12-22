import { afterEach, describe, expect, it } from 'vitest';
import { type Handover, handover, handoverPage } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const json = async (f: string): Promise<Loose> => {
  const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
  return JSON.parse(readFileSync(`examples/operations/${f}.json`, 'utf8'));
};
afterEach(() => breathe());

/** A page's data with something of everything. */
const full = (over: Partial<Handover> = {}): Handover => ({
  name: 'North <b>hall</b>',
  now: 21_600,
  until: 36_000,
  plan: { behind: 12.4, level: { middle: 25_200 }, worst: { t: 28_800, behind: 40 }, done: 88, booked: 100 },
  tasks: [
    { kind: 'blocked', what: 'T1', door: 'door-1' },
    { kind: 'down', what: 'door-2' },
    { kind: 'late', what: 'T2', to: 22_000 },
    { kind: 'orders', what: 'out', count: 1 },
    { kind: 'at risk', what: 'T3', door: 'door-3', to: 25_200, chance: 0.35 },
    { kind: 'short', what: 'pickers', from: 21_600, to: 25_200, count: 2 },
  ],
  doors: [],
  trucks: [],
  orders: [],
  lateOrders: Array.from({ length: 14 }, (_, i) => ({ id: `o${i}`, service: 'express', shipBy: 20_000, stage: 'staged' as const })),
  teams: [],
  out: [{ what: 'pickers/person/1', from: 0, reason: 'ill & away' }],
  ...over,
});

describe('handover', () => {
  it('tells the state at the moment and what is ahead', async () => {
    const h = handover({ ...(await json('ship-waves')), dt: 0.5 }, await json('ship-waves-operations'), { now: 10_800, ahead: 7200, seeds: [1] });
    expect([h.now, h.until]).toEqual([10_800, 18_000]);
    expect(h.doors.map((d) => d.id)).toEqual(['door-1', 'door-2']);
    expect(h.trucks.length).toBeGreaterThan(0);
    expect(h.trucks.every((t) => t.now !== 'left')).toBe(true);
    expect(h.orders.reduce((n, o) => n + o.now.shipped, 0)).toBeGreaterThan(0);
    expect(h.teams[0]!.hours.map((x) => x.from)).toEqual([10_800, 14_400]);
    expect(h.plan!.behind).toBeCloseTo(h.plan!.booked - h.plan!.done, 6);
  });

  it('one picker for the work of five: says who is short and which trucks are at risk', async () => {
    const s = await json('ship-waves');
    for (const n of s.nodes) if (n.type === 'crew') n.size = 1;
    s.dt = 0.5;
    const h = handover(s, await json('ship-waves-operations'), { now: 10_800, ahead: 7200, seeds: [1] });
    const short = h.tasks.find((t) => t.kind === 'short')!;
    expect(short).toMatchObject({ what: 'pickers', from: 10_800 });
    expect(short.count).toBeGreaterThanOrEqual(1);
    for (const t of h.tasks.filter((x) => x.kind === 'at risk')) expect(t.chance).toBeGreaterThanOrEqual(0.2);
  });

  it('works without trucks, and lists who is away in the hours ahead only', async () => {
    const ops = { operations: 1, crews: { floor: { away: [{ person: 0, from: 0, to: 3600 }, { person: 1, from: 9000, reason: 'ill' }] } } };
    const h = handover(await json('forklift-crew'), ops, { now: 7200, ahead: 3600, seeds: [1, 2] });
    expect(h.plan).toBeUndefined();
    expect([h.trucks, h.lateOrders]).toEqual([[], []]);
    expect(h.out).toEqual([{ what: 'floor/person/1', from: 9000, reason: 'ill' }]);
  });

  it('checks its options', async () => {
    const s = await json('forklift-crew');
    const none = { operations: 1 };
    expect(() => handover(s, none, {} as Loose)).toThrow(/now is required/);
    expect(() => handover(s, none, { now: 0, ahead: 60 })).toThrow(/ahead must be from 900/);
    expect(() => handover(s, none, { now: 0, hours: 4 } as Loose)).toThrow(/hours/);
  });

  it('refuses a now past the longest run before running up to it', async () => {
    // Round 12: a now typed in ms ran for minutes, then failed in forecastTrucks.
    const [s, ops] = await Promise.all([json('truck-yard'), json('truck-yard-operations')]);
    const t0 = Date.now();
    expect(() => handover(s, ops, { now: 1e7, seeds: [1, 2] })).toThrow(/^handover: now \+ ahead is 10014400 s, more than the maximum of 2592000 s/);
    expect(() => handover(s, ops, { now: 2_592_000 - 900, ahead: 901, seeds: [1] })).toThrow(/^handover: now \+ ahead/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

describe('handoverPage', () => {
  it('is one document without scripts, with everything from the files escaped', () => {
    const p = handoverPage(full());
    expect(p).toMatch(/^<!doctype html><html lang="en">/);
    expect(p).not.toMatch(/<script|<b>hall|https?:/);
    expect(p).toContain('North &#60;b&#62;hall');
    expect(p).toContain('ill &#38; away');
    expect(p).toContain('to the end');
  });

  it('says what to do in words, most pressing first', () => {
    const items = [...handoverPage(full()).matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]!.replace(/&#39;/g, "'"));
    expect(items).toEqual([
      "Make room for T1 at door-1: it can't be unloaded, as the way out is full.",
      'door-2 is out of order.',
      'Get T2 away: it has to leave by 6:07 and will be late.',
      '1 order is past the promised time and still here.',
      'Watch T3 at door-3: 35% chance that it leaves after 7:00.',
      'pickers: about 2 more needed from 6:00 to 7:00.',
    ]);
    expect(handoverPage(full({ tasks: [] }))).toContain('Nothing stands out.');
  });

  it('keeps long lists short, and the trucks at risk in them', () => {
    const trucks = Array.from({ length: 20 }, (_, i) => ({ id: `T${i}`, at: 'yard', booked: 22_000 + i, now: 'due' as const, late: { share: i === 19 ? 0.5 : 0, low: 0, high: 1 }, missing: { share: 0, low: 0, high: 1 }, leaves: {} }));
    const p = handoverPage(full({ trucks: trucks as Loose }), { trucks: 3, orders: 2 });
    expect([...p.matchAll(/<td>(T\d+)<\/td>/g)].map((m) => m[1])).toEqual(['T0', 'T1', 'T19']);
    expect(p).toContain('and 17 more, less pressing');
    expect(p).toContain('and 12 more');
    expect(() => handoverPage(full(), { trucks: -1 })).toThrow(/trucks must be a whole number/);
  });

  it('gives the chance to be late, and the hours needed before those possible', () => {
    const chance = { share: 0, low: 0, high: 1 };
    const p = handoverPage(
      full({
        trucks: [{ id: 'T7', at: 'yard', booked: 22_000, leaveBy: 25_200, now: 'due', late: { ...chance, share: 0.3 }, missing: chance, leaves: { middle: 24_000 } }] as Loose,
        teams: [{ id: 'pickers', kind: 'crew', size: 3, hours: [{ from: 21_600, to: 25_200, needed: 4.25, possible: 2.5, done: 0, carried: 0, short: { ...chance, share: 0.8 } }, { from: 25_200, to: 28_800, needed: 1, possible: 3, done: 0, carried: 0, short: chance }] }],
      }),
    );
    const cells = (first: string) => [...new RegExp(`<tr><td>${first}</td>(.*?)</tr>`).exec(p)![1]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]);
    expect(cells('T7')).toEqual(['Due', '6:07', '7:00', '6:40', '30%']);
    expect(cells('pickers')).toEqual(['4.3 / 2.5<br>short', '1.0 / 3.0']);
  });

  it('keeps the English for names that are left out, and refuses what is no text', () => {
    const strings = { head: { door: 'Tor', truck: undefined }, doorStatus: { free: 'Frei' } } as Loose;
    const p = handoverPage(full({ doors: [{ id: 'door-1', kind: 'inbound', status: 'free', late: false }, { id: 'door-2', kind: 'inbound', status: 'closed', late: false }] as Loose }), { strings });
    expect(p).toContain('<th scope="col">Tor</th><th scope="col">Now</th><th scope="col">Truck</th>');
    expect(p).toContain('<td>Frei</td>');
    expect(p).not.toContain('undefined');
    expect(() => handoverPage(full(), { strings: { title: 5 } as Loose })).toThrow(/handoverPage: strings.title must be text/);
    expect(() => handoverPage(full(), { strings: 'de' as Loose })).toThrow(/handoverPage: strings must be an object/);
  });

  it('takes other words and times', () => {
    const p = handoverPage(full(), { strings: { lang: 'de', title: 'Schichtübergabe', at: (t) => `um ${t}` }, formatTime: (t) => `${t / 3600} h` });
    expect(p).toContain('<html lang="de">');
    expect(p).toContain('<h1>Schichtübergabe um 6 h: ');
  });
});
