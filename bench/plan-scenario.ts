// An invented layout for the plan benchmark and tests: `loops` recirculating conveyor ovals, each filled with
// `perLoop` loads that never leave, so every load moves in every frame (bench/plan.ts, test/plan.test.ts).
export function loopsScenario(loops = 8, perLoop = 125): Record<string, unknown> {
  const nodes: Record<string, unknown>[] = [];
  for (let i = 0; i < loops; i++) {
    const z = i * 9;
    nodes.push(
      { type: 'source', id: `feed-${i}`, output: `loop-${i}`, interval: 0.6, limit: perLoop, load: { kind: i % 2 ? 'carton' : 'tote', length: 0.6, width: 0.4, height: 0.3 } },
      { type: 'track', id: `loop-${i}`, path: { start: [0, 0.8, z], heading: 0, segments: [{ straight: 40 }, { arc: [3, 180] }, { straight: 40 }, { arc: [3, 180] }] }, speed: 1, spacing: 0.05, policy: 'recirculate', exits: [`loop-${i}`] },
      { type: 'station', id: `check-${i}`, position: [20, 0.8, z + 3.5], processTime: 5 },
    );
  }
  return { version: 1, name: 'Plan benchmark loops', seed: 7, nodes };
}
