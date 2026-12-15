# Agents, recorded decisions and outside deciders

`openflow3d/ai` builds on [decision policies](policies.md). It does three things:

- It turns each person and vehicle into an **agent** with its own identity, attributes and policy.
- It **records** every decision a run makes and **replays** it exactly.
- It hands decisions to a decider **outside** the simulation, such as a person at
  a keyboard, a language model or a learning agent, without losing reproducibility.

```ts
import { fleetAgents, crewAgents, recordPolicy, replayPolicy, ReplayCursor, DecisionDriver, runDecisions, languageModelDecider } from 'openflow3d/ai';
```

## Agents

```ts
const forklifts = fleetAgents({
  attributes: (agent, rng) => ({ experience: rng.range(0, 10) }),
  policyFor: (agent) => (agent.attrs.experience < 2 ? { propose: ({ oldest, distance }) => ({ pickup: oldest.id, score: distance(oldest) * 1.5 }) } : undefined),
});
new Fleet(sim, { id: 'forklifts', kind: 'forklift', vehicles: 6, waypoints, lanes, policy: forklifts });
```

Free vehicles **propose**: each one names the pickup it would serve and a score.
An **arbiter** grants the lowest score, and a tie goes to the lower index. The
default proposal is the oldest waiting load, scored by driving distance, which
is exactly the fleet's built-in rule. Agents with no policy of their own
therefore behave bit for bit like the plain fleet, and the tests check this on
the example layouts. A vehicle can also decline (`null`), choose its own
drop-off, or choose where it parks.

`crewAgents` works the same way for people. A free person proposes a score for
a new task (default: walking distance) or declines, and a person who has
finished picks the next waiting task.

Each agent has:

- `id`, for example `forklifts/2`.
- `kind` (`person`, `forklift`, `amr` or `agv`).
- `attrs`, seeded from a stream of its own (`agent-attrs:<id>`). Adding
  attributes never changes the run.
- `rng`, its own random stream for decisions.

`granted` counts how often each agent's proposal won.

## Recording and replay

```ts
const log = emptyLog();
new Fleet(sim, { ..., policy: recordPolicy(myPolicy, log) });
sim.run(8 * 3600);
writeFileSync('decisions.json', JSON.stringify(log));
```

Each record holds:

- the time;
- the equipment and the decision point;
- the answer;
- a digest of what the policy was shown (`observationDigest`). Equipment and
  loads appear in the digest by id; everything else is compared by value.

`replayPolicy(log, shape)` answers from the recording. `shape` is a list of
decision names (`['assign', 'dropoff']`) or a policy of the recorded kind; a
name that isn't a decision (`'asign'`) is an error with the likely one, since
it would replay nothing. If the replayed run asks
anything else (a different time, decision or situation), it throws a
`DivergenceError` that names the decision. A run that asks *fewer*
questions than the recording holds is caught at the end of the run: when
`sim.run()` returns, the replay warns (`sim.warn`) if it left recorded
decisions unused, either ones from before the time reached (the run skipped
them) or the rest of the recording (the run stopped early). It warns once per
cursor. To make it an error instead, give the replay a cursor and call
`finish()` afterwards:

```ts
const cursor = new ReplayCursor(log);
new Fleet(sim, { ..., policy: replayPolicy(log, ['assign', 'dropoff'], cursor) });
sim.run(8 * 3600);  // warns "Replay stopped early: the run ended at t=... with 45 of 95 ..." if it did
cursor.finish();    // throws "Replay stopped early: 45 of 95 recorded decisions replayed; ..."
```

If you replay only part of a recording on purpose, or run in pieces and
check with `finish()` at the end, create the cursor with
`new ReplayCursor(log, { warnAtEnd: false })`. The check listens to the
simulation's `end` event, `sim.on('end', ({ time }) => ...)`, sent each time
`sim.run()` returns (not by `advanceTo`, which views call in small pieces).

Two uses:

- Rerun a model that used a language model or another slow decider, without calling it again.
- Prove that a model change made no difference to the decisions.

## Outside deciders

A simulation step can't wait for a network call. A `DecisionDriver` gets around
this:

1. A decision says "not now" and is listed as pending.
2. The run pauses at the end of the step.
3. The answer is applied when the equipment asks again on the next step.

The same answers to the same questions always give the same run.

```ts
const driver = new DecisionDriver(sim);
new Fleet(sim, { ..., policy: driver.fleet() });

await runDecisions(driver, async (req) => {
  // req.view is plain JSON: send it to a person, a model, another process.
  return { pickup: req.view.pickups[0].id, vehicle: req.view.vehicles[0].index };
}, 3600);
```

The driver can take over three decisions, all of which the equipment asks again
until they are answered:

| Decision | Answer |
|---|---|
| Fleet `assign` | `{ pickup, vehicle }` |
| Crew `chooseTask` | an index into `waiting` |
| Order release `station` | a station id |

Answer `null` for "not now", or `undefined` to use the built-in rule this time.
A malformed answer (the wrong type, or a pickup, vehicle, task or station that
is not in the view) throws at once, naming the decision id and point. If an
answer was valid but no longer fits by the time it is applied, for example
because another vehicle took the load, the decision is simply asked again.

A decision with nothing to choose (no free vehicle can reach any pickup, no
task waiting, no station with room) is never asked: the built-in rule handles
it, which with nothing to choose does nothing. `driver.skipped` counts these, and
they cost no model calls. A misspelt option (`reaskAftr`) is an error, as it is
for `languageModelDecider` (`maxCals` would otherwise mean no call budget).

**Waiting costs calls.** A "not now" (`null`) answer is asked again on the
next step, so a decider that keeps waiting is asked every step: a language
model that answered `{"wait": true}` to everything made 6,934 calls in 600
simulated seconds. Give the driver a re-ask interval:

```ts
const driver = new DecisionDriver(sim, { reaskAfter: 30 }); // seconds of simulated time
```

After a `null` answer, the same decision (the same fleet, crew person or
release) is not asked again for `reaskAfter` seconds; the equipment is told
"not now" meanwhile. That caps it at 3600 / `reaskAfter` asks per simulated
hour while waiting. For language models, 10 to 60 s suits most sites; the
default, 0, keeps the old behaviour of asking every step. Answers other than
`null` are unaffected.

Driving a decision through the driver delays it by one step compared with
answering inside the step. Agents in the same run that are not driven are
unaffected.

## Language models

```ts
const llm = languageModelDecider({
  model: { name: 'provider/model-2026-06', complete: (prompt) => callYourProvider(prompt) },
  maxCallsPerSimHour: 120,
  instructions: 'Keep the oldest orders moving; avoid sending the same forklift twice in a row.',
});
await runDecisions(driver, llm.decide, 8 * 3600);
writeFileSync('llm-cache.json', JSON.stringify(llm.cache));
```

- **No SDK dependency.** You pass in a `complete(prompt)` function, so any
  provider works and no keys pass through openflow3d.
- **Cached by model and prompt.** A decision whose prompt is exactly the same
  as an earlier one (same time, same numbers) reuses that completion, and
  identical prompts asked at once share one call. The model name is part of
  the key, so a new model version never reuses old answers. Prompts carry the
  time and waiting times, so in a running simulation exact repeats are rare.
  To share more, round the time with `timeBucket` (seconds), or give a
  `shareKey(req)` that returns the same string for situations you consider the
  same (for example the pickup ids in order of waiting time). A shared answer
  is still checked against each decision's own choices.
- **Provider errors** (a thrown error or rejected promise from `complete`) are
  retried `retries` times (default 0), then the decision falls back to the
  built-in rule; `stats.errors` counts them. Errors are never cached.
- **Exact replay.** Pass a saved `cache` with `offline: true` and the run
  repeats exactly, with no model calls. That includes decisions that fell
  back to the built-in rule: when a call fails or is over budget, the
  cache counts it under `<key>:fallbacks`, so a key that is shared
  (`shareKey`, `timeBucket`) and answered only later falls back at the same
  decisions on replay, not with the later answer. Every cache entry must be
  a completion (a string), and a `:fallbacks` entry a whole number (as a
  string); anything else is an error naming the key. Without `offline`, a
  saved cache is reused as answers only: its fallback counts are dropped,
  and `llm.cache` counts this run's own, so replaying it offline repeats
  this run exactly. The cache you pass in is never changed; `llm.cache` is a
  copy.
- **Budgets.** Use `maxCalls` and `maxCallsPerSimHour`. Retries count as
  calls, and none is made past either limit. Over budget, decisions
  use the built-in rule. If the model often answers "wait", also create the
  driver with `reaskAfter` (for example 30 s; see above), or every waiting
  decision costs a call per step.
- **Reading the reply.** The answer is the first JSON object in the reply
  that is a valid choice. Prose, code fences and other objects around it
  (an echoed schema, `{"reason": …}`) are skipped. Reading takes time in
  proportion to the reply's length, so a runaway reply (thousands of `{`)
  can't stall a run.
- **Unusable answers** (no such object) also fall back to
  the built-in rule. `stats` counts calls, cache hits, fallbacks, invalid
  answers and provider errors; `callsPerSimHour()` gives the call rate.

Language models are slow and costly next to a rule. They suit sparse,
high-value decisions (which order to release, which task a supervisor takes
next) rather than every vehicle move. Use agents with rule policies for the
volume, and give a few agents a model.

## Seeing agents in the 3D view

`FlowView.setMarkers(fn)` pins text labels to points in the scene. It calls
`fn` every frame (`null` removes the labels). Anything but a function or null
is a `TypeError`, and so is an `fn` that returns something other than a list,
or a marker without a finite `at: { x, y, z }`, without text, or with a `color`
that isn't a whole number from 0 to 0xffffff. The error names the marker and
the field. When the first call of a new `fn` fails, the labels shown before
stay. When a later call fails, playback pauses and the error is thrown.
`openflow3d/ai` makes the usual ones:

```ts
// Pass the equipment (the Fleet and Crew objects), not their agent policies.
const fleet = new Fleet(sim, { id: 'forklifts', kind: 'forklift', vehicles: 6, waypoints, lanes, policy: recordPolicy(forklifts, log) });
const crew = new Crew(sim, { id: 'pickers', home, size: 4, policy: crewAgents() });
view.setMarkers(combineMarkers(
  agentMarkers([fleet, crew]),             // "forklifts/2 · toPickup · load 118"
  decisionMarkers(fleet, log),             // "→ dock3 (4 s ago)": the latest recorded assign per vehicle
  nearMissMarkers(safety, { within: 60 }), // "near miss 0.62 m · pickers/1 / forklifts/2"
));
```
