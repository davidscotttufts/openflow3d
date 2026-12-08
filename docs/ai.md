# AI assistants (MCP)

openflow3d ships an [MCP](https://modelcontextprotocol.io) server, so an AI
assistant (Claude Code, Claude Desktop, Copilot, Cursor and others) can write,
check, run and size scenarios for you:

```sh
claude mcp add openflow3d -- npx -y -p openflow3d@next openflow3d-mcp
```

For other clients, the command is `npx -y -p openflow3d@next openflow3d-mcp`
(stdio transport).

| Tool | What it does |
|---|---|
| `scenario_schema` | The scenario JSON Schema, to write scenarios from |
| `validate_scenario` | Problems with exact JSON paths and "did you mean" hints |
| `run_scenario` | KPIs, every counter, and the busiest parts after a warm-up |
| `compare_scenarios` | Variants on the same seed, with % changes against the first |
| `capacity_sweep` | Throughput at a range of demand rates and seeds: the knee, the capacity and the binding resource |
| `check_scenario` | Sanity checks on a run: loads conserved, Little's law, no growing backlog, no dropped arrivals, utilisation and KPIs in range, every sink reached |
| `explain_bottleneck` | What limits throughput: utilisation, shifting-bottleneck shares, and the next constraint, in a sentence |
| `kpi_series` | KPIs and loads in the system over time, one row per interval |
| `diff_scenarios` | What changed between two scenarios, as JSON paths (nodes matched by id) |
| `sweep_parameters` | Scenario variants from decision variables, all over the same seeds, with confidence intervals |
| `optimize` | CMA-ES search over decision variables for the best KPI, optionally with a cost per unit |
| `show_scenario` | The scenario as interactive 3D in the chat (hosts with MCP Apps); elsewhere, the scene and a summary |
| `list_policies` | The named decision policies a scenario can use |
| `agent_step` | Make fleet, crew or order-release decisions one at a time, with no server state: the run is replayed from the seed and your earlier choices |

Runs are deterministic: the same scenario, seed and duration give the same
answer, so any figure the assistant quotes can be checked by running it again.
Every tool result carries `provenance`: the engine version and a hash of the
exact scenario it ran.

**Sanity checks.** Studies of assistants that build simulations find that most
failures are silent: the model runs and gives wrong numbers. `check_scenario`
catches the common ones. It checks that loads are conserved, and that Little's
law holds as an exact identity over the run: the load-seconds spent in the
system must equal the time recorded for each load. It also warns when the
backlog keeps growing or when sources drop arrivals for lack of room. Both
make averages depend on run length. In code, use `FlowMonitor` and
`sanityChecks` from `openflow3d/ai`. `mmcReference` gives Erlang C figures to
check a queue against.

**Arguments and files.** Every call's arguments are checked against the
tool's input schema (required names, types, enums, no unknown names) and
ranges (`duration` > 0, 0 ≤ `warmup` < duration, `agent_step` action indices
within the decision's choices); a bad call returns a tool error naming each
argument. A `path` argument reads only `.json` files under the server's
working directory (after resolving links), and errors never quote the file.

**Long runs.** Tool calls run on a pool of worker threads, up to four, so a
sweep or an optimisation never blocks other calls. Cheap tools
(`scenario_schema`, `validate_scenario`, `list_policies`, `diff_scenarios`,
`show_scenario`) run on the main thread, so they answer at once even when
every worker is busy. A worker that crashes fails its call and is replaced. Some clients support the
MCP tasks extension. For those, long tools (`capacity_sweep`,
`compare_scenarios`, `sweep_parameters`, `optimize`, `explain_bottleneck`,
`check_scenario`, `kpi_series`) return a task straight away. Poll it with
`tasks/get` and stop it with `tasks/cancel` (a finished task cannot be
cancelled: that is an error). A tool error makes the task `failed`, with the
tool's result attached. When a client cancels a plain request
(`notifications/cancelled`), its run stops too.

**3D in the chat.** `show_scenario` points at the `ui://openflow3d/player.html`
resource, an MCP Apps view. The view is one self-contained page with no
network access. It asks the host to start (`ui/initialize`), plays the scene
from the tool result (`ui/notifications/tool-result`) with play, speed, seek,
plan view and heat maps. It asks for a height with
`ui/notifications/size-changed`, sized from its content: 3:5 of the frame's
width for the 3D view (320–720 px), or more if the panels over it reach
further down. It asks again when the width or the panels change. Its handshake is tested against a mock host
in jsdom (the 3D mount stubbed); it has not been tested in a real MCP Apps
host by the test suite.

**Protocol.** The server answers the stateless 2026-07-28 MCP spec
(`server/discover`, a protocol version with each request) and older clients
(`initialize`). Malformed messages get JSON-RPC errors (-32700 parse,
-32600 invalid request, -32602 invalid params, -32603 internal) and never stop
the server. `agent_step` keeps no state between calls: the seed and the
list of earlier choices rebuild the run exactly.
Ask, for example:

- "Write a scenario with a 12-level shuttle aisle feeding 4 pick stations, and tell me how many orders an hour it can do."
- "What happens to order cycle time if one of the lifts fails for 20 minutes?"
- "Which resource limits this layout, and what does adding a fifth station change?"
- "How many pick stations minimise cost if a station costs €40 an hour and each minute of order time costs €1?"

In your own code the same building blocks are `capacitySweep`,
`utilisationReport` / `markBusy` and `compareScenarios` (see
[Capacity sweeps](capacity.md)).
