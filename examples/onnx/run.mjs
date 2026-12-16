// A trained ONNX model dispatching AMRs, checked against the same network as plain JSON.
//
//   npm run build && npm install --no-save onnxruntime-web
//   node examples/onnx/run.mjs
//
// dispatch.onnx comes from scikit-learn (train.py). ONNX Runtime (WebAssembly, one thread)
// scores every choice of every dispatch decision through `modelDecider`. The script exits 1
// if a run does not repeat exactly, or if a decision or any metric differs from the JSON network
// in the same place. The last column is the JSON network named in the scenario file (`fleet.mlp`),
// which answers within the time step; an outside decider's answer is applied a step later.
import { readFileSync } from 'node:fs';
import * as ort from 'onnxruntime-web';
import { DecisionDriver, modelDecider, runDecisions } from '../../dist/ai/index.js';
import { Simulation, buildScenario, choiceFeatures, mlpScore } from '../../dist/core/index.js';

const read = (f) => readFileSync(new URL(f, import.meta.url));
const spec = JSON.parse(read('corridor.json'));
const net = JSON.parse(read('dispatch.json'));
const SECONDS = 4 * 3600;

ort.env.wasm.numThreads = 1;
const session = await ort.InferenceSession.create(new Uint8Array(read('dispatch.onnx')), { executionProviders: ['wasm'] });
const [input] = session.inputNames;
const [output] = session.outputNames;
const score = async (f, rows, cols) => (await session.run({ [input]: new ort.Tensor('float32', f, [rows, cols]) }))[output].data;
const onnx = modelDecider({ score });
const rows = (f, n, cols) => Array.from({ length: n }, (_, i) => mlpScore(net, f.slice(i * cols, (i + 1) * cols)));
const json = modelDecider({ score: rows });

async function driven(seed, decide) {
  const sim = new Simulation({ seed, dt: spec.dt });
  const driver = new DecisionDriver(sim);
  const built = buildScenario(sim, spec, { policy: (kind, id) => (kind === 'fleet' && id === 'amr' ? driver.fleet() : undefined) });
  await runDecisions(driver, decide, SECONDS);
  return { sim, perHour: built.kpis[0].value(sim) };
}

function inFile(seed, policy) {
  const s = structuredClone(spec);
  if (policy) s.nodes.find((n) => n.id === 'amr').policy = policy;
  const sim = new Simulation({ seed, dt: s.dt });
  const built = buildScenario(sim, s);
  sim.run(SECONDS);
  return { sim, perHour: built.kpis[0].value(sim) };
}

let failed = false;
const fail = (what) => {
  failed = true;
  console.error(`FAIL: ${what}`);
};
let choices = 0;
let decisions = 0;
for (const seed of [101, 102, 103]) {
  let furthest = 0;
  // Every decision: ONNX's answer, and what the JSON network scores highest.
  const both = async (req) => {
    const answer = await onnx(req);
    const best = await json(req);
    if (JSON.stringify(best) !== JSON.stringify(answer)) fail(`seed ${seed}, decision ${req.id}: ONNX chose ${JSON.stringify(answer)}, the JSON network ${JSON.stringify(best)}`);
    const x = choiceFeatures(req.point, req.view).features;
    decisions++;
    if (x.length > 1) choices++;
    const f = new Float32Array(x.flat());
    const theirs = await score(f, x.length, x[0].length);
    rows(f, x.length, x[0].length).forEach((v, i) => (furthest = Math.max(furthest, Math.abs(v - theirs[i]))));
    return answer;
  };
  const a = await driven(seed, both);
  const b = await driven(seed, onnx);
  const c = await driven(seed, json);
  const j = inFile(seed, { name: 'fleet.mlp', params: { net } });
  const rule = inFile(seed);
  const snap = (r) => JSON.stringify(r.sim.metrics.snapshot());
  if (snap(a) !== snap(b)) fail(`seed ${seed}: two ONNX runs differ`);
  if (snap(a) !== snap(c)) fail(`seed ${seed}: ONNX and the JSON network give different runs`);
  if (furthest > 1e-3) fail(`seed ${seed}: scores differ by up to ${furthest}`);
  console.log(`seed ${seed}: built-in rule ${rule.perHour.toFixed(1)} loads/h, ONNX ${a.perHour.toFixed(1)}, JSON network ${c.perHour.toFixed(1)}, in the scenario file ${j.perHour.toFixed(1)}; scores within ${furthest.toExponential(1)}`);
}
if (choices < 100) fail(`only ${choices} decisions had more than one choice`);
console.log(`${decisions} decisions, ${choices} with more than one choice: ${failed ? 'see above' : 'ONNX Runtime and the JSON network agree on every one, and each run repeats exactly'}`);
process.exitCode = failed ? 1 : 0;
