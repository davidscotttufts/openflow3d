# Distributions

Every random time or count in a scenario (a source's `interval`, a station's
`processTime`, a failure's `mtbf` and `mttr`, an order stream's `lines`, the
operations file's durations) is a `Dist` (in TypeScript, `AnyDist` for the
new forms below): a plain number, or one of these
objects. They are plain JSON, so they go straight into a scenario file, and
every draw comes from the simulation's seeded random streams: the same
scenario and seed give the same numbers.

| Form | What it is | Mean |
|---|---|---|
| `5` or `{ "const": 5 }` | always that value | the value |
| `{ "uniform": [min, max] }` | any value between, equally likely | (min + max) / 2 |
| `{ "exp": mean }` | exponential (Poisson arrivals) | mean |
| `{ "normal": [mean, sd] }` | normal, clamped at 0 (draws below 0 become 0) | mean (before clamping) |
| `{ "triangular": [min, mode, max] }` | triangular | (min + mode + max) / 3 |
| `{ "lognormal": [mean, sd] }` | lognormal, by the mean and sd of the value itself | mean |
| `{ "choice": [[value, weight], ...] }` | one of the values, by weight | weighted mean |
| `{ "gamma": [shape, scale] }` | gamma | shape × scale |
| `{ "weibull": [shape, scale] }` | Weibull (times to failure) | scale × Γ(1 + 1/shape) |
| `{ "beta": [alpha, beta, min, max] }` | beta, stretched over [min, max] | min + (max − min) × alpha / (alpha + beta) |
| `{ "erlang": [k, mean] }` | Erlang: k exponential steps in a row, k a whole number ≥ 1 | mean |
| `{ "empirical": [values], "smooth": true }` | observed values, drawn back at random | see below |

The last five are new in v1.z; scenarios that don't use them run exactly as
before, drawing the same numbers. A scenario file takes them as written. In
TypeScript they are the type `AnyDist`; `sample` and `distMean` take an
`AnyDist`, but the scenario types (a station's `processTime` and the rest)
still say `Dist`, which can't change while the API is frozen, so a new form in
a typed scenario object needs a cast: `processTime: { gamma: [2, 15] } as
unknown as Dist`.

## Gamma, Weibull, beta and Erlang

- **Gamma** `[shape, scale]`: shape > 0, scale ≥ 0. Its sd is
  √shape × scale, so a shape below 1 gives a spread wider than the mean (many
  short times, some very long), and a large shape a narrow bell. Drawn by
  Marsaglia and Tsang's method; for a shape below 1, a draw for shape + 1
  times u^(1/shape).
- **Weibull** `[shape, scale]`: shape > 0, scale ≥ 0. The usual choice for
  times to failure: a shape below 1 means early failures, above 1 wear-out.
  Drawn by inverting its distribution function.
- **Beta** `[alpha, beta, min, max]`: alpha > 0, beta > 0, min ≤ max. A
  bounded time with a shape of your choosing: `[2, 5, 10, 60]` is mostly near
  the short end, never below 10 or above 60. Drawn as X / (X + Y) from two
  gamma draws, so very small shapes still give values at the ends, not 0 / 0.
- **Erlang** `[k, mean]`: k a whole number ≥ 1, mean ≥ 0. The time for k
  exponential steps one after another; its sd is mean / √k, so k = 1 is an
  exponential and larger k are steadier. Drawn as a gamma with shape k.

## Empirical

`{ "empirical": [12.1, 9.8, 15.0, 11.2] }` draws one of the observed values
at random, each equally likely (list a value twice to make it twice as
likely). Its mean is the values' mean. Every draw is one of the values, so
a short list gives a lumpy model.

With `"smooth": true` the sorted values are joined by straight lines and a
draw can land anywhere between the smallest and the largest: each gap between
neighbouring sorted values gets the same share of draws. Its mean counts the
smallest and largest values half: (sum − (smallest + largest) / 2) / (n − 1).
It never draws below the smallest or above the largest observed value.

## Checks

`checkDist(d)` returns what is wrong, or null: `{ "gamma": [0, 1] }` gives
"gamma must be [shape, scale] with shape > 0 and scale ≥ 0", `{ "erlang":
[2.5, 10] }` "erlang must be [k, mean] with k a whole number ≥ 1 and mean ≥
0", `{ "empirical": [] }` "empirical must be a non-empty list of finite
numbers". Scenario times and counts also refuse a `beta` whose min, or an
`empirical` with a value, below 0. `sample(d, rng)` throws the same messages.
The JSON Schema (`schema/scenario-v1.json`) knows every form, so an editor
completes and checks them.

```ts run
import { Rng, checkDist, distMean, sample, type AnyDist } from 'openflow3d';

const times: AnyDist[] = [
  { gamma: [2, 15] },
  { weibull: [1.5, 40] },
  { beta: [2, 5, 10, 60] },
  { erlang: [3, 30] },
  { empirical: [12.1, 9.8, 15.0, 11.2], smooth: true },
];
const rng = new Rng(7);
for (const d of times) {
  if (checkDist(d, { nonNegative: true })) throw new Error(`${JSON.stringify(d)} should be valid`);
  let total = 0;
  for (let i = 0; i < 20000; i++) total += sample(d, rng);
  const m = distMean(d);
  if (Math.abs(total / 20000 - m) > 0.05 * m) throw new Error(`${JSON.stringify(d)}: drew ${total / 20000}, mean ${m}`);
}
if (checkDist({ erlang: [2.5, 10] }) === null) throw new Error('a non-whole k should be refused');
```

## Fitting

`fitDistribution(samples)` in `openflow3d/data` fits the original five
families by default. Name others with `families`, or pass `'all'`:

```ts run
import { fitDistribution } from 'openflow3d/data';

// Invented process times, in seconds (an assumption for the example).
const rng2 = new Rng(3);
const observed = Array.from({ length: 2000 }, () => sample({ gamma: [3, 8] }, rng2));
const fit = fitDistribution(observed, { families: ['gamma', 'weibull', 'erlang', 'lognormal'] });
const [shape] = (fit.candidates.find((c) => typeof c.dist === 'object' && 'gamma' in c.dist)!.dist as { gamma: [number, number] }).gamma;
if (Math.abs(shape - 3) > 0.3) throw new Error(`gamma shape ${shape}, expected about 3`);
fitDistribution(observed, { families: 'all' }).candidates.length; // every family
```

See [live data and calibration](data.md#logs-in-and-fitting) for how each
family is estimated.
