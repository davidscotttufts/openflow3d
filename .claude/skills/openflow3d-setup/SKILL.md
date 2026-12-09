---
name: openflow3d-setup
description: Set up openflow3d from nothing to a running simulation, a 3D page and the MCP tools. Use when someone wants to install, clone, build or try openflow3d, wire its MCP server into Claude Code or another agent, run the example scenarios, or open a scene page for the first time, or when an openflow3d command fails because dist/ is missing.
---

# openflow3d: from zero to a running scenario and page

Goal: the library built, an example scenario validated and run, a self-contained 3D page built and
looked at, and the MCP server connected. Work through the steps in order and stop at the first failure.

## 0. Decide: clone or npm

| Situation | Use |
|---|---|
| Changing openflow3d, or wanting every feature in its docs | **Clone** (this repo). The published package can lag `main` |
| Only building scenarios and pages in your own project | **npm**: `npm i openflow3d@next three` (`@next` is the current prerelease; plain `openflow3d` may be older) |

Check what npm has before relying on a feature from the docs: `npm view openflow3d dist-tags` and
`npm view openflow3d@next bin exports --json`. At the time of writing the published prerelease lacked
`openflow3d/ai`, `openflow3d-env` and most MCP tools; if so, use a clone.

## 1. Install and build (clone)

```sh
git clone https://github.com/davidscotttufts/openflow3d.git
cd openflow3d
node --version        # must be 20 or newer
npm ci
npm run build         # writes dist/; every CLI, MCP and helper script runs from dist/
```

`npm run build` prints each standalone bundle with its gzip budget; all must say `ok`.

## 2. Validate and run an example

```sh
node bin/openflow3d.mjs validate examples/scenarios/*.json
node bin/openflow3d.mjs run examples/scenarios/goods-to-person.json --duration 1800
node bin/openflow3d.mjs run examples/scenarios/goods-to-person.json --duration 1800   # same numbers: determinism
```

From npm instead: `npx -p openflow3d@next openflow3d validate my.json` (same subcommands).

## 3. Build the page and look at it

```sh
node bin/openflow3d.mjs build examples/scenarios/goods-to-person.json -o scene.html --models examples/assets/models.json
open scene.html            # macOS; xdg-open on Linux; or any browser
```

The page is one file with no network access. To check it without a person, take a screenshot and read it:

```sh
node .claude/skills/build-scenario/scripts/snapshot.mjs examples/scenarios/goods-to-person.json -o shot.png --models examples/assets/models.json
```

(Needs Chrome, Chromium or Edge; set `CHROME=/path` if it is not found.)

## 4. Connect the MCP server

In a clone, `.mcp.json` at the repo root already declares the server (`node bin/openflow3d-mcp.mjs`).
Claude Code asks once to approve project servers; accept, then check with `claude mcp list` or `/mcp`.
It needs `dist/` (step 1).

Elsewhere:

```sh
# your own project, using a clone of openflow3d (full tool set):
claude mcp add --scope project openflow3d -- node /path/to/openflow3d/bin/openflow3d-mcp.mjs
# or the published package:
claude mcp add --scope project openflow3d -- npx -y -p openflow3d@next openflow3d-mcp
```

Other MCP clients: a stdio server with command `node` and args `["/path/to/openflow3d/bin/openflow3d-mcp.mjs"]`.
The tools are listed in [docs/ai.md](../../../docs/ai.md).

## 5. Optional extras

| Want | Do |
|---|---|
| Python RL environments | `pip install -e python/openflow3d-gym` (from the clone; see the ai-experiments skill) |
| Compress 3D models | `npx -y gltfpack -i in.glb -o out.glb -cc` works with nothing installed; `openflow3d assets optimize` needs `gltfpack` on PATH |
| The docs site locally | `npm run docs && npx serve site` |
| A TypeScript starter app | `examples/starter/` (Vite) |

## 6. Validate the setup (must all pass)

```sh
node bin/openflow3d.mjs --help | head -1                         # prints "openflow3d <version>"
node bin/openflow3d.mjs validate examples/scenarios/*.json       # every line ✓
node bin/openflow3d.mjs check examples/scenarios/fulfilment-centre.json --duration 1800 # pass
ls -la scene.html                                                # about 1 MB
```

With the MCP server connected, ask the agent to call `validate_scenario` with
`{"path": "examples/scenarios/goods-to-person.json"}`; it must report no problems.

Report to the user: the version, which of the checks passed, and the path of the page.
