import { type LearnedPoint, choiceFeatures } from '../core/learned.js';
import type { Decider, DecisionAnswer, DecisionRequest } from './driver.js';

/**
 * A model that scores choices: given `rows` choices of `cols` features each
 * (row-major), it returns one score per row (higher wins). Wrap any runtime:
 * ONNX Runtime, TensorFlow.js, a remote service.
 */
export interface ScoreModel {
  score(features: Float32Array, rows: number, cols: number): ArrayLike<number> | Promise<ArrayLike<number>>;
}

/**
 * A decider (for `runDecisions`) that asks a model to score every choice and
 * takes the best, the first on a tie (NaN scores count as -Infinity; a wrong
 * number of scores throws). With a runtime that computes the same way
 * every time (ONNX Runtime on its CPU or WebAssembly backend, one thread), runs
 * repeat exactly; float32 models won't match the float64 `fleet.mlp` bit for bit.
 *
 * ```ts
 * const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
 * const decide = modelDecider({ score: async (f, r, c) => (await session.run({ x: new ort.Tensor('float32', f, [r, c]) })).y.data });
 * ```
 */
export function modelDecider(model: ScoreModel): Decider {
  return async (req: DecisionRequest): Promise<DecisionAnswer> => {
    const c = choiceFeatures(req.point as LearnedPoint, req.view);
    if (!c.answers.length) return null;
    const cols = c.features[0]!.length;
    const f = new Float32Array(c.answers.length * cols);
    c.features.forEach((row, i) => f.set(row, i * cols));
    const s = await model.score(f, c.answers.length, cols);
    if (!s || s.length !== c.answers.length) throw new Error(`modelDecider: decision ${req.id} (${req.owner} ${req.point}): the model returned ${s?.length ?? 'no'} scores for ${c.answers.length} choices`);
    // NaN counts as -Infinity; the first wins a tie.
    const at = (i: number) => (Number.isNaN(s[i]) ? -Infinity : (s[i] as number));
    let bi = 0;
    for (let i = 1; i < c.answers.length; i++) if (at(i) > at(bi)) bi = i;
    return c.answers[bi]!;
  };
}
