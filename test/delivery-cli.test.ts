// `openflow3d deliver`: the per-stop table, JSON, CSV out, CSV in, the
// improvement heuristic and the errors. Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-deliver-'));
const at = (f: string) => join(dir, f);
const example = (f: string) => new URL(`../docs/cookbook/delivery/${f}`, import.meta.url).pathname;
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe.skipIf(!built)('openflow3d deliver', () => {
  it('prints a per-stop table, totals and the conservation check', async () => {
    const r = await cli('deliver', example('plan.json'));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/6 stops, 10 pallets in 3 compartments \(frozen, chilled, ambient\), 504 cases/);
    expect(r.out).toMatch(/^ {2}stop-1 +97 +47 +5 +70\.4% → 58\.6% +47$/m);
    expect(r.out).toMatch(/Independent check: every count found again/);
    expect(r.out).toMatch(/^ {2}total +504 +117$/m);
    expect(r.out).toMatch(/Conservation: all 504 cases unloaded once/);
    expect(r.out).not.toMatch(/pallet moves/);
  }, 60_000);

  it('--json is the simulateDelivery result; the CSV plan gives the same figures', async () => {
    const a = JSON.parse((await cli('deliver', example('plan.json'), '--json', '--access')).out);
    expect(a.totals).toMatchObject({ cases: 504, unloaded: 504, rehandled: 117, palletMoves: 13 });
    expect(a.conservation.ok).toBe(true);
    expect(a.stops).toHaveLength(6);
    const b = JSON.parse((await cli('deliver', example('plan.csv'), '--json', '--access')).out);
    expect(b.stops).toEqual(a.stops);
    expect(b.totals).toEqual(a.totals);
  }, 60_000);

  it('times, --csv out, and --improve with -o', async () => {
    const r = await cli('deliver', example('plan.json'), '--access', '--handle', '6', '--rehandle', '15', '--pallet-move', '60', '--csv', at('stops.csv'), '--improve', '-o', at('better.json'));
    expect(r.code).toBe(0);
    // 504 × 6 + 117 × 15 + 13 × 60
    expect(r.out).toMatch(new RegExp(`^ {2}total +504 +117 +13 +${504 * 6 + 117 * 15 + 13 * 60}$`, 'm'));
    const d = JSON.parse((await cli('deliver', example('plan.json'), '--doors', '--rule', 'rests-on', '--timing', '--json')).out);
    expect(d.options).toMatchObject({ access: 'doors', rule: 'rests-on', timing: true });
    expect(d.totals.rehandled).toBe(105);
    // A layer 15 mm above the shorter cases under it: refused at the default 5 mm, accepted with --support-tolerance.
    const gapped = JSON.parse(readFileSync(example('plan.json'), 'utf8'));
    gapped.cases = [
      { id: 'low', size: [0.4, 0.4, 0.235], position: [0, 0, 0], pallet: 'F1', order: 'o', stop: 'stop-1' },
      { id: 'top', size: [0.4, 0.4, 0.2], position: [0, 0, 0.25], pallet: 'F1', order: 'o', stop: 'stop-2' },
      ...gapped.stops.slice(2).map((s: string, i: number) => ({ id: `x${i}`, size: [0.2, 0.2, 0.2], position: [1, 0.6, 0], pallet: gapped.pallets[i].id, order: 'o', stop: s })),
      ...gapped.pallets.slice(4).map((p: { id: string }, i: number) => ({ id: `y${i}`, size: [0.2, 0.2, 0.2], position: [0, 0, 0], pallet: p.id, order: 'o', stop: 'stop-6' })),
    ];
    writeFileSync(at('gapped.json'), JSON.stringify(gapped));
    const refused = await cli('deliver', at('gapped.json'));
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/cases\[1\]\.position: case "top" floats: .* more than supportTolerance 0\.005 m/);
    const g = JSON.parse((await cli('deliver', at('gapped.json'), '--support-tolerance', '0.02', '--rule', 'rests-on', '--json')).out);
    expect(g.options).toMatchObject({ supportTolerance: 0.02, tolerance: 0.001 });
    expect(g.stops[0].rehandledIds).toEqual(['top']);
    expect((await cli('deliver', at('gapped.json'), '--support-tolerance', '0.5')).err).toMatch(/--support-tolerance must be at most 0\.1/);
    expect(d.stops[0].events[0]).toMatchObject({ kind: 'park', t0: 0, t1: 120 });
    expect(d.stops.every((s: { trips: number }) => s.trips > 0)).toBe(true);
    expect(d.check).toEqual({ ok: true, mismatches: [] });
    expect(d.stops[0]).toMatchObject({ spread: expect.any(Number), palletsTouched: expect.any(Number) });
    expect((await cli('deliver', example('plan.json'), '--doors', '--access')).err).toMatch(/not both/);
    expect((await cli('deliver', example('plan.json'), '--rule', 'top')).err).toMatch(/--rule must be above or rests-on/);
    expect(r.out).toMatch(/Improvement \(a greedy heuristic, not an optimum\): rehandles 117 → 28, pallet moves \(counted with --access\) 13 → 7/);
    expect(readFileSync(at('stops.csv'), 'utf8').split('\n')[0]).toMatch(/^stop,stop_seq,pallet,compartment,unloaded,rehandled/);
    const again = JSON.parse((await cli('deliver', at('better.json'), '--json', '--access')).out);
    expect(again.totals).toMatchObject({ rehandled: 28, palletMoves: 7 });
  }, 60_000);

  it('--vehicle: axle loads per stop and findings; --strict fails on them; a bad vehicle is refused', async () => {
    const r = await cli('deliver', example('plan.json'), '--vehicle', example('rigid.json'));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Weight and balance \(.*rigid\.json: Invented two-axle rigid truck .*\), rigid:$/m);
    expect(r.out).toMatch(/^ {2}at +payload kg +gross kg +steer kg +drive kg +steer % +centre m +lateral m +findings$/m);
    expect(r.out).toMatch(/^ {2}depot +3164 +7424 +3257 +4167 +43\.9 +3\.47 +-0\.07 +0$/m);
    expect(r.out).toMatch(/^ {2}after stop-2: lateral-imbalance: the drive axle group carries 1938 kg on the left and 1590\.8 kg on the right/m);
    expect((await cli('deliver', example('plan.json'), '--vehicle', example('rigid.json'), '--strict')).code).toBe(1);
    const tt = await cli('deliver', example('plan.json'), '--vehicle', example('tractor-trailer.json'), '--strict');
    expect(tt.code).toBe(0);
    expect(tt.out).toMatch(/steer kg +drive kg +trailer kg +kingpin kg/);
    expect(tt.out).toMatch(/no weight and balance findings ✓/);
    const j = JSON.parse((await cli('deliver', example('plan.json'), '--vehicle', example('tractor-trailer.json'), '--json')).out);
    expect(j.balance.at).toBe('depot');
    expect(j.stops[5].balance.payload).toBe(0);
    writeFileSync(at('narrow.json'), JSON.stringify({ kind: 'rigid', floor: { width: 1.5 }, steer: { position: -1 }, drive: { position: 4 } }));
    const bad = await cli('deliver', example('plan.json'), '--vehicle', at('narrow.json'));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/not a valid vehicle for this plan:\n {2}floor\.width: row 1 is 1\.6 m wide, wider than the floor \(1\.5 m\)/);
    // Side-door pallet time needs --doors.
    expect((await cli('deliver', example('plan.json'), '--pallet-move-side', '90')).err).toMatch(/give --doors too/);
    const side = JSON.parse((await cli('deliver', example('plan.json'), '--doors', '--timing', '--pallet-move-side', '90', '--json')).out);
    const plain = JSON.parse((await cli('deliver', example('plan.json'), '--doors', '--timing', '--json')).out);
    expect(side.totals.time).toBeGreaterThan(plain.totals.time);
  }, 60_000);

  it('--round: timeline, findings, cost and runs; --reorder; --strict fails on a late stop; a bad round is refused', async () => {
    const r = await cli('deliver', example('plan.json'), '--timing', '--round', example('round.json'), '--reorder');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Round \(.*round\.json: Invented example round .*\): leaves 06:00, back 12:36; 6\.60 h on duty, 2\.96 h driving$/m);
    expect(r.out).toMatch(/^ {2}stop-1 +38\.0 +06:38 +07:00–08:00 +22\.0 +07:00 +35\.2 +07:35 +0 +waited$/m);
    expect(r.out).toMatch(/^ {2}stop-5 +22\.0 +11:21 +09:30–11:00 +0\.0 +11:21 +24\.6 +11:45 +20\.6 +late$/m);
    expect(r.out).toMatch(/^ {2}break 09:34–10:04 at stop-3$/m);
    expect(r.out).toMatch(/cost \(your rates\) example units: 319\.58 = driver 150\.00 \+ overtime 71\.92/);
    expect(r.out).toMatch(/500 seeded runs \(seed 1\)/);
    expect(r.out).toMatch(/Stop order \(every order tried: the optimum\): stop-1 → stop-2 → stop-3 → stop-5 → stop-4 → stop-6\n {4}cost 319\.58 → 311\.27, rehandles 117 → 117/);
    expect((await cli('deliver', example('plan.json'), '--timing', '--round', example('round.json'), '--strict')).code).toBe(1);
    const j = JSON.parse((await cli('deliver', example('plan.json'), '--timing', '--round', example('round.json'), '--json', '--reorder')).out);
    expect(j.round.stops[4]).toMatchObject({ stop: 'stop-5', status: 'late' });
    expect(j.round.cost.total).toBeCloseTo(319.585, 3);
    expect(j.round.variability.stops).toHaveLength(6);
    expect(j.reorder.after.order[5]).toBe('stop-6');
    expect(j.reorder).toMatchObject({ exhaustive: true, evaluations: 120 });
    // Without --timing the service is the fixed time only, and the CLI says so.
    expect((await cli('deliver', example('plan.json'), '--round', example('round.json'))).out).toMatch(/service is the round's fixed time only/);
    const round = JSON.parse(readFileSync(example('round.json'), 'utf8'));
    round.stops[0].windows = [['9:7', '10:00']];
    writeFileSync(at('bad-round.json'), JSON.stringify(round));
    const bad = await cli('deliver', example('plan.json'), '--round', at('bad-round.json'));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/not a valid delivery round for this plan:\n {2}stops\[0\]\.windows\[0\]\[0\]: not a time of day: "9:7"/);
    expect((await cli('deliver', example('plan.json'), '--reorder')).err).toMatch(/give --round round\.json too/);
    expect((await cli('deliver', example('plan.json'), '--strict')).err).toMatch(/give --rules, --vehicle or --round too/);
  }, 60_000);

  it('--rules: stacking findings when loaded and after each stop, checked again; bad rules refused', async () => {
    const r = await cli('deliver', example('plan.json'), '--rules', example('rules.json'));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Stacking \(.*rules\.json\), loaded: 35 findings \(5 too-tall, 1 too-heavy, 29 poorly-supported\)$/m);
    expect(r.out).toMatch(/too-tall: pallet "C1" is 1\.55 m tall, above its limit of 1\.3 m/);
    // Hanging cases settle after each stop: 8, 5, 3 and 2 new findings, none with nothing under it.
    expect(r.out).toMatch(/^ {2}after stop-1: 8 new findings \(rehandled cases put back, hanging cases settled\)$/m);
    expect(r.out).toMatch(/^ {2}after stop-4: 2 new findings/m);
    expect(r.out).not.toMatch(/nothing under it/);
    expect(r.out).toMatch(/Stacking check: loads, support and findings found again ✓/);
    const j = JSON.parse((await cli('deliver', example('plan.json'), '--rules', example('rules.json'), '--json')).out);
    expect(j.stacking.counts).toEqual({ 'too-tall': 5, 'too-heavy': 1, overloaded: 0, 'poorly-supported': 29, 'on-no-stack': 0 });
    expect(j.stackingCheck).toEqual({ ok: true, mismatches: [] });
    expect(j.stops[0].stacking).toMatchObject({ ok: false, appeared: expect.any(Array) });
    expect(j.stops.map((s: { stacking: { findings: unknown[] } }) => s.stacking.findings.length)).toEqual([30, 26, 16, 8, 2, 0]);
    // --strict: exit 1 on any finding; with rules that nothing breaks, exit 0.
    const strict = await cli('deliver', example('plan.json'), '--rules', example('rules.json'), '--strict');
    expect(strict.code).toBe(1);
    expect(strict.out).toMatch(/Stacking check: loads, support and findings found again ✓/);
    writeFileSync(at('loose-rules.json'), JSON.stringify({ supportFraction: 0 }));
    expect((await cli('deliver', example('plan.json'), '--rules', at('loose-rules.json'), '--strict')).code).toBe(0);
    expect((await cli('deliver', example('plan.json'), '--strict')).err).toMatch(/--strict fails the run on stacking, weight and balance or round findings: give --rules, --vehicle or --round too/);
    // Without --rules, nothing about stacking.
    const plain = JSON.parse((await cli('deliver', example('plan.json'), '--json')).out);
    expect(plain).not.toHaveProperty('stacking');
    expect(plain.stops[0]).not.toHaveProperty('stacking');
    writeFileSync(at('bad-rules.json'), JSON.stringify({ maxWeight: -5, pallets: { Q1: {} } }));
    const bad = await cli('deliver', example('plan.json'), '--rules', at('bad-rules.json'));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/not valid stacking rules:\n {2}maxWeight: must be a mass in kg, ≥ 0, got -5\n {2}pallets\.Q1: no pallet "Q1" in the plan/);
  }, 60_000);

  it('errors: an invalid plan names each path (and the CSV line); bad flags', async () => {
    const plan = JSON.parse(readFileSync(example('plan.json'), 'utf8'));
    plan.cases[3].position[2] = 5;
    writeFileSync(at('bad.json'), JSON.stringify(plan));
    const r = await cli('deliver', at('bad.json'));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/not a valid load plan:\n {2}cases\[3\]\.position: .*maxHeight/);
    const csv = readFileSync(example('plan.csv'), 'utf8').split('\n');
    csv[2] = csv[2].replace(/,stop-5,5,/, ',stop-9,5,');
    writeFileSync(at('bad.csv'), csv.join('\n'));
    const c = await cli('deliver', at('bad.csv'));
    expect(c.code).toBe(1);
    expect(c.err).toMatch(/line 3: stop_seq 5 is stop "stop-5" on an earlier row, not "stop-9"/);
    expect((await cli('deliver')).err).toMatch(/give one load plan file/);
    expect((await cli('deliver', example('plan.json'), '-o', at('x.json'))).err).toMatch(/give --improve too/);
    expect((await cli('deliver', example('plan.json'), '--pallet-move', '5')).err).toMatch(/give --access or --doors too/);
    expect((await cli('deliver', example('plan.json'), '--handle', '-1')).code).toBe(1);
    expect((await cli('deliver', example('plan.json'), '--seed', '1')).err).toMatch(/--seed does not apply to deliver/);
    expect((await cli('deliver', example('plan.json'), '--csv', example('plan.json'))).code).toBe(1);
    expect(existsSync(at('x.json'))).toBe(false);
    expect((await cli('--help')).out).toMatch(/openflow3d deliver <plan\.json\|plan\.csv>/);
  }, 60_000);
});
