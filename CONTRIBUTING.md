# Contributing

Thank you for helping. Issues and pull requests are welcome.

## Set-up

```sh
npm ci
npm run check      # type check, build (bundle budgets), tests, API check, doc examples
npm run demo       # build the example pages into site/
npm run docs       # build the docs site into site/docs/
npx serve site     # or any static server
```

Node 20.16 or newer (`nodeWorker` and `serveRuns` use `process.getBuiltinModule`, new in 20.16); CI tests 22 and 24.

Some tests run the built library (`dist/`, the CLI, the worker script). `npm run check` builds first; a plain `npm test` skips those tests, with a warning, when `dist/` is missing or older than `src/`.

## Ground rules

- **Tests come with the change.**
  - New functionality needs tests in `test/` (vitest) that exercise it; a bug fix needs a test that fails without the fix.
  - Run `npm run check` before opening a pull request; CI runs the whole suite on Node 22 and 24 for every pull request, and a pull request is merged only when it passes.

- **Determinism first.**
  - The same scenario and seed must give the same run, in any environment.
  - Use `sim.rng`. Never call `Math.random()` or `Date.now()` in the engine.
  - Iterate in insertion order.
  - Add a test that runs your change twice and compares.
- **Core has no DOM and no three.js.** `src/core` and `src/scenario` run headless in Node and in workers.
- **Bundle budgets.** The standalone bundles have gzip budgets (`scripts/build-standalone.mjs`), and CI fails if one is exceeded.
- **The public API is reviewed.** If you change an export, run `npm run api -- --write`, then add the change to `CHANGELOG.md` (see [docs/api.md](docs/api.md)).
- **Accessibility.**
  - New controls need an accessible name and keyboard access.
  - New visible text goes in `Strings` (`src/three/strings.ts`).
- **Sources for figures.** Default timings and rates in examples must be generic or cite a public source. Don't put customer or vendor-confidential data in examples.

## Adding equipment

See "Writing your own" in [docs/equipment.md](docs/equipment.md).

A built-in type also needs:
- a spec in `src/scenario/spec.ts`;
- validation in `validate.ts`;
- a schema in `schema.ts`;
- a builder in `build.ts`;
- a renderer in `src/three`;
- tests, and an entry in `docs/equipment.md`.

## Pull requests

- Keep them focused.
- Include the tests for the change (see "Tests come with the change" above).
- Describe what changed and how you checked it, with a screenshot for anything visual.
- CI must pass.

By contributing, you agree that your contribution is licensed under the Apache License 2.0.
