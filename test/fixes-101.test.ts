// 1.0.1: checks and feed fixes from round 14's minor findings. Each test fails without its fix.
import { describe, expect, it } from 'vitest';
import { dropFolderWatcher } from '../src/live/node/index.js';
import { LiveSite } from '../src/operations/index.js';
import { staticChecks, validateScenario } from '../src/scenario/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const fs = await mod('node:fs');
const os = await mod('node:os');
const path = await mod('node:path');
const read = (f: string): string => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const SCENARIO = JSON.parse(read('examples/operations/forklift-dock.json'));
const OPS = JSON.parse(read('examples/operations/forklift-dock-operations.json'));

const warningsOf = (s: unknown): string[] => staticChecks(s).filter((c) => c.name === 'settings').map((c) => c.detail);

describe('1.0.1 scenario warnings', () => {
  const ex = (f: string) => JSON.parse(read(f));
  it('warns about an inbound dock with no output, and not one with an output', () => {
    const s = ex('examples/scenarios/distribution-centre.json');
    expect(warningsOf(s).join('\n')).not.toMatch(/inbound dock/);
    delete s.nodes.find((n: { id: string }) => n.id === 'in-dock').output;
    expect(validateScenario(s)).toEqual([]);
    expect(warningsOf(s).join('\n')).toMatch(/in-dock: an inbound dock with no output keeps every load/);
  });

  it('warns about a station whose output is itself and a track that is its own exit', () => {
    const s = ex('docs/cookbook/spur-station.json');
    expect(warningsOf(s).join('\n')).not.toMatch(/output is itself|among its exits/);
    s.nodes.find((n: { id: string }) => n.id === 'pack').output = 'pack';
    s.nodes.find((n: { id: string }) => n.id === 'main1').exits.push('main1');
    expect(validateScenario(s)).toEqual([]);
    const w = warningsOf(s).join('\n');
    expect(w).toMatch(/pack: the station's output is itself/);
    expect(w).toMatch(/main1: the track lists itself among its exits/);
  });

  it('warns when orders ask for more SKUs than their aisles stock', () => {
    const s = ex('examples/scenarios/goods-to-person-5-stations.json');
    const orders = s.demand.find((d: { type: string }) => d.type === 'orders');
    const from = new Set<string>(orders.release.from);
    const stocked = Math.max(...s.nodes.filter((n: { id: string }) => from.has(n.id)).map((n: { fill?: { skus?: number; count?: number } }) => Math.min(n.fill?.skus ?? Infinity, n.fill?.count ?? Infinity)));
    expect(Number.isFinite(stocked)).toBe(true);
    expect(warningsOf(s).join('\n')).not.toMatch(/SKUs but/);
    orders.skus.count = stocked + 1;
    expect(warningsOf(s).join('\n')).toMatch(new RegExp(`orders ask for ${stocked + 1} SKUs but the aisles they are released from stock only ${stocked}`));
  });

  it('refuses a sorter with carriers closer than 0.3 m at check time', () => {
    const s = ex('examples/scenarios/distribution-centre.json');
    const sorter = s.nodes.find((n: { type: string }) => n.type === 'sorter');
    const i = s.nodes.indexOf(sorter);
    sorter.carriers = 400;
    expect(validateScenario(s).map((x) => `${x.path}: ${x.message}`).join('\n')).toMatch(
      new RegExp(`nodes\\[${i}\\]\\.carriers: 400 carriers on a 101\\.4 m loop are 25\\.4 cm apart; they need at least 0\\.3 m \\(at most 338 carriers\\)`),
    );
    sorter.carriers = 338;
    expect(validateScenario(s)).toEqual([]);
  });
});

describe('1.0.1 LiveSite feed checks', () => {
  const sender = () => {
    let seq = 0;
    return (body: Record<string, unknown>) => ({ source: 'wms', seq: seq++, ...body });
  };
  it('refuses a departure before the truck came, and progress the door can\'t do', () => {
    const live = new LiveSite(SCENARIO, OPS);
    const e = sender();
    const one = (m: Record<string, unknown>) => {
      const r = live.feed(e(m))[0];
      return r === 'applied' ? r : `${r}: ${live.problems.at(-1)!.reason}`;
    };
    expect(one({ t: 10, kind: 'truck.departed', truck: 'R01' })).toBe('conflict: truck "R01" has not come yet, so it can\'t leave (send truck.arrived or truck.at-door first)');
    expect(one({ t: 100, kind: 'truck.arrived', truck: 'R01' })).toBe('applied');
    expect(one({ t: 120, kind: 'truck.at-door', truck: 'R01', door: 'door-1' })).toBe('applied');
    // Both doors only receive: loading a truck there is not something they do.
    expect(one({ t: 130, kind: 'truck.progress', truck: 'R01', loaded: 2 })).toBe('conflict: truck "R01" loaded 2 at door "door-1", which only unloads trucks (an inbound door)');
    // Nor is an order loaded onto it there (round 15).
    expect(one({ t: 135, kind: 'order.loaded', order: 'O1', truck: 'R01' })).toBe('conflict: order "O1" loaded on truck "R01" at door "door-1", which only unloads trucks (an inbound door)');
    // Refused before anything changes: no order is made for it.
    expect(live.orders.some((o) => o.id === 'O1')).toBe(false);
    expect(one({ t: 140, kind: 'truck.progress', truck: 'R01', unloaded: 2 })).toBe('applied');
    expect(one({ t: 200, kind: 'truck.departed', truck: 'R01' })).toBe('applied');
  });
});

describe('1.0.1 drop folder', () => {
  it('tries an unreadable file again on the next polls, then gives up on it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'of3d-drop-'));
    const seen: string[] = [];
    const w = dropFolderWatcher({ dir, every: 60000, settle: false, onFile: (_t, n) => seen.push(n) });
    try {
      const f = path.join(dir, 'a.csv');
      fs.writeFileSync(f, 'x\n');
      fs.chmodSync(f, 0o000);
      let readable = true;
      try {
        fs.readFileSync(f, 'utf8');
      } catch {
        readable = false;
      }
      if (readable) return; // running as root: permissions don't stop reads
      expect(w.poll()).toEqual([]);
      expect(w.lastError).toMatch(/can't read a\.csv \(try 1 of 3\)/);
      fs.chmodSync(f, 0o644);
      expect(w.poll()).toEqual(['a.csv']);
      expect(seen).toEqual(['a.csv']);
      // Given up on after three failed reads.
      const g = path.join(dir, 'b.csv');
      fs.writeFileSync(g, 'x\n');
      fs.chmodSync(g, 0o000);
      w.poll();
      w.poll();
      w.poll();
      expect(w.lastError).toMatch(/can't read b\.csv \(gave up after 3 tries\)/);
      fs.chmodSync(g, 0o644);
      expect(w.poll()).toEqual([]);
      expect(w.stats.errors).toBe(4);
    } finally {
      w.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('with settling on (the default), tries an unreadable file again on each of the next polls', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'of3d-drop-'));
    const w = dropFolderWatcher({ dir, every: 60000, onFile: () => {} });
    try {
      const f = path.join(dir, 'a.csv');
      fs.writeFileSync(f, 'x\n');
      fs.chmodSync(f, 0o000);
      let readable = true;
      try {
        fs.readFileSync(f, 'utf8');
      } catch {
        readable = false;
      }
      if (readable) return; // running as root
      w.poll(); // first look: its size and time are noted
      w.poll();
      expect(w.lastError).toMatch(/try 1 of 3/);
      w.poll();
      expect(w.lastError).toMatch(/try 2 of 3/);
      w.poll();
      expect(w.lastError).toMatch(/gave up after 3 tries/);
    } finally {
      w.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
