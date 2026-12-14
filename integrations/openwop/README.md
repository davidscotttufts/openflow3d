# openflow3d workflows for OpenWOP

[OpenWOP](https://openwop.dev/) is an open protocol for workflow orchestration: agents, tools and human
reviewers take turns inside one durable, replayable run. This folder holds a **workflow-chain pack** that
puts openflow3d inside such a run.

**Status: a draft.** The manifest follows `workflow-chain-pack-manifest.schema.json` (OpenWOP v2) and a test
in this repository checks its structure. It has not been registered, signed or run on a host, and the
`config` of each node is this pack's reading of what the core node types take. See "Before it runs" below.

## Why a workflow, when there is already an MCP server

The MCP server gives an assistant tools. It does not give the work a shape. A model that someone will
decide on needs three things a chat cannot promise:

1. **A person signs it off.** The run stops at a review gate and waits, for an hour or a week, without
   holding a process. Nothing is published before a named reviewer accepts.
2. **A record of how it got there.** Every draft, every proof and every reviewer comment is an event in the
   run's log. The run can be replayed, or forked from the round where it went wrong.
3. **A bounded loop.** "Send it back with comments" is a declared loopback of at most three rounds, not an
   assistant deciding for itself when it is done.

openflow3d's determinism makes this stronger than usual: a replayed run proves the same scenario to the
same digest, so the log and the model cannot drift apart.

## The chains

| Chain | Steps |
|---|---|
| `brief-to-proven-twin` | An agent drafts a scenario from a brief → `validate_scenario` → `prove_scenario` → review gate (accept, reject, or refine: back to the draft with the reviewer's comment, at most 3 rounds) → `build_scene_page` |
| `size-a-line` | `size_line` (demand and process time in, stations out, with its proof) → review gate → `build_scene_page` |

The tool steps use the host's MCP client node (`core.openwop.mcp.invoke-tool`) against the openflow3d MCP
server (`openflow3d-mcp`, stdio). The review is `core.approvalGate`. No custom node pack is needed.

In both chains the proof goes to the review gate (the gate's `inputs`) and to `build_scene_page` (its
`proof` argument), so the reviewer sees the evidence and the page carries it. `build_scene_page` checks the
proof against the scenario before it writes the page. `size-a-line` takes `processTime` as a number or a
distribution, as `size_line` does. Its `size` step passes `demandPerHour` and `processTime` as whole-value
tokens (`"{{params.processTime}}"` with nothing around it). OpenWOP's parameter substitution rule says such a
token takes the parameter's own type, so a number stays a number and a distribution stays an object (see
"Whole-value vs embedded tokens" in the workflow-chain-packs spec).

In `brief-to-proven-twin`, the edge from `validate` to `prove` has the condition `truthy` on `output.valid`.
An invalid draft stops at `validate`, whose result lists the problems; it does not reach `prove`.

The page the last step writes can be shown in the host with the viewer plugin
(`openflow3d build --target openwop-plugin`, see [docs/embedding.md](../../docs/embedding.md)).

## Before it runs

- **Node configuration.** OpenWOP fixes the manifest, not the `config` of `core.*` node types, which a host
  validates against its own schemas. Check `config.server`, `config.tool` and `config.arguments` of the MCP
  node, the prompt node's `config`, the review gates' `inputs`, the `${nodes.<id>.output.<field>}`
  references and the `left` path of the `validate` edge's condition against the host.
- **Version pins.** A chain must pin each node type's exact version. The pins here are `@1.0.0` as a
  placeholder; set them to the versions the host publishes.
- **The MCP connection.** Register `openflow3d-mcp` with the host under the name given as `mcpServer`
  (default `openflow3d`). `build_scene_page` writes under the server's working folder.
- **Signing and registration** are the host maintainers' steps (see `packs.md` in the OpenWOP spec).
