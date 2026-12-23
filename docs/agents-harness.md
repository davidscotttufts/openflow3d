# Working with coding agents

openflow3d ships instructions and tools for coding agents (Claude Code, Codex, Copilot, Cursor and others), so
an agent can set the library up, import your plant, bring in your 3D models and run experiments the way the
project expects: deterministic, validated, and checked before any figure is quoted.

This page is about agents that *write code and scenarios for you*. For agents *inside* a simulation
(forklifts, people, decision drivers), see [Agents and outside deciders](agents.md).

## What is in the repository

| File | For | What it holds |
|---|---|---|
| [AGENTS.md](../AGENTS.md) | Every agent that reads the AGENTS.md convention | What the project is, the layout, build and test commands, the rules a change must keep (determinism, unchanged default results, API additions only, bundle budgets), code style, and how to add equipment, policies and MCP tools |
| [CLAUDE.md](../CLAUDE.md) | Claude Code | Imports AGENTS.md, then lists the skills and the MCP server |
| [.mcp.json](../.mcp.json) | Claude Code and other MCP clients that read it | Declares the `openflow3d` MCP server (`node bin/openflow3d-mcp.mjs`) for anyone who opens the clone |
| `.claude/skills/*/SKILL.md` | Claude Code (as skills); any agent or person (as plain Markdown) | Step-by-step procedures with helper scripts, each ending in a validation step |
| `test/agent-harness.test.ts` | CI | Keeps the above honest: every command, file path, script and model slot they mention must exist |

## The procedures

| Procedure | Use it to | Helper scripts (beyond the `openflow3d` CLI) |
|---|---|---|
| [openflow3d-setup](../.claude/skills/openflow3d-setup/SKILL.md) | Go from nothing to a running scenario, a page and the MCP server | - |
| [import-layout](../.claude/skills/import-layout/SKILL.md) | Turn a DXF (or DWG, after conversion) into a validated scenario and page | Uses `import --list-layers` and `check`; `dxf-layers.mjs` adds units, extent, a suggested `--scale` and DWG conversion commands |
| [port-3d-models](../.claude/skills/port-3d-models/SKILL.md) | Bring GLB, FBX, OBJ, STEP, IFC, USD, SketchUp, Revit, Unreal or Unity models into model slots | Uses `assets inspect`, `models add` and `build --strict`; `check-models.mjs` adds clip, LOD and budget checks, `normalize.mjs` bakes units/axis/facing into the file, plus `blender_to_glb.py`, `step_to_glb.py`, `ifc_to_glb.py` converters |
| [build-scenario](../.claude/skills/build-scenario/SKILL.md) | Describe a plant in words, get a checked scenario, compare variants with seeds and confidence intervals | `snapshot.mjs` (a PNG of the scene); uses `openflow3d check` and the [scenario cookbook](cookbook/README.md) |
| [ai-experiments](../.claude/skills/ai-experiments/SKILL.md) | Policies, RL training, optimisation, replay and language-model deciders with budgets | `decision-budget.mjs`: how many decisions a model would be asked, before spending anything |

Where a helper and a CLI command overlap, the skills use the CLI first and say what the helper adds. The Node scripts use the library itself (`openflow3d`, `openflow3d/assets`, `openflow3d/ai`): in a clone after
`npm run build`, or in your own project with `openflow3d` installed. The Python scripts need Blender, CadQuery or
IfcOpenShell, which they name when missing.

## Using it with Claude Code

In a clone of this repository:

```sh
npm ci && npm run build
claude
```

Approve the `openflow3d` MCP server when asked. Then ask in plain words, for example "import plan.dxf and show me
the throughput", "these are our tote and pick station models in FBX: put them in the scene", or "add a fourth
pick station to the goods-to-person example: does it help?". Claude picks the matching skill; you can also call
one by name, such as `/import-layout`.

In your own project, copy the skills you want into its `.claude/skills/` (or into `~/.claude/skills/` for every
project), install the library (`npm i openflow3d@latest`), and add the MCP server:

```sh
claude mcp add --scope project openflow3d -- npx -y -p openflow3d@latest openflow3d-mcp
```

The published package can lag the repository; for the full tool set, point the server at a clone:
`claude mcp add --scope project openflow3d -- node /path/to/openflow3d/bin/openflow3d-mcp.mjs`.

## Using it with other agents

Agents that read AGENTS.md (Codex, Cursor, Copilot, Jules, Aider and others) get the project rules from it. Point
them at a procedure by path, for example "follow .claude/skills/import-layout/SKILL.md for plan.dxf". The MCP
server works with any MCP client: stdio, command `node`, arguments `bin/openflow3d-mcp.mjs`.

## Changing the harness

Edit the Markdown and scripts, then run `npx vitest run test/agent-harness.test.ts`. The test fails when a
command, path, script, model slot or skill header is wrong, and runs every helper script it
can without Blender, CadQuery or IfcOpenShell.
