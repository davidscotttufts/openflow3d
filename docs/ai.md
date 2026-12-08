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

Runs are deterministic: the same scenario, seed and duration give the same
answer, so any figure the assistant quotes can be checked by running it again.
Ask, for example:

- "Write a scenario with a 12-level shuttle aisle feeding 4 pick stations, and tell me how many orders an hour it can do."
- "What happens to order cycle time if one of the lifts fails for 20 minutes?"
- "Which resource limits this layout, and what does adding a fifth station change?"

In your own code the same building blocks are `capacitySweep`,
`utilisationReport` / `markBusy` and `compareScenarios` (see
[Capacity sweeps](capacity.md)).
