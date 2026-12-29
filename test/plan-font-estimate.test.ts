// drawPlan's label font family, and estimatePlan: what recordPlan would make and cost, before making it.
import { describe, expect, it } from 'vitest';
import '../src/standalone/aisle-stages.js';
import { type PlanContext, PLAN_MAX_LOAD_STEPS, encodePlanTrack, drawPlan, estimatePlan, recordPlan } from '../src/plan/index.js';
import { loopsScenario } from '../bench/plan-scenario.js';

/** A 2D context that records the fonts set. */
function fontCtx(): { ctx: PlanContext; fonts: string[] } {
  const fonts: string[] = [];
  const t: Record<string, unknown> = {};
  const ctx = new Proxy(t, {
    get: (o, k) => (k in o ? o[k as string] : () => {}),
    set: (o, k, v) => {
      if (k === 'font') fonts.push(v as string);
      o[k as string] = v;
      return true;
    },
  }) as unknown as PlanContext;
  return { ctx, fonts };
}

const one = { version: 1, nodes: [{ id: 'a', type: 'station', position: [0, 0, 0], processTime: 1 }] };

describe('drawPlan font', () => {
  const track = recordPlan(one, { from: 0, to: 1, sampleEvery: 1 });
  it('sets the labels in the family given, beside fontSize', () => {
    const r = fontCtx();
    drawPlan(r.ctx, track, 0, { width: 100, height: 100, font: 'Barlow, sans-serif', fontSize: 13 });
    expect(r.fonts).toEqual(['13px Barlow, sans-serif']);
  });
  it('keeps 11px sans-serif without it', () => {
    const r = fontCtx();
    drawPlan(r.ctx, track, 0, { width: 100, height: 100 });
    expect(r.fonts).toEqual(['11px sans-serif']);
  });
  it('refuses a font that is not a family, also with labels off', () => {
    for (const font of ['', 'a; color: red', 7 as unknown as string, 'x'.repeat(201)]) {
      expect(() => drawPlan(fontCtx().ctx, track, 0, { font }), String(font)).toThrow(/drawPlan: font must be a CSS font family/);
      expect(() => drawPlan(fontCtx().ctx, track, 0, { font, labels: false })).toThrow(/drawPlan: font/);
    }
  });
});

describe('estimatePlan', () => {
  const scenario = loopsScenario(2, 20);
  const opts = { from: 20, to: 40, sampleEvery: 0.5 };
  it('gives the samples, load positions and bytes recordPlan keeps', () => {
    const e = estimatePlan(scenario, opts);
    const tr = recordPlan(scenario, opts);
    expect(e.samples).toBe(tr.times.length);
    expect(e.loadSamples).toBe(tr.ids.length);
    let peak = 0;
    for (let k = 0; k < tr.times.length; k++) peak = Math.max(peak, tr.offsets[k + 1]! - tr.offsets[k]!);
    expect(e.peakLoads).toBe(peak);
    const arrays = [tr.times, tr.offsets, tr.ids, tr.xz, tr.yaw, tr.style, tr.states, tr.busy, tr.done, ...tr.tracks];
    expect(e.bytes).toBe(arrays.reduce((a, x) => a + x.byteLength, 0));
    // The encoded track is these arrays, padded, and a JSON header.
    const enc = encodePlanTrack(tr).byteLength;
    expect(enc).toBeGreaterThanOrEqual(e.bytes);
    expect(e.maxLoadSteps).toBe(PLAN_MAX_LOAD_STEPS);
    expect(e.overLimit).toBe(false);
  });
  it('says beforehand that a run would pass maxLoadSteps, and by how much, without throwing', () => {
    const e = estimatePlan(scenario, { ...opts, maxLoadSteps: 5000 });
    expect(e.overLimit).toBe(true);
    expect(e.loadSteps).toBeGreaterThan(5000);
    expect(() => recordPlan(scenario, { ...opts, maxLoadSteps: 5000 })).toThrow(/maxLoadSteps/);
    // With the cap raised to the load-steps it gave, the recording runs.
    expect(() => recordPlan(scenario, { ...opts, maxLoadSteps: e.loadSteps })).not.toThrow();
    expect(estimatePlan(scenario, { ...opts, maxLoadSteps: e.loadSteps }).overLimit).toBe(false);
  });
  it('checks its options as recordPlan does, under its own name', () => {
    expect(() => estimatePlan(scenario, { ...opts, to: 10 })).toThrow(/^estimatePlan: to must be/);
    expect(() => estimatePlan(scenario, { ...opts, nope: 1 } as never)).toThrow(/estimatePlan/);
  });
});
