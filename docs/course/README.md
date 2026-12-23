# Training course

Ten short lessons, from a first scenario to the assistant tools, built on the
[scenario cookbook](../cookbook/README.md). Each lesson has a goal, a little
code to run, an exercise, and its answer with a way to check it. Allow 10–15
minutes a lesson. At the end, the [certification quiz](quiz.md) checks what you
have learnt.

| # | Lesson | You learn to |
|---|---|---|
| 1 | [A first scenario](01-first-scenario.md) | Run a scenario file and read its KPIs and counters |
| 2 | [Validation and checks](02-validate-and-check.md) | Catch a broken scenario before running it, and check a run before trusting it |
| 3 | [Seeds and replications](03-seeds-and-replications.md) | Report a figure with its confidence interval |
| 4 | [Comparing designs](04-comparing-designs.md) | Compare two designs fairly, and tell a real difference from luck |
| 5 | [Sizing a line](05-sizing.md) | Answer "how many stations?" from two figures |
| 6 | [Proofs](06-proofs.md) | Hand over figures with their evidence, and check someone else's |
| 7 | [The 3D view](07-3d-view.md) | Put a scenario in a page, and read what its colours and labels mean |
| 8 | [Operations](08-operations.md) | Run a day of booked trucks, and see what a late one changes |
| 9 | [Live data](09-live-data.md) | Show vehicles and equipment as they really are |
| 10 | [The assistant tools](10-assistant-tools.md) | Let an assistant run the tools, with a person accepting changes |

## Before you start

You need Node 20 or later and a clone of the repository, because the lessons
read the cookbook's files from `docs/cookbook/`:

```sh
git clone https://github.com/davidscotttufts/openflow3d && cd openflow3d
npm install && npm run build
npx openflow3d run docs/cookbook/spur-station.json
```

Paste a lesson's blocks, in order, into one `.mts` file at the repository's
root and run it with `npx tsx lesson.mts`: inside the repository,
`'openflow3d'` resolves to the build in `dist/`. `npm run check:docs` runs every lesson's
code, answers included, so what the lessons print is what the library does.
All the data is invented.

New to the library? The [5-minute tutorial](../tutorial.md) builds a line in
code first; the course works mostly with scenario files.
