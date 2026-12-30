# AI assistants (MCP)

openflow3d ships an [MCP](https://modelcontextprotocol.io) server, so an AI
assistant (Claude Code, Claude Desktop, Copilot, Cursor and others) can write,
check, run and size scenarios for you:

Every tool below is in openflow3d 1.8.1, on npm (`openflow3d@latest`). The seven that rc.8 did not have (`energy_report`,
`delay_impact`, `compose_scenario`, `merge_scenarios`, `capacity_curve`,
`camera_coverage` and `stock_scan`) came in rc.9; `tracks_summary` and
`area_status` came in 1.1.0:

```sh
claude mcp add openflow3d -- npx -y -p openflow3d@latest openflow3d-mcp
```

For other clients, the command is `npx -y -p openflow3d@latest openflow3d-mcp`
(stdio transport). From a clone of GitHub `main` (`npm ci && npm run build`), it
is `node /path/to/openflow3d/bin/openflow3d-mcp.mjs`; changes since 1.8.1 are under
"Unreleased" in the [CHANGELOG](../CHANGELOG.md).

| Tool | What it does |
|---|---|
| `scenario_schema` | The scenario JSON Schema, to write scenarios from. Since rc.9, every property has a description with its unit and default (seconds, metres, m/s, degrees from +x toward +z) |
| `validate_scenario` | Problems with exact JSON paths and "did you mean" hints |
| `run_scenario` | KPIs, every counter, and the busiest parts, measured after an optional warm-up |
| `compare_scenarios` | Variants on the same seed and duration (the call's, else the first variant's), with % changes against the first. The result gives the `seed`, `duration`, `warmup` and `streams` used (`streams` by variant name when they differ), and `warnings` names each variant whose own `seed` or `duration` was not used |
| `capacity_sweep` | Throughput at a range of demand rates and seeds: the knee, the capacity and the binding resource. Throughput is a counter of finished work (`orders.completed` by default); a counter of what arrives, such as `orders.created`, follows demand whether or not the system keeps up, so the result then carries a `warning` |
| `check_scenario` | Sanity checks on a run: loads conserved, Little's law, no growing backlog (loads in the system, open orders, waiting crew tasks, trucks in the yard), no dropped arrivals, utilisation and KPIs in range (and some defined), every load destination reachable (also on single-exit tracks), a time step fine for the process times and speeds, no overloaded or unused station, fed stations at their track's end and output tracks starting at their station, aisle or dock, every sink reached (except a sink fed only by a sorter's reject chute, which stays empty when nothing is rejected), no station that removes the loads it finishes for want of an output, and no fleet whose vehicles keep waiting for lanes held by others (at least 0.4 waits per move). Beside its `checks` it returns `kpis`, the run's KPIs in the same shape as `run_scenario`'s (each name with its value, rounded) and over the whole run from time 0, as `run_scenario` gives them with no `warmup`, so an assistant can quote them without running the scenario again |
| `explain_bottleneck` | What limits throughput: utilisation, shifting-bottleneck shares, and the next constraint, in a sentence. A station with several servers counts by the share of its capacity in use, not by "any server busy", so an 8-server station a third used is not named over a full single server. `keepingUp` is false when a backlog grows or arrivals are dropped (the same checks as `check_scenario`), or more than 10 orders are open at the end and more are open than were completed; then it never says throughput is set by demand, and points to release rules, WIP caps or blocking instead |
| `kpi_series` | KPIs and loads in the system over time, one row per interval (`every` seconds, at least the duration / 500, so at most 500 rows, and at most the duration; an `every` outside that is an error naming the bound). The last row is always the end of the run, also when `every` does not divide the duration |
| `diff_scenarios` | What changed between two valid scenarios, as JSON paths (nodes, demand and failures matched by id; a change of their order, which can change results, is reported with `order: true`) |
| `sweep_parameters` | Scenario variants from decision variables, all over the same seeds, with confidence intervals (a candidate for an `int` variable must be a whole number: 1.5 is an error, not rounded) |
| `optimize` | CMA-ES search over decision variables for the best KPI, optionally with a cost per unit. `evaluated` is the number of distinct candidates run (each over every seed); `generations` counts the search's rounds, including rounds that proposed only candidates already run (it stops after 30 of those in a row), so with integer variables it is often far above `evaluated` |
| `show_scenario` | The scenario as interactive 3D in the chat (hosts with MCP Apps), and a link that opens it with the engine in any browser |
| `list_policies` | The named decision policies a scenario can use |
| `list_scenarios` | The valid scenario `.json` files under the server's working folder, as paths for the other tools (read-only, capped) |
| `agent_step` | Make fleet, crew or order-release decisions one at a time, with no server state: the run is replayed from the seed and your earlier choices |
| `build_scene_page` | Write the scenario as one self-contained page running the engine, under `scenes/` in the working folder, and return its path (for hosts without MCP Apps, or a page to keep). Give `proof` (from `prove_scenario` or `size_line`) to show it as the page's evidence: it is checked against the scenario first, as `openflow3d build --proof` does |
| `prove_scenario` | The evidence for a scenario's figures as one deterministic document: scenario digest, a reference run anyone can repeat, every sanity check on every seed, each KPI with its 95% interval, and checks against figures worked out from the scenario alone (see [proof.md](proof.md)) |
| `list_equipment` | OpenEBF equipment records in a library (default: the generic library of planning estimates), by class, in summary or in full (see [equipment-records.md](equipment-records.md)) |
| `apply_equipment` | Set scenario nodes from equipment records and return the new scenario, with the records noted for `prove_scenario` and pages |
| `size_line` | How many stations a line needs for a demand and a process time, with the scenario, its proof and the answer in plain sentences (see [sizing.md](sizing.md)) |
| `energy_report` | The electricity a run uses and its CO₂: kWh by kind and by equipment, per load and per order line, a power curve with its peak, the share used while nothing was done, kg CO₂ and cost from a grid carbon intensity and price (one figure or 24 by hour). Without `energy` figures it uses generic defaults and says which (`defaults`, `note`): assumptions to replace. Changes no result (see [energy.md](energy.md)) |
| `delay_impact` | What a late truck does, before it happens: the site as it is and with one booked truck `delay` seconds late (or coming at `arrives`), in pairs of runs with the same luck. A plain-language `summary`, each door's time with a truck at it and the trucks that waited, work waits by crew and fleet, orders that slip, every later departure with its chance of leaving late, which truck held up which, and the smallest change tried that brings the schedule back (see [operations.md](operations.md#a-truck-running-late)). Needs an operations file |
| `compose_scenario` | One ordinary scenario from a site file: fragments with named ports, placed (`at`, `rotate`) under their own id prefix and joined port to port (`site` inline, or `sitePath`, its fragment files read beside it). Errors name the problem: an unknown fragment or port, ports that don't meet, ids used twice, fragments in a loop (see [compose.md](compose.md)). Experimental |
| `merge_scenarios` | A three-way merge of two edits of one scenario (`base`, `ours`, `theirs`, each a scenario or `{ path }`), by id and field by field. Every conflict comes back with its path and the three values; without `prefer` a merge with conflicts has no `merged` scenario. `issues` is what the validator finds in the merged one (see [compose.md](compose.md)). Experimental |
| `capacity_curve` | The building's capacity curve for network planning: at each offered volume × staffing level (× shift pattern), over the seeds with 95% intervals, throughput, service level within `targetTime`, lead time (mean and 95th percentile), the busiest resource, paid labour hours and, with `costs` (inputs, said so in `note`), cost per unit; each level's knee and the envelope (the fewest people that keep up and meet service), as the facility capacity file (see [network.md](network.md)) |
| `camera_coverage` | What the site's cameras see, from a cameras file beside the scenario (`cameras` or `camerasPath`): the share of each zone's open floor seen once and twice, the largest blind spots, the floor each camera sees, which cameras see a piece of equipment (`equipment`), and whether every lift, shuttle, vehicle or node is seen by `atLeast` cameras (`group`). Sensitive cameras (security cameras by default) are left out unless the server is started with `OPENFLOW3D_MCP_SENSITIVE_CAMERAS=1`; `sensitiveLeftOut` says how many (see [cameras.md](cameras.md#coverage-blind-spots-and-who-sees-what)) |
| `tracks_summary` | What really happened on the floor, from a recorded tracks file (`recording` or `recordingPath`; [Tracks](tracks.md)): per tag and per kind, metres moved and minutes moving, still and unseen in a window (`from`, `to`), filtered by `kind` or `team`; the recording's gaps, impossible jumps and silent tags; and with an areas file (`areas` or `areasPath`), the tag-minutes and entries per area. |
| `area_status` | Each area's status from an areas file (`areas` or `areasPath`; [Areas](areas.md)) and the figure messages a feed sent (`messages`, at most 1000): the worst status per area and each figure's value, status, age and whether it is out of date, with refused messages counted by reason. `now` reports at a given time; `area` asks about one. |
| `stock_scan` | An inventory scan export (scanning robot, drone, RFID portal or handheld count; CSV or JSON text) against the book stock, place by place: counts of each status, location, item and unit accuracy, the places to look at most serious first, and the rows not used with their lines. The book is the simulated site's stock at `now`, or `book`, a warehouse system's export; `map` says the columns and the location pattern (see [stock-scan.md](stock-scan.md)) |

**How the site is run.** The tools that run a scenario, and each variant of
`compare_scenarios`, take an [operations file](operations.md) beside it, as
`operations` (the JSON) or `operationsPath`: booked trucks, people picking,
orders, shifts and charging. Its KPIs are reported with the scenario's, and the
provenance has its hash (`operationsHash`, or `operationsHashes` by variant).
In `sweep_parameters` and `optimize`, a variable's path that starts with
`operations.` is in that file. `scenario_schema` with `file: "operations"` gives
its schema.
Experimental, like the file format.

Runs are deterministic: the same scenario, seed and duration give the same
answer, so any figure the assistant quotes can be checked by running it again.
Every tool result carries `provenance`: the engine version (`engine`), the
tool, and a hash of each scenario it used: `scenarioHash` for tools that take
one scenario, `scenarioHashes` for `compare_scenarios` (by variant name) and
`diff_scenarios` (`before` and `after`) and `merge_scenarios` (`base`, `ours` and `theirs`); `compose_scenario` gives `siteHash`; `energy_report` given energy figures adds `energyHash`. The hash is of the scenario's content
with its keys sorted, so the order keys are written in doesn't change it (the
order of lists, such as `nodes`, does). A tool that runs the scenario also
puts in its provenance what the run used: `seed` (or `seeds`), `duration`,
`warmup` where it takes one, and `streams`, so two results of one scenario
with other settings can be told apart. The results give them too (`run_scenario`
and `check_scenario` call the duration `simulated`; `prove_scenario` has them
in its `settings`). `scenario_schema` and `list_policies`
use no scenario, so theirs has only the engine and the tool. `scenario_schema`'s result is the JSON Schema itself with `provenance` added at its top level (not a schema keyword: drop it before giving the schema to a validator that refuses unknown keywords). Results are always
JSON objects (`list_policies` lists them under `policies`).

**Sanity checks.** Studies of assistants that build simulations find that most
failures are silent: the model runs and gives wrong numbers. `check_scenario`
catches the common ones. It checks that loads are conserved, and that Little's
law holds as an exact identity over the run: the load-seconds spent in the
system must equal the time recorded for each load. It also warns when a
backlog keeps growing or when sources drop arrivals for lack of room. "Keeping
up" compares the middle and last thirds of the run for loads in the system,
open orders (each order release's `openOrders`: orders given to it and not yet
completed, waiting for release, released or being picked, which are not
loads; read from the releases, so no counter name can be mistaken for one), crew tasks waiting for a person and trucks
waiting in dock yards; any one growing is a warning. Both
make averages depend on run length. It catches modelling errors too: loads
sent where nothing leads (a failure naming the source, where its loads enter
and the destination, found from the layout graph before the run, so single-exit
tracks are covered too; and, during the run, `<track>.unreachable` when no exit
leads there), a time step that is coarse next to the process times or conveyor
speeds, a part busy all the time while work piles up, a station nothing
reaches, a station fed from the far end of a long track, settings that are
valid but probably wrong (`settings`, e.g. crew breaks given in minutes), and a
scenario with no KPIs. In code, use `staticChecks` from `openflow3d` (no run
needed) with `FlowMonitor` and `sanityChecks` from `openflow3d/ai`; on the
command line, `openflow3d check scenario.json` gives all of them (exits 1 on a
failure, and on a warning with `--strict`). `mmcReference(rate, service,
servers)` gives Erlang C figures to check a queue against (computed by the
Erlang B recurrence, so it stays finite for thousands of servers; `rate` must
be 0 or more, `service` greater than 0 and `servers` a whole number of at least
1, or it throws naming the argument). For layouts that are right from the start,
copy a pattern from the [scenario cookbook](cookbook/README.md).

**Warm-up.** `run_scenario`, `capacity_sweep`, `explain_bottleneck` and
`compare_scenarios` take `warmup` (seconds, within `duration`, default 0). The
run is the same; only the measurement changes: the scenario's KPIs, counter
rates and utilisation cover the time after the warm-up, exactly as
`replicateScenario` and `openflow3d compare --warmup` measure them (see
[statistics](statistics.md)). `counters` in `run_scenario` are totals since
time 0. The scenario's own `warmup` field is not used by any tool: it only sets
where a 3D view starts playing.

**Random streams.** `run_scenario`, `compare_scenarios`, `capacity_sweep`,
`explain_bottleneck`, `sweep_parameters` and `optimize` take
`streams`: `"separate"` puts demand and failures on their own random streams,
so variants that differ in structure still see the same arrivals; `"shared"`
uses one for everything. The default is the scenario's `streams` field, else
`"separate"`.

**Its own files.** Every `path` argument is relative to the server's working
folder (the directory it was started in, which `.mcp.json` or the client's
config sets). The server says so, with the folder, in its `instructions` and in
the `show_scenario` and `path` descriptions, and `list_scenarios` lists the
valid scenarios there (`{ folder, scenarios: [paths], skipped, truncated }`; give
`folder` for a subfolder). `skipped`, present when not 0, counts `.json` files
left out because they are over 4 MB or hold an invalid scenario.
`truncated` is true only when something was left out by the caps below: a
201st valid scenario, a 2001st `.json` file to look at, or a folder more than 8
levels down that holds a `.json` file or a folder (200 valid scenarios followed
only by other files is not truncated). Only paths are returned, never the files' content.
Folders starting with `.` and `node_modules` are skipped, links are not
followed, files over 4 MB are not read, and at most 200 paths are listed (2000
files looked at, 8 folder levels). So an assistant can show
`examples/scenarios/goods-to-person.json` without asking the user where the
files are.

**Arguments and files.** Every call's arguments are checked against the
tool's input schema, nested objects and list items included (required names,
types, enums, no unknown names; a `prove_scenario` reference without its
`source`, or with a key it does not take, is refused; `scenario`
and `path` together are an error, not one of them silently used) and
ranges (`duration` > 0, 0 ≤ `warmup` < duration, `agent_step` action indices
within the decision's choices, no repeated seeds or `capacity_sweep` rates); a bad call returns a tool
error naming each argument. Unknown names are refused inside arguments too: a
variant takes only `name`, `scenario` and `path` (and two variants may not
share a name), a variable only `name`, `path`, `type`, `min`, `max` and
`choices`, and each key of `costs` must name a numeric variable. A `__proto__` key anywhere in the arguments, and a
variable path or name using `__proto__`, `constructor` or `prototype`, is
refused, so no call can change the server's object prototypes. A `path`
argument reads only `.json` files under the server's working directory (after
resolving links: a link must lead to a `.json` file there) that hold a scenario (an object with `version` and a `nodes`
list); errors never quote the file, and `diff_scenarios` validates both sides
as scenarios, so no tool returns the content of any other file.

**Limits per call.** So that one call cannot tie up the server, each call is
capped, with a tool error that names the limit:

| Limit | Default | Environment variable |
|---|---|---|
| Simulated seconds per run (`duration`, `horizon`, or the scenario's `duration`) | 604800 (7 days); at most 2592000 (30 days, `SCENARIO_LIMITS.maxDuration`) | `OPENFLOW3D_MCP_MAX_DURATION` |
| Seeds (`seed`, each of `seeds`) | whole numbers 0 to 4294967295 (`SCENARIO_LIMITS.maxSeed`) | — |
| Seeds per call | 100 | `OPENFLOW3D_MCP_MAX_SEEDS` |
| Runs per call (rates or candidates × seeds; `optimize` `budget`) | 2000 | `OPENFLOW3D_MCP_MAX_RUNS` |
| Rates, candidates or variants per call | 200 | `OPENFLOW3D_MCP_MAX_POINTS` |
| `agent_step` actions | 100000 | `OPENFLOW3D_MCP_MAX_ACTIONS` |
| Wall-clock time per call: a call over it is stopped (its worker is terminated) and answered with an error | 600 s; at most 2147483 | `OPENFLOW3D_MCP_MAX_SECONDS` |
| Heap per worker thread: a call that needs more fails alone, the server carries on | 2048 MB | `OPENFLOW3D_MCP_MAX_MEMORY_MB` |
| Tasks working at once (task-mode calls) | 32 | `OPENFLOW3D_MCP_MAX_TASKS` |
| Plain tool calls waiting for a worker or running at once | 32 | `OPENFLOW3D_MCP_MAX_CALLS` |
| Size of one request (one JSON-RPC line, not counting its newline or a `\r` before it) | 32 MB | `OPENFLOW3D_MCP_MAX_REQUEST_MB` |
| Nesting depth of one request (a scenario needs about 10) | 64; at most 10000 | `OPENFLOW3D_MCP_MAX_DEPTH` |
| Pages `build_scene_page` writes in one session (one server process) | 20; at most 1000 | `OPENFLOW3D_MCP_MAX_PAGES` |

A scenario so slow to run that it would hold a worker for hours (a time step
of 0.0001 s over a week, say) cannot: the wall-clock limit stops it and the
error says what to look for. Rates and intervals that would make events
without end (a rate over 1,000,000 per hour, a zero interval) never get that
far: validation refuses them first. A request over the size or depth limit is
answered with `-32600 Invalid Request`, naming the limit; the size is measured
in bytes of UTF-8. A line over the size limit is counted, never held in memory,
so even a line of gigabytes with no newline gets that error and the server
carries on. Every limit must be a positive number, and the count limits
(seeds, runs, points, actions, tasks, calls, depth, pages) whole numbers, or the server
stops at start with a one-line message naming the variable.

**Long runs.** Tool calls run on a pool of worker threads, up to four, so a
sweep or an optimisation never blocks other calls. `scenario_schema` and
`list_policies` answer on the main thread. `validate_scenario`,
`diff_scenarios`, `show_scenario`, `list_scenarios`, `build_scene_page`,
`list_equipment`, `apply_equipment`, `compose_scenario` and `merge_scenarios` run on a worker of their own, so they
answer at once even when every other worker is busy, and a huge scenario never
blocks `ping` or a cancel. A worker that crashes (or runs out of its heap)
fails its call and is replaced. Some clients support the
MCP tasks extension. For those, long tools (`run_scenario`, `agent_step`,
`capacity_sweep`, `compare_scenarios`, `sweep_parameters`, `optimize`,
`explain_bottleneck`, `check_scenario`, `kpi_series`, `prove_scenario`,
`size_line`, `energy_report`, `delay_impact`, `stock_scan`) return a task straight away. Poll it with
`tasks/get`, list them with `tasks/list` and stop one with `tasks/cancel` (a
finished task cannot be cancelled: that is an error). At most
`OPENFLOW3D_MCP_MAX_TASKS` tasks work at once; one more is refused with an
error saying so. Plain calls (without tasks) are capped too: at most
`OPENFLOW3D_MCP_MAX_CALLS` (32) wait for a worker or run at once, and one more
gets the JSON-RPC error `-32000` ("Server busy", naming the limit) at once.
`scenario_schema` and `list_policies` are not counted. A finished task can be polled for an hour, then it expires;
the server keeps at most the 256 newest finished tasks. A tool error makes the task `failed`, with the
tool's result attached. When a client cancels a plain request
(`notifications/cancelled`), its run stops too. When the client closes stdin,
the server answers the requests it has already received, then exits (working
tasks, which nobody can poll any more, are stopped). If the client stops
reading (a closed pipe), the server stops its work and exits quietly instead of
crashing.

**3D in the chat.** `show_scenario` points at the `ui://openflow3d/player.html`
resource, an MCP Apps view. The view is one self-contained page with no
network access. It asks the host to start (`ui/initialize`), plays the scene
from the tool result (`ui/notifications/tool-result`) with play, speed, seek,
plan view and heat maps. A result that arrives before the host has answered
`ui/initialize` waits for it (only the newest is kept). A later result with a
different scene replaces the view (the old one is disposed); the same scene
again changes nothing, and an error result clears the view and says so. It asks for a height with
`ui/notifications/size-changed`, sized from its content: 3:5 of the frame's
width for the 3D view (320–720 px), or more if the panels over it reach
further down. It asks again when the width or the panels change. Its handshake is tested against a mock host
in jsdom (the 3D mount stubbed); real hosts are checked by hand:

| Host | Version | Date | Result |
|---|---|---|---|
| Claude Desktop | 19.56994.1 | 22 December 2026 | Passed all 12 checks: the view in the chat, the assistant didn't recreate it, play and pause, speed, seek, plan view, heat map, sizing and resizing, a new scene replacing the old, an error clearing the view, the browser link, no server errors |
| A second host | | | Not yet checked |

**What the assistant reads, and a link for every host.** The scene is in the
result's `structuredContent`, for the view. The text is a one-line summary, a
link, and one sentence chosen by what the client declared. If its `initialize`
(or a stateless request's `_meta` client capabilities) lists the
`io.modelcontextprotocol/ui` extension for `text/html;profile=mcp-app`, the
text says the user sees the view and asks the assistant not to recreate it.
Otherwise it says the user may not see a view and asks the assistant to give
them the link (or, for a local file that works offline, to call
`build_scene_page`), not to write an approximate 3D version. (An assistant in a host
whose view stayed empty did exactly that, from 10 KB of scenario JSON.)

The link opens the hosted viewer,
`https://davidscotttufts.github.io/openflow3d/view.html`, with the scenario in
the fragment: `#s1=<data>&v=<engine version>`, where `data` is the base64url
of the deflated JSON `{"t": title, "s": scenario}`. With an operations file it is
`#s2=…`, with `"o": operations` added: a viewer from before that format says so
instead of playing the scenario without its operations. The examples give links of
1.2 to 3.9 KB. The browser never sends the fragment to the site, so the
scenario stays between the chat and the user's browser, but anyone the link
is passed to can read the scenario. The viewer is the same engine and
controls as a built page (play, speed, seek, plan, walk and heat maps), with no
network access. It refuses, each with its own message: a fragment over 32,768
characters, data that unpacks to over 1 MiB, anything that is not this format
(a newer format such as `s3` is named as such), JSON with a `__proto__` key
(`constructor` and `prototype` are valid ids and round-trip), fields it does
not know, and a scenario
that `validateScenario` (with its limits) refuses. A valid scenario of a few
kilobytes can still ask for hours or gigabytes (a 30-day warm-up at dt 0.001,
200 aisles of 200 × 5000), so the viewer then checks the work it asks for,
estimated from the scenario before anything is built (`LINK_BUDGET` in
`src/standalone/budget.ts`): at most 1 million storage slots, 50,000 loads
at the start, 5,000 moving parts (vehicles, people, carriers, shuttles, lifts
and nodes), a warm-up of 1 million steps or 30 million entity-steps,
200,000 entity-steps per simulated second, and 200,000 arrivals an hour.
A scene over any of them is refused at once, with the measure, its cap, and
a pointer to `openflow3d build` or `build_scene_page`. The MCP Apps view
applies the same budget, `encodeSceneLink` refuses to make such a link (code
`over-budget`), and `openflow3d build` and `build_scene_page` make the page
anyway, with a warning. Every page warms up in slices of about 30 ms with a
progress line, so it paints and answers at once (seeking or playing stops the
warm-up), and a scene with many moving parts takes fewer steps per frame. A
link made by another engine version still plays, with a notice that its
figures may differ. A scenario too large for a link gets none (`link: null`
and `linkProblem`; over the work budget, also `overBudget: true`, and the
text no longer says the chat's view shows it), and the text points to
`build_scene_page` instead. The encoder and decoder are
one module (`src/standalone/link.ts`, `encodeSceneLink`, `decodeSceneLink`,
`sceneLink`), used by the server and the page alike.

**A page to open.** `build_scene_page` (`path` or `scenario`, `seed`, `title`,
`name`, `library`, `proof`) writes what `openflow3d build` makes: one self-contained HTML file
(about 1 MB) with the engine, the scenario and the controls, with no network
access, that works offline from the file. It goes to
`scenes/<name>.html` under the working folder; `name` is letters, digits, `-`
and `_` (up to 64), by default from the title plus a short hash of the
scenario, so variants don't overwrite each other. The result has the path, the
size and a `resource_link` to a `file://` URI (protocol 2025-06-18 and later),
which `resources/read` serves for pages written in the same session (while
the page is still a plain file in `scenes/`, not a link); the HTML
never goes into the assistant's context. The server's only write is fenced:
`scenes` must be a plain folder (not a link); an existing file is replaced
only if it is a plain file this tool wrote in this folder and nobody has
changed since (each page it writes carries its own mark,
`<meta name="openflow3d-mcp-page">`, with a token for the folder and a SHA-256
of the rest of the page), so a page from `openflow3d build`, a page edited by
hand or one copied in from another folder is never replaced; the page is written to a new
temporary file and renamed into place; and one session writes at most 20
pages (`OPENFLOW3D_MCP_MAX_PAGES`). See [SECURITY.md](../SECURITY.md).

**Protocol.** The server answers the stateless 2026-07-28 MCP spec
(`server/discover`, a protocol version with each request) and older clients
(`initialize`). Malformed messages get JSON-RPC errors (-32700 parse,
-32600 invalid request, -32602 invalid params, -32603 internal) and never stop
the server, a line of any size included (see the size limit above). `agent_step` keeps no state between calls: the seed and the
list of earlier choices rebuild the run exactly.
Ask, for example:

- "Write a scenario with a 12-level shuttle aisle feeding 4 pick stations, and tell me how many orders an hour it can do."
- "What happens to order cycle time if one of the lifts fails for 20 minutes?"
- "Which resource limits this layout, and what does adding a fifth station change?"
- "How many pick stations minimise cost if a station costs €40 an hour and each minute of order time costs €1?"

In your own code the same building blocks are `capacitySweep`,
`utilisationReport` / `markBusy` and `compareScenarios` (see
[Capacity sweeps](capacity.md)).

## Assistant benchmark

### Results

The final run, 22 December 2026, on `main` at 2e41da8 (the engine still
reports 1.0.0-rc.8; rc.9 was not yet tagged). Both models ran with adaptive
thinking at effort `medium`, up to 16,000 output tokens a turn, 3 tries per
task, up to 8 tool calls per attempt, graded on seeds 1, 2 and 3. An attempt is
**silent** when its scenario is valid and runs with no sanity check failing or
warning, yet misses an expectation: the numbers are wrong and nothing says so.
The other outcomes are defined in the table further down. Intervals are 95%
Wilson intervals, clustered by task.

`claude-sonnet-5-5`: 29 tasks × 3 tries = 87 attempts. The run stopped at
its $4.60 limit before the last task, so `palletizer` was not run, and these
rates cover 29 of the 30 tasks. Cost $4.43, of which $0.05 went on the one
`palletizer` attempt cut short.

| Outcome | Attempts | Rate (95% interval) |
|---|---|---|
| correct | 87 | 100.0% (88.3%–100.0%) |
| caught | 0 | 0.0% (0.0%–11.7%) |
| flagged | 0 | 0.0% (0.0%–11.7%) |
| **silent** | 0 | 0.0% (0.0%–11.7%) |

`claude-haiku-5-5`: 30 tasks × 3 tries = 90 attempts. Cost $0.52.

| Outcome | Attempts | Rate (95% interval) |
|---|---|---|
| correct | 88 | 97.8% (92.3%–99.4%) |
| caught | 0 | 0.0% (0.0%–11.4%) |
| flagged | 1 | 1.1% (0.2%–6.0%) |
| **silent** | 1 | 1.1% (0.2%–6.0%) |

Costs are estimates from the token counts at the prices the run recorded
($2 / $10 per million input / output tokens for Sonnet, $0.10 / $0.50 for
Haiku). The reports and the JSON files that recorded them, with every
attempt's submitted scenario and tool calls, are in
[`bench/agents/published/`](../bench/agents/published/), beside those of the
first run. Nothing in them was edited.

The two Haiku attempts that were not correct:

- `gtp-multi-line`, try 1, **flagged**: a real modelling mistake. The model put
  the three pick stations one after another on the loop, so every tote was
  worked at all three (578 totes released, 580, 576 and 573 worked at the
  three stations on seed 1). It completed 146 orders/h (band 170–225, about
  200 expected) and picked 292 lines/h (band 340–450). "keeping up" warned on
  every seed, and `explain_bottleneck` had told the model the run was not
  keeping up; it used its 8 tool calls and handed in anyway.
- `shared-crew`, try 1, **silent**: a fault of the benchmark, not of the
  model. The scenario is right: 45 s of work, 57.5 totes/h (band 52–68), each
  person 0.39 busy. The check "mean crew work per tote" (people's busy time
  over totes processed, 43–48 s) gave 49.1 s. Round 2 set that band on the
  belief that a person's busy time is station work only. It is not: walking
  to a task counts as busy. The reference's people wait where they finished,
  so they rarely walk, and it gives 45.2 s (sd 0.10 s for a mean of 3 seeds,
  45.1–45.6 s per seed over seeds 1–30). This scenario sets `returnHome: true`,
  which the prompt neither asks for nor rules out. Each tote that finds its
  person at home then adds the walk out: 8 m at 1.2 m/s, 6.7 s. It averages
  49.2 s over seeds 1–30 (sd 0.16 s for a mean of 3, 48.7–49.8 s per seed),
  and 45.3 s with `returnHome` removed. The published count keeps it as
  silent, since the task can't change after the run. The fix waits for the
  next round (TODO.md).

Round history. Each rerun repeated only the tasks the round before it changed,
so the counts are not rates and the rows are not comparable as rates.

| Run | Engine commit | Attempts per model | Sonnet silent | Haiku silent | Changed before it |
|---|---|---|---|---|---|
| First full run | ee6f956 | 90 (30 tasks) | 6 | 4 | — |
| Rerun 1 | with #270 | 30 (10 tasks) | 1 | 2 | Round 1 ([#270](https://github.com/davidscotttufts/openflow3d/pull/270)): ambiguous prompts fixed, one band corrected, station-output and fleet-traffic checks |
| Rerun 2 | 6c037d0 | 18 (6 tasks) | 0 | 1 | Round 2 ([#276](https://github.com/davidscotttufts/openflow3d/pull/276)): crew band, fleet-lockups check, run-time warnings returned to the model |
| Final run | 2e41da8 | 87 / 90 (29 / 30 tasks) | 0 | 1 | Round 3 ([#279](https://github.com/davidscotttufts/openflow3d/pull/279)): station-places check, spur hint, KPI and capacity text in the schema |

The first full run had Sonnet 74 correct, 3 caught, 7 flagged and 6 silent of
90 ($4.40), and Haiku 70, 3, 13 and 4 ($0.47). What each round changed, and
why, is under "Round 1 changes" to "Round 3 changes" below.

### How it works

How often does an assistant build the scenario it was asked for, and how
often does it build a wrong one that runs cleanly? `bench/agents` measures
both. It has 30 tasks, each a plain-language request such as "two pickers
at stations fed by a 20 m conveyor, totes arrive every 40 s on average, run
4 h". They cover conveyors, stations, crews, fleets, storage, sorters,
failures, demand profiles and docks. Each task has checks a correct scenario
must pass: node types and counts, the run length, and KPIs with ranges
worked out by hand. For example, throughput should be close to the arrival
rate when the system is under capacity, and utilisation close to λ/μ. The
working for each range is in a comment above the task in
`bench/agents/tasks.ts`.

The model gets five tools of the MCP server (`scenario_schema`,
`validate_scenario`, `run_scenario`, `check_scenario`,
`explain_bottleneck`). They are not copies: `bench/agents/tools.ts` calls the
server's own handlers in `bin/mcp-tools.mjs`, in the server's worker pool, so the names,
descriptions, argument checks and results are the server's. There are two
differences. Scenarios are given inline (the `path` argument is left out),
and runs are capped at 2 days. A call is stopped after 60 s of wall-clock
time (a run with a tiny `dt`, say) and the model gets an error saying so; it
never holds up the other attempts or the budget. The server's handlers run the built library,
so run `npm run build` before the benchmark. The model also gets
`submit_scenario` to hand in its answer and `give_up`. It may use up to 8
tool calls per attempt. The submitted scenario is then run on three fixed
seeds, whatever seed it sets, with its own `streams` setting, and each
attempt ends in one of four outcomes:

| Outcome | Meaning |
|---|---|
| `correct` | Valid, no sanity check fails, every expectation met. |
| `caught` | The problem showed: the scenario failed validation or threw, its three runs took over 120 s of wall-clock time to grade, its duration is over the 2 days the tools run (it is not run), a sanity check failed, or the model gave up. |
| `flagged` | Missed an expectation; nothing failed, but a sanity check warned (for example, arrivals turned away). Correct scenarios raise such warnings too, so this is counted apart from `caught`. |
| `silent` | Valid, ran clean (no sanity check failed or warned), but missed an expectation. The numbers are wrong and nothing says so. This is the dangerous case. |

The report gives each rate with a 95% Wilson interval, overall and by
category, and each task's outcomes try by try. Tries of one task are not
independent (a task is usually right every time or wrong every time), so the
intervals are clustered by task: they use an effective number of attempts,
not every attempt as if it were independent. It is never more than the
number of attempts. When every task has the same number of tries, it is
between the number of tasks and the number of attempts. When the
tries per task differ (a run stopped early by the budget), it can be fewer
than the number of tasks. With one try per task, it is the plain Wilson
interval. It also gives tokens and an estimated cost per task (labelled
nominal for the mock provider, whose token counts and price are made up), and the
provenance: engine version and commit, model id (and the model the API
reported answering), grading seeds, tries, tool cap and effort. It is
written as JSON and as a markdown summary to `bench/agents/results/`.

Run it against Claude with your own API key, read from the
`ANTHROPIC_API_KEY` environment variable only (the SDK is a dev dependency,
so run `npm install` first):

```sh
npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10
```

- The default model is `claude-sonnet-5-5` (`--model` for another), with
  adaptive thinking at `--effort medium`.
- If the API refuses a request for good (401: check `ANTHROPIC_API_KEY`;
  400 "credit balance is too low": add credits under Billing in the Claude
  Console; 403 or any other 4xx but 408, 409 and 429), the run stops at once
  and exits 1 with that hint on one line; it writes no results unless some
  attempts finished, and then marks them "Stopped early". Rate limits, 5xx
  and overloads are retried by the SDK.
- The run estimates cost from the token usage of each response. Before each
  request it reserves an estimate of the most that request could cost: the
  previous turn's token counts plus the new message at about 3.5 characters
  a token, all written to the cache, and the full output allowance. It is an
  estimate, not a bound, so spend can pass `--max-usd` (default 10) by a
  little.
- A request that doesn't fit waits while others are in flight. Attempts
  run at once (`--concurrency`) only while the money left covers the worst
  case of all of them: every turn each has left, at its latest request's
  estimate. Otherwise a new attempt waits for the others, so near the limit
  attempts run one at a time, and running them at once doesn't leave
  several half done where one at a time would have finished them.
- When a request doesn't fit and there is nothing to wait for, the run
  stops: no new attempt starts, and an attempt under way goes on while its
  requests fit. An attempt cut short is not graded, but its cost is counted:
  the reported cost is everything spent, and `summary.unfinished` lists the
  attempts cut short. If the run stops before any attempt finishes, it writes
  no results and exits with 1.
- Refusals are not retried on another model, so every answer comes from the
  model being measured.
- Other options: `--tasks <id>,<category>`, `--concurrency` (default 4),
  `--tool-cap`, `--price input,output[,cacheRead,cacheWrite]` (US$ per million
  tokens, with `--provider anthropic` only), and `--list` to print the tasks
  (those of `--tasks`, if given).
- An unknown option (`--maxusd` for `--max-usd`) or a `--tasks` entry that
  names no task or category is an error before any run, so a typo never
  runs with the default budget or drops a task.

`--provider mock` (the default) plays scripted answers with no network. The
test suite uses it to check that every task's reference scenario grades
`correct` and that wrong answers grade `caught`, `flagged` or `silent`. A
mock run says nothing about any model: published rates come from a real run,
with the JSON file that recorded it.

### Round 1 changes

The first real run had 10 attempts that ran clean but missed an
expectation (`silent`). A review of each one found that none was a model
getting the request plainly wrong with nothing to show for it: some prompts
could be read two ways, one band was wrong, and some real mistakes ran
without a warning. Round 1 changes the tasks only where the task was at
fault, keeps what each one tests, and adds warnings for the mistakes that
went unflagged. Every changed task still grades its reference correct and
still grades the mistake it targets as not correct (tests in
`test/agents-bench.test.ts`).

| Task | Change | Why |
|---|---|---|
| `mm1-time-in-system` | Grades time in system less the empty-belt transit (the sum of track length / speed from source to sink, 0.8 m/s where unset), 115–245 s around the M/M/1 W of 180 s. Checks that arrivals are Poisson at 60/h and service exponential with a mean of 45 s. | The prompt asks for "enough conveyor" and leaves its length and speed open, so 300 m of belt added 300 s and a correct queue missed the band. The band alone never reliably told M/D/1 (W = 112.5 s) from M/M/1: on the reference's layout it measures about 126 s. So the distributions are checked on the scenario. |
| `two-pickers` | Runs 4 h, not 1 h, and adds a ceiling of 500 s on time in system. | Over 1 h the reference's 77/h sat just over the floor of 76. A belt that ends at both stations, each tote bound for one of them, blocks at its head: about 810 s in the system against about 314 s for the reference, which a 4 h throughput alone no longer tells apart. |
| `three-packers` | The prompt says "three separate packing stations, one packer each, side by side off one infeed". | "Three identical stations share one infeed" also read as one station with capacity 3. |
| `shared-crew` | The prompt says finished totes go to one outbound point. | It never said where totes go, and throughput is counted at sinks. |
| `gtp-single-line`, `gtp-multi-line` | The prompts say "SKU popularity follows a Zipf distribution with exponent 0.8". | The reference uses 0.8 and the prompt named no exponent. At the default of 1 the top SKU's one tote can't go round a longer loop often enough, and the multi-line band holds only for 0.8. |
| `fleet-sizing` | Accepts 5 to 10 vehicles, not 5 to 9. | "No more than twice that": twice 5 is 10. |

Changes to what every user sees, not only the benchmark:

- Two new sanity checks (`check_scenario`, `sanityChecks`). **Station
  outputs** warns when a station with no `output` removes the loads it
  finishes, so they never reach a sink. **Fleet traffic** warns when a
  fleet's vehicles waited for a lane held by another vehicle at least 0.4
  times per move (and at least 50 times). The benchmark references and the
  bundled examples stay under 0.36; the coarse fleet layouts of the first run were
  at 0.46 to 1.2. Both only read the run, so no figure changes.
- The scenario schema says more. A fleet's vehicle reserves the whole lane to
  its next waypoint, so put waypoints every few metres on shared lanes and
  homes off the through lanes. A rate profile's points are joined by straight
  lines and the day wraps, so `[[0, 60], [12, 180]]` is a ramp, and two points
  at the same hour make a step.

`npx tsx bench/agents/regrade.ts <folder>` regrades saved scenarios (named
`<model>-<task id>-<try>.json`) under the current tasks and checks, with no
model calls. The first run's scenarios are in
`test/fixtures/agents-bench/round1`, with their outcomes then in
`outcomes.json` (`--was`).

### Round 2 changes

The second run (1.0.0-rc.8, Sonnet 5.5 and Haiku 5.5, 30 attempts each)
had 3 attempts that ran clean but missed an expectation. One was the
benchmark's fault: a busy floor too close to theory. Two were real mistakes
that the library saw but did not report. Round 2 fixes the band, reports
those mistakes, and adds help text to the schema for the two layout mistakes
behind most flagged attempts.

| Task | Change | Why |
|---|---|---|
| `shared-crew` | The per-person busy floor goes from 0.35 to 0.30. A new check, mean crew work per tote, is the people's busy time over the run divided by the totes processed at crew stations, and must be 43–48 s. | A person's busy share is station work only (walking is not counted), so it moves with the arrivals drawn: 120 in 2 h is Poisson, so the mean of 3 seeds has a 5.3% sd. Theory is 0.375, and 0.35 was 1.3 sd below it, so a correct scenario whose sources drew 111 arrivals missed it. 0.30 is 3.8 sd below. Work per tote is 45 s whatever the arrivals, so it catches 30 s or 60 s of work. At 60 s each person is 0.5 busy, which the busy band alone lets through. |

Correction from the final run: walking to a task does count as a person's busy
time, so the work-per-tote check also counted that walk. See "Results" above.
Since then (1.1) it takes the work from the simulation's task records, from
reaching the station to finishing, so walking isn't in it; regraded offline,
the final run's one silent Haiku attempt (a crew that walks home between
totes) is correct. The published rates stay as run until the next paid run.

Changes to what every user sees, not only the benchmark:

- A new sanity check, **fleet lockups**, warns when a fleet's vehicles locked
  up (`<fleet>.deadlocks` above 0: none got closer to its goal for
  `deadlockAfter` seconds). It names the usual cause, lanes used both ways, and
  the fix, a loop of one-way lanes. Locked-up vehicles count as busy and
  queue rather than wait once per move, so "fleet traffic" can stay quiet.
  Two loops of two-way lanes from the run locked up 3 times on one seed, and 6
  to 9 times on every seed. Made one-way, both grade correct. The check stays
  quiet on every benchmark reference (grading seeds 1–3) and on every bundled
  example and cookbook scenario (seed 1). It only reads the run.
- `run_scenario` and `check_scenario`, in the MCP server and the in-page
  assistant, now return the warnings a run raises (`sim.warnings`, such as a
  fleet that locked up), not only the build-time ones. `run_scenario` adds
  them to `warnings`. `check_scenario` adds one `run warning` entry per
  message. A model that built the locking-up loops never saw the
  warning before.
- The scenario schema says more. Where a track ends, a load waits for the exit
  its destination needs and holds up every load behind it, even when another
  exit is free. To share work between stations, give each station its own
  short spur. This text is in the track's `mergePolicy` description, the
  track's junction help, because a new `description` on `exits` would change a
  public signature. A fleet's lanes are two-way unless marked
  `[from, to, "one-way"]`. For vehicles that pass each other, use a loop of
  one-way lanes. The plain schema the models get stays under the
  40,000-character tool-result limit (39,755 characters).

Not changed: a "blocked divert" counter (time a track's head load waits for
a full exit while another exit could take it) would name head-of-line
blocking directly. It needs a new counter in the core track, which changes
every run's counters, so it waits until after 1.0. The runs it would name are
already flagged by "arrivals turned away" or the time-in-system ceiling.

The second run's attempts that were not correct are in
`test/fixtures/agents-bench/round2`, with their outcomes then in
`outcomes.json`.

### Round 3 changes

The third run (1.0.0-rc.8 at 6c037d0, the same two models) repeated the
six tasks rounds 1 and 2 changed, three tries each. Every attempt that was not
correct was a real mistake by the model, not a fault of the task, so no task,
prompt or band changes. `two-pickers` was checked again: two M/M/1 pickers at
90 totes an hour are each 0.75 busy and spend 240 s in the system, plus the
belt. The reference gives 0.726 (sd 0.028 for a mean of 3 seeds) and 286 s (sd
73 s) over seeds 1–30, well inside 0.63–0.87 and the 500 s ceiling. The
prompt says each picker has their own station.

| Attempt | What the model did | Outcome |
|---|---|---|
| `two-pickers` (both models, 3 attempts) | Both stations at the end of one 20 m track: a load waits there for its own station and holds up the rest, 800–1,000 s in the system. | flagged, by "arrivals turned away", which now names the track |
| `two-pickers` (smaller model, 1 attempt) | Each station given `capacity: 3`, taken for room to wait: six pickers, 0.51 busy. | silent before, flagged now by "station places" |
| `three-packers`, `single-forklift` (smaller model) | KPIs with both `count` and `rate`. | caught (invalid); the error now says to make one KPI for each |
| `amr-shuttle-run` (smaller model, 1 attempt) | Used its 8 tool calls and did not hand in. | caught |

Changes to what every user sees, not only the benchmark:

- A new sanity check, **station places**, warns when a station of more than
  one place (`capacity` above 1, no crew) has fewer than one load in work on
  average, and says that capacity is loads worked on at once, not room to
  wait. `check_scenario` names it. It only reads the run. It stays quiet on every benchmark reference
  (the capacity-2 `two-up-station` has 1.7 loads in work) and on every bundled
  example and cookbook scenario.
- "arrivals turned away" names any track whose end leads to two or more
  stations: a load there waits for its station and holds up those behind it,
  so give each station its own short spur. Its status is unchanged.
- The plain schema the models get describes a station's `capacity` and says a
  KPI gives exactly one of count, rate, mean, utilisation. The text is kept
  out of the exported type, so no public signature changes. It is 39,861
  characters, under the 40,000-character limit.
- `validateScenario` names the figures a KPI gives when it gives more than one:
  `(it has count and rate: make one KPI for each)`.

The benchmark's results JSON gives each attempt a `trail`: its tool calls in
order, a failed one marked `!`, with the start of each result, so an attempt
that never handed in can be read back. The third run's attempts that were not
correct and handed in a scenario are in `test/fixtures/agents-bench/round3`,
with their outcomes then in `outcomes.json`.

## In a page, with your own model

The same simulation tools also work inside a web page, as an assistant panel beside the 3D view or the layout editor, through a model call you supply (no SDK, no key in the library). Changes the model proposes wait for the user to accept them. See [assistant.md](assistant.md).

## From a backend

A host's backend (OpenFlow3D Studio's server, say) calls the same tools without the MCP server: `runSimulationTool(name, args, limits)` from `openflow3d/assistant` is a plain function, with no `node:fs` and no `worker_threads`. Scenarios go inline (`scenario`, never `path`). The four calls a backend makes:

| Call | How |
|---|---|
| validate | `runSimulationTool('validate_scenario', { scenario }, limits)`: `{ valid, issues? }`, each issue with its JSON path |
| check | `runSimulationTool('check_scenario', { scenario, duration? }, limits)`: `status` (`pass`, `warn`, `fail`) and the sanity checks of a run |
| run | `runSimulationTool('run_scenario', { scenario, duration?, warmup?, seed? }, limits)`: KPIs, counters and the busiest parts |
| show | Not a simulation tool: make a twin artifact `{ scenario, title?, view? }`, check it with `validateTwinArtifact` from `openflow3d/twin` ([twin.md](twin.md)), and store it for the host's viewer as type `community.openflow3d.canvas.twin3d` |

`explain_bottleneck`, `diff_scenarios` and `scenario_schema` are there too. A call over `limits.maxDuration` simulated seconds or `limits.maxRunMs` of wall-clock time throws a `ToolLimitError`; bad arguments throw an `Error` whose message names them.

**Provenance.** With `provenance: true` in the limits, each object result gets the `provenance` block the MCP server attaches (`ToolProvenance`): the engine version, the tool, the scenario's hash (`scenarioHash`; `scenarioHashes` for `diff_scenarios`), and the run's `seed`, `duration`, `warmup` and `streams`. Both build it with the same code, so the block is byte for byte the one the MCP server gives for the same call. Without the option, results are unchanged.

```ts run
import { runSimulationTool } from 'openflow3d/assistant';
import type { ScenarioSpec } from 'openflow3d';

// An invented line: cartons along a belt to a pack station.
const scenario: ScenarioSpec = {
  version: 1,
  name: 'Pack line',
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 120, load: { kind: 'carton', dest: 'pack' } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [8, 0.8, 0] }] }, speed: 1, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [8.6, 0.8, 0], processTime: 25, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Packed / h', rate: 'out.consumed' }],
};
const limits = { maxDuration: 14_400, maxRunMs: 10_000, provenance: true };

const valid = runSimulationTool('validate_scenario', { scenario }, limits) as { valid: boolean };
const run = runSimulationTool('run_scenario', { scenario, duration: 1800, warmup: 300 }, limits) as { kpis: Record<string, number>; provenance: Record<string, unknown> };
console.log(valid.valid, run.kpis, run.provenance);
// true { 'Packed / h': … } { engine: '…', tool: 'run_scenario', scenarioHash: '…', seed: 1, duration: 1800, warmup: 300, streams: 'separate' }
if (!valid.valid || run.provenance.tool !== 'run_scenario' || run.provenance.duration !== 1800) throw new Error('unexpected result');
```

**Off the event loop.** `runSimulationTool` runs in the calling thread, so a server should not call it on its event loop. In Node, run it in a worker thread with `workerToolRunner` (from `openflow3d/assistant`) and `nodeWorker` (from `openflow3d/worker`): the worker script is two lines, a call past its wall-clock limit ends the worker (the next call starts a new one), and `provenance` travels with the limits. One call at a time per runner: make one runner per concurrent request, or queue.

```js
// tools-worker.mjs
import { serveAssistantTools } from 'openflow3d/assistant';
serveAssistantTools();
```

```js
import { workerToolRunner } from 'openflow3d/assistant';
import { nodeWorker } from 'openflow3d/worker';

const runner = workerToolRunner(nodeWorker(new URL('./tools-worker.mjs', import.meta.url)));
const limits = { maxDuration: 14_400, maxRunMs: 10_000, provenance: true };
const result = await runner('check_scenario', { scenario }, { limits, signal: AbortSignal.timeout(30_000) });
// … when the server stops:
runner.close();
```

`test/backend-tools.test.ts` runs this on a real worker thread and checks that the result, provenance included, is the one the calling thread gives.
