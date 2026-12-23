# Studio and batch runs

**Experimental (v1.x):** the commands, their options and their output files may change in a minor release, with a CHANGELOG note.

Two commands for working with scenario files on your own machine or a server:

| Command | What it does |
|---|---|
| `openflow3d studio [folder]` | A local web app over one folder: the layout editor, runs, the 3D view, replications and comparisons together, saving back to the files |
| `openflow3d batch <jobs.json>` | Runs a list of jobs (scenarios over seeds) in parallel and writes the results as JSON and CSV; made to run in a container too |

Both use the built library (`npm run build` in a clone) and nothing beyond the Node standard library.

## The studio

```sh
npx -p openflow3d@latest openflow3d studio my-plant/
# openflow3d studio: /home/me/my-plant
# Open http://127.0.0.1:53817/#token=Vb2…
```

Open the printed address in a browser. Ctrl+C stops the studio.

| Option | Default | What it sets |
|---|---|---|
| `[folder]` | the current folder | The folder whose files the studio lists, opens and saves |
| `--port n` | a free port | The port to listen on |
| `--host address` | `127.0.0.1` | The address to listen on. Anything other than a loopback address is shown as a warning: anyone who can reach it and has the address with its token can use the studio |
| `--parallel n` | the CPUs less one, from 1 to 8 | Worker threads for runs |

### What it shows

- **Files.** Every scenario (a JSON file with `nodes`) and operations file (`"operations": 1`, see [operations](operations.md)) in the folder and its subfolders (three deep), up to 500 files. Other JSON files, hidden folders and `node_modules` are left out. `plant-operations.json` beside `plant.json` is taken as its operations file; the **Run with** list changes that.
- **Editor.** A scenario opens in the [layout editor](editor.md) (`openflow3d-editor.js`, loaded when the first scenario opens). An operations file opens as text.
- **Save** (or Ctrl+S / Cmd+S) writes the file back. The old version is kept beside it as `<file>.bak` (one backup: the version before the last save). The new file is written next to the old and renamed over it, so a crash leaves one or the other, never half a file. A scenario with problems is still saved, and the problems are listed, so work in progress is not lost.
- **Run.** The scenario as it is in the editor, saved or not, with the operations file chosen: its KPIs, the sanity checks of `openflow3d check`, whether every load is accounted for, and a Gantt chart of what each resource did (busy, blocked, travel, starved, off shift, idle, down) in the colours of [`<GanttChart>`](gantt.md), with each resource's shares in a table. The seed and duration fields override the scenario's.
- **3D view.** The page `openflow3d build` makes, in a frame: play, seek, speed, views, and the heat maps (conveyor congestion and equipment utilisation; with an operations file, the floor colours for traffic, waiting and picks, and everyone's task). The frame is sandboxed: its script runs in an origin of its own.
- **Replications.** The scenario over a list of seeds (`1-10`, `5`, `1,4,9`; up to 200), with a warm-up: each KPI's mean and 95% interval, and every run.
- **Compare.** The scenario against another one in the folder, over the same seeds, paired by seed: the difference and its 95% interval, with `*` where the interval excludes 0. The same figures as `openflow3d compare --seeds`.

Runs, replications and comparisons go to a pool of worker threads, so a long one never holds up the page, and several run at once. A run is stopped after 10 minutes.

### Safety

The studio reads and writes files, so it guards them:

- It listens on 127.0.0.1 unless `--host` says otherwise.
- Each session has a random token (256 bits). The printed address carries it in its `#fragment`, which a browser never sends to a server; the page keeps it for that tab and sends it in a header (`x-studio-token`) with every call. A call without it is refused (401). Another site's page in the same browser can't read it.
- A request with another site's `Origin`, a cross-site `Sec-Fetch-Site`, or a `Host` that is not the studio's own (a DNS rebinding attack) is refused. Writes must be sent as `application/json`, which a plain form on another site cannot do.
- Paths stay in the folder: only names relative to it with forward slashes, ending in `.json`; no `.` or `..` parts; no folder on the way that is a link out of it; no file that is a link out of it. Saving never writes through a link. The page's own scripts are the only other files served.
- Limits: 8 MiB a request and a file, 500 files listed, 200 seeds and 8 variants a call, 2,000 runs waiting at once, 8 open 3D views for 30 minutes each.
- Every page has a strict Content-Security-Policy: scripts only from the studio (the 3D view: only its own inline script, by hash), connections only to the studio, no other network.

For anything shared by several people, put a proper server in front of it; the studio is meant for one person on their own machine.

### Its calls

The page uses these, each with the `x-studio-token` header. They are listed for scripts on the same machine; they may change.

| Call | Body or query | Answer |
|---|---|---|
| `GET /api/files` | | `{ folder, files: [{ path, kind, size, name?, operations? }], more }` |
| `GET /api/file?path=a.json` | | `{ path, kind, text }` |
| `PUT /api/file` | `{ path, text }` | `{ saved, kind, backup, issues }` |
| `POST /api/run` | `{ scenario \| path, operations \| operationsPath, seed?, duration? }` | `{ ok, kpis, checks, conservation, counters, states }` or `{ ok: false, issues }` |
| `POST /api/replicate` | `{ scenario \| path, …, seeds, duration?, warmup? }` | `{ seeds, runs, summary }` |
| `POST /api/compare` | `{ variants: [{ name, scenario \| path, … }], seeds, duration?, warmup? }` | `{ baseline, seeds, results: [{ name, differences }] }` |
| `POST /api/view` | `{ scenario \| path, … }` | `{ url }`: the 3D view page, for a frame |

## Batch runs

`openflow3d batch` runs a list of jobs and writes their results to a folder:

```sh
openflow3d batch examples/batch/jobs.json -o results --parallel 4
```

A jobs file names each job's scenario (and operations file), relative to the jobs file:

```json
{
  "description": "Three stations against five",
  "jobs": [
    { "name": "three-stations", "scenario": "../scenarios/goods-to-person.json", "seeds": "1-10", "duration": 1800 },
    { "name": "five-stations", "scenario": "../scenarios/goods-to-person-5-stations.json", "seeds": "1-10", "duration": 1800, "baseline": "three-stations" },
    { "name": "truck-yard", "scenario": "../operations/truck-yard.json", "operations": "../operations/truck-yard-operations.json", "seeds": [1, 2, 3] }
  ]
}
```

| Field | Default | Meaning |
|---|---|---|
| `name` | (required) | Names the job in the results: letters, digits, `.`, `-`, `_` |
| `scenario` | (required) | The scenario file |
| `operations` | none | Its operations file |
| `seeds` | the scenario's seed | `"1-10"`, `"5"` (1 to 5), `"1,4,9"` or `[1, 4, 9]`; up to 1,000 |
| `duration` | the scenario's, else 3600 | Seconds to run |
| `warmup` | 0 | Seconds at the start that the KPIs don't count |
| `streams` | the scenario's | `"separate"` or `"shared"` random streams |
| `baseline` | none | Another job with the same seeds: the paired differences from it |

Every problem in the file (an unknown key, a missing file, two jobs with one name, a baseline with other seeds) is reported, naming the job and field, before anything runs.

Each run is one scenario with one seed, the same run as `openflow3d run --seed`; they are shared out over `--parallel` worker threads (default: the CPUs less one, at most 8) and put back in job and seed order, so the files are the same whatever `--parallel` is. The summaries are those of `openflow3d compare --seeds` and [`replicateScenario`](statistics.md), and the differences those of `pairedComparison`.

It writes into the `-o` folder (default: `results` beside the jobs file):

| File | Holds |
|---|---|
| `results.json` | Everything: per job, its settings, every run's KPIs by seed, each KPI's summary, and the differences from its baseline |
| `runs.csv` | `job,seed,kpi,value`, a row per run and KPI |
| `summary.csv` | `job,kpi,n,mean,sd,half_width_95,low,high` |
| `differences.csv` | `job,baseline,kpi,baseline_mean,job_mean,difference,half_width_95,relative,significant` (only when a job has a baseline) |

`--json` prints `results.json` too. A run that fails (an invalid scenario) stops the batch with the job and seed named.

The summary in code, for one job, is what `replicateScenario` gives:

```ts run
import { replicateScenario } from 'openflow3d';

const line = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: { exp: 10 } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 20 }] }, exits: ['pick'] },
    { type: 'station', id: 'pick', position: [21, 0.8, 0], processTime: { uniform: [6, 10] }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Totes / h', rate: 'out.consumed' }],
};
// The job { "name": "line", "scenario": "line.json", "seeds": "1-3", "duration": 3600 } gives this mean and half-width.
const r = replicateScenario(line, { seeds: [1, 2, 3], duration: 3600 });
console.log(`${r.kpis[0]}: ${r.summary[0]!.mean.toFixed(1)} ± ${r.summary[0]!.half.toFixed(1)}`);
```

## In a container

The repository's `Dockerfile` builds an image with the command line in it, for batch runs on a server or in a pipeline:

```sh
docker build -t openflow3d .
mkdir -p work && cp my-plant.json jobs.json work/
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/work:/work" openflow3d batch /work/jobs.json -o /work/results --parallel 4
```

- It builds the library from the checkout, packs it as npm would publish it, and installs only that package with `npm ci --omit=dev` in a `node:24-slim` image, pinned by digest (Dependabot proposes each new digest).
- It runs as the image's unprivileged `node` user, in `/work`. `--user "$(id -u):$(id -g)"` makes the result files yours on the host.
- No secrets go in it: it needs none, and `.dockerignore` keeps `.env`, `.npmrc`, keys, `.git`, `node_modules` and `dist` out of the build.
- Any other command works the same way: `docker run --rm -v "$PWD/work:/work" openflow3d compare /work/a.json /work/b.json --seeds 1-20`.
- The image installs no optional peer dependency, so commands that need one fail in it: `usd` (three.js), `import-ifc` (web-ifc), and `opcua-browse` and `live-bridge --opcua` (node-opcua). For those, build an image of your own on this one that installs the package in `/opt/openflow3d`.

The studio is not meant for a container: it listens on 127.0.0.1 and checks the `Host` its browser sends.
