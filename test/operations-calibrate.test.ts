// calibrateSite: calibrate over a scenario and its operations file (invented site).
import { afterEach, describe, expect, it } from "vitest";
import { calibrateSite, sweepSite } from "../src/operations/index.js";
import { breathe } from "./helpers/yielding.js";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(breathe);

const scenario: Loose = {
  version: 1,
  dt: 0.5,
  duration: 14400,
  nodes: [
    { type: "sink", id: "out" },
    { type: "crew", id: "people", home: [20, 0, 0], size: 2, speed: 1.2 },
  ],
  kpis: [{ name: "Out", count: "out.consumed" }],
};
const operations: Loose = {
  operations: 1,
  pickAreas: [
    {
      id: "racks",
      position: [20, 0, 5],
      aisles: 3,
      bays: 10,
      crew: "people",
      batch: 2,
      setupTime: 120,
      pickTime: { exp: 8 },
      output: "out",
    },
  ],
  orders: [
    {
      rate: 30,
      lines: { uniform: [1, 5] },
      skus: { count: 60 },
      area: "racks",
    },
  ],
  kpis: [{ name: "Tour time (s)", mean: "racks.tourTime" }],
};
const setup = {
  name: "setup",
  path: "operations.pickAreas[id=racks].setupTime",
  min: 20,
  max: 400,
};

describe("calibrateSite", () => {
  it("recovers a pick area setup time from the tour time it produced on other seeds", () => {
    const [truth] = sweepSite(
      { scenario, operations },
      [setup],
      [{ setup: 120 }],
      { seeds: [11, 12, 13] },
    );
    const observed = truth!.kpis["Tour time (s)"]!.mean;
    const r = calibrateSite(
      { scenario, operations },
      [setup],
      [{ kpi: "Tour time (s)", observed }],
      { budget: 60 },
    );
    expect(Math.abs((r.values.setup as number) - 120)).toBeLessThan(12);
    expect(Math.abs(r.targets[0]!.holdoutError)).toBeLessThan(0.08);
    expect(r.evaluated).toBeLessThanOrEqual(20);
    const s = r.spread.variables.setup as { min: number; max: number };
    expect(s.min).toBeLessThanOrEqual(r.values.setup as number);
    expect(s.max).toBeGreaterThanOrEqual(r.values.setup as number);
    // Neither file is touched.
    expect(operations.pickAreas[0].setupTime).toBe(120);
  });

  it("names itself in errors, and refuses a KPI that is in neither file", () => {
    expect(() => calibrateSite({ scenario, operations }, [setup], [])).toThrow(
      /^calibrateSite: no targets/,
    );
    expect(() =>
      calibrateSite(
        { scenario, operations },
        [setup],
        [{ kpi: "Tour time (s)", observed: 100 }],
        { budjet: 3 } as Loose,
      ),
    ).toThrow(/^calibrateSite: unknown option "budjet"/);
    expect(() =>
      calibrateSite(
        { scenario, operations },
        [setup],
        [{ kpi: "Nope", observed: 1 }],
        { budget: 6 },
      ),
    ).toThrow(/calibrateSite: no KPI "Nope"/);
    expect(() =>
      calibrateSite(
        {
          scenario,
          operations: { operations: 1, pickAreas: [{ id: "racks" }] },
        },
        [setup],
        [{ kpi: "Out", observed: 1 }],
      ),
    ).toThrow();
  });
});
