# CLAUDE.md

The project instructions for all coding agents are in AGENTS.md, imported here:

@AGENTS.md

## Claude Code specifics

**Skills** (`.claude/skills/`). Claude loads one when a request matches its description; you can also type
`/<name>`:

| Skill | When |
|---|---|
| `/openflow3d-setup` | Installing, building, first run, first page, connecting the MCP server |
| `/import-layout` | A DXF/DWG/CAD plan to simulate |
| `/port-3d-models` | Own 3D models (GLB, FBX, OBJ, STEP, IFC, USD, SketchUp, Unreal/Unity) into model slots |
| `/build-scenario` | A plant described in words; "what if" comparisons; trustworthy figures |
| `/ai-experiments` | Policies, RL training, optimisation, replay, language-model deciders and their budgets |

Each skill ends with a validation step: run it and report what passed before saying a task is done.

**MCP server.** `.mcp.json` declares `openflow3d` (`node bin/openflow3d-mcp.mjs`, stdio). Approve it when Claude
Code asks (or check with `/mcp`); it needs `npm run build` first because it runs `dist/`. Prefer the MCP tools
for scenario work: `scenario_schema` before writing a scenario, `validate_scenario` and `check_scenario` before
quoting a figure, `compare_scenarios` / `sweep_parameters` with several seeds for "what if". Tool `path`
arguments must be `.json` files under the repo.

**Naming.** `docs/agents.md` is about *simulation* agents (forklifts, crews, decision drivers), not coding agents.

**Habits for this repo.**
- Run `npm run build` before any CLI, MCP or skill script (they all use `dist/`), and again after editing `src/`.
- After a change to `src/`: `npm run check`, then the KPI snapshot diff from AGENTS.md. Say so if results change.
- Use the helper scripts in the skills instead of writing one-off ones; they are covered by
  `test/agent-harness.test.ts`.
- Do not call paid model APIs from experiments without the user's agreement (see the ai-experiments skill).
