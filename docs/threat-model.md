# Threat model

What openflow3d protects, where its trust boundaries are, what can go wrong
at each, what already stops it, and what is left to whoever deploys it. It
sits beside [SECURITY.md](../SECURITY.md), which states the limits and
promises in full and says how to report a vulnerability; this page explains
why they are there and what they do not cover.

Threats are sorted by STRIDE: **S**poofing, **T**ampering, **R**epudiation,
**I**nformation disclosure, **D**enial of service and **E**levation of
privilege. Every mitigation names the code and the test that hold it.
`test/security-evidence.test.ts` checks that every file this page names
exists, so a renamed or deleted file fails CI instead of leaving a stale
reference here.

## What openflow3d is, for this page

A library that runs deterministic simulations of conveyors, vehicles and
people from a JSON scenario, in a browser tab or in Node, and draws them. On
top of it: a command line, a page builder (`openflow3d build`), an MCP
server for AI assistants, an environment server for training, a studio, a
relay for shared viewing, read-only bridges to plant controllers, one
write-back path to vehicles, signed model bundles and an assistant panel.
It holds no accounts and no user data of its own and runs no service: the
only server the project operates is the static documentation site with the
hosted viewer.

**What is worth protecting**, in rough order:

1. Equipment and people on a site, where fleet write-back is turned on.
2. The machine and files of whoever runs openflow3d (the MCP server, the
   studio and the command line read and write files).
3. The integrity of the npm package and its release evidence: everyone who
   installs openflow3d runs its code.
4. A plant's network and controllers, which the bridges read.
5. A user's models and figures, which may be confidential (a client's site).
6. The availability of a tab or a process that opens a scenario.
7. Model API keys, broker credentials and relay tokens that a deployment
   configures.

**Out of scope throughout** (as in SECURITY.md, "Scope"): flaws in Node, a
browser, three.js, React or another optional peer package; attackers who
already control the machine, the user's account or the working directory;
social engineering; and whether a model's figures are right.

## Scenario JSON from untrusted sources

A scenario may come from anyone: a file someone sends, a link, a model's
output, a pull request.

- **Assets:** the tab or process that runs it; `Object.prototype` of that
  realm; any page the scenario is embedded in.
- **Boundary:** the JSON text, before `validateScenario` accepts it.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| T, E | Prototype pollution through a `__proto__` key, or through a variable path such as `constructor.prototype` | `validateScenario` refuses `__proto__` at any depth; `applyVariables` refuses `__proto__`, `constructor` and `prototype` in a path or name | `src/scenario/validate.ts`, `src/ai/optimize.ts`; `test/r2-ai.test.ts` |
| T | Unknown fields that a later version would read differently | Every field is checked against its kind; unknown ones are errors, with a suggestion | `src/scenario/validate.ts`; `test/validate-schema.test.ts` |
| D | A run that never ends or fills memory: a week at a 0.0001 s step, a rate of 10^9 an hour, a 1e12 m conveyor, a million carriers | `SCENARIO_LIMITS` bounds seeds, duration, time step, extents, rates, counts and order lines; validation refuses anything over them | `src/scenario/limits.ts`; `test/core-r8.test.ts`, `test/core-r9.test.ts` |
| D | Non-finite or past times corrupting the event queue | The scheduler refuses them | `test/core-hardening.test.ts` |
| T, E | Script injection when a scenario is embedded in a built page | The scenario is embedded as escaped JSON, the title HTML-escaped, under a CSP with no network access | `bin/build-scene.mjs`; `test/build-scene.test.ts` |

**Residual risk.** A valid scenario within the limits can still be heavy
enough to load a tab or a process for a long time: that is the stated worst
case. In-process use of the library has no wall-clock limit; the MCP and
environment servers, the studio and the assistant's worker runner add one.
Run scenarios you do not trust in one of those, or in a worker you can
terminate.

## Scene links and the hosted viewer

`show_scenario` returns a link whose `#s1=…` fragment carries a compressed
scenario; the hosted viewer reads it in the browser.

- **Assets:** the viewer tab; the site's origin.
- **Boundary:** the URL fragment, which anyone can write.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| D | A deflate bomb, a huge fragment, a scenario that is valid but heavy | At most 32,768 characters, unpacking stops at 1 MiB, then `validateScenario` and the link work budget (`LINK_BUDGET`, from `sceneWork`) | `src/standalone/link.ts`, `src/standalone/budget.ts`; `test/scene-link.test.ts`, `test/link-budget.test.ts` |
| T, E | Prototype keys, non-UTF-8 bytes, extra fields | Refused before anything runs; `__proto__` anywhere is refused | `src/standalone/link.ts`; `test/scene-link.test.ts` |
| E | Script injection through the title or an error that quotes a node id | Set as text, never parsed as HTML; the page's CSP is `default-src 'none'` with no network access | `src/standalone/view.ts`; `test/view-page.test.ts`, `test/mcp-scene-link.test.ts` |
| I | The scenario reaching the site's server | Browsers never send the fragment; the page makes no requests | `test/view-page.test.ts` |

**Residual risk.** A link carries the whole scenario: anyone who receives
it has the model. The worst a valid link can do is load the tab of whoever
opens it.

## Built pages and the embed protocol

`openflow3d build` writes a self-contained page; a host page can frame it
and drive it with `postMessage`.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| S, T | Another window sending commands | The page takes messages only from its parent window, and the host only from its own frame (matched by window, as sandboxed frames have an opaque origin) | `src/embed/scene-side.ts`, `src/embed/host.ts`; `test/embed-protocol.test.ts`, `test/embed.test.ts` |
| T | Malformed commands | Every field is checked (finite times, whole-number ids); errors are answered, not thrown | `src/embed/scene-side.ts`; `test/embed-scene.test.ts` |

**Residual risk.** The commands only steer the view (play, seek, speed,
select), but whichever page frames a built page is its parent: a page you
host on the web can be framed by any site, which can then drive it and read
the title, KPI names and values it reports. A meta CSP cannot set
`frame-ancestors`; if a page is confidential, serve it with a
`frame-ancestors` header, or keep it off the open web.

## The MCP server (`openflow3d-mcp`)

A stdio server started by an AI assistant's host. Every argument comes from
a model, which may have read hostile text, so every argument is untrusted.

- **Assets:** files under the server's working directory; the user's other
  files; the machine's CPU and memory.
- **Boundary:** each JSON-RPC line on stdin. There is no network listener.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| I | Reading files outside the working directory, or secrets inside it | A `path` names only a `.json` file under the working directory, links resolved first; outside and missing give the same message; files that do not hold a scenario are refused without quoting them | `bin/mcp-tools.mjs`; `test/mcp-protocol.test.ts`, `test/r8-mcp.test.ts`, `test/r9-mcp.test.ts`, `test/mcp-discover.test.ts` |
| T | Overwriting the user's files | `build_scene_page` writes only `scenes/<name>.html`, never through a link, and replaces only a page it wrote whose mark and hash still match; temporary file then rename; at most 20 pages, 2 MiB each | `bin/mcp-pages.mjs`; `test/mcp-pages.test.ts`, `test/r9-mcp.test.ts`, `test/security-claims.test.ts` |
| D | Long runs, huge or deeply nested requests, too many calls at once | Wall-clock, heap, seed, run, request-size, depth and concurrency limits, each with its variable; runs on worker threads that are terminated on a limit; an oversized line is counted, never held | `bin/mcp-pool.mjs`, `bin/mcp-worker.mjs`, `bin/line-reader.mjs`; `test/mcp-budgets.test.ts`, `test/mcp-pool.test.ts`, `test/line-reader.test.ts`, `test/mcp-protocol.test.ts` |
| T, E | Prototype keys in arguments | Arguments are checked against each tool's schema at every depth; `__proto__` refused | `bin/mcp-tools.mjs`; `test/regrade7-mcp.test.ts` |

**Residual risk.** A `.json` file of scenario shape under the working
directory can be read back whole (as `show_scenario` returns a valid one):
keep secrets out of files of that shape there. A model can ask for up to 20
pages under `scenes/` per session and spend the CPU the limits allow. The
host decides which model gets the server; the server cannot tell a user's
request from an injected one.

## The environment server (`openflow3d-env`)

Made for a training process the user runs, and it trusts that client: it
reads any regular file the process can read (no sandbox), up to the request
size, and never quotes the file's text. Limits on environments, time, heap,
request size and depth are in `bin/openflow3d-env.mjs` and
`bin/env-worker.mjs`, tested in `test/env-server.test.ts`,
`test/env-limits.test.ts` and `test/security-claims.test.ts`.

**Residual risk:** never connect it to a client you do not trust.

## Live data and plant bridges

`LiveConveyor` and `LiveSite` take messages from a site's PLC gateway, MQTT
broker, WebSocket feed, webhook or drop folder. The Node bridges read Modbus
TCP and OPC UA controllers.

- **Assets:** the mirrored view and shadow-mode alarms; the plant's
  controllers; broker and OPC UA credentials.
- **Boundaries:** each message or payload from a feed; each reply from a
  PLC; the plant network.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| T | Malformed or hostile messages | Each message is checked in full before anything changes: fields, types, own keys only, unknown fields (including `__proto__`) refused; bad input is counted, never thrown | `src/live/messages.ts`, `src/live/conveyor.ts`, `src/operations/live-site.ts`; `test/live-conveyor.test.ts`, `test/live-site.test.ts` |
| D | Floods and oversized payloads | `CONTROLLER_LIMITS` and `WMS_LIMITS` (65,536 bytes a payload before parsing, 1,000 a batch, bounded ids, sources, loads, records); MQTT packets at most 16 MiB | `src/live/messages.ts`, `src/operations/wms-events.ts`, `src/core/connect.ts`; `test/live-conveyor.test.ts`, `test/live-site.test.ts`, `test/r7-mcp.test.ts` |
| T, E | Writing to a PLC | The Modbus poller builds only function codes 1 to 4 and throws for any other; the OPC UA client has no code path to Write, Call or node management; `connectMqtt` never publishes | `src/live/node/modbus.ts`, `src/live/node/opcua-client.ts`, `src/core/connect.ts`; `test/live-bridge-modbus.test.ts`, `test/live-bridge-opcua-client.test.ts` |
| T | Forged or out-of-step PLC replies | Protocol id, length, transaction id, unit, function code and byte count must match, or the connection is reopened | `src/live/node/modbus.ts`; `test/live-bridge-modbus.test.ts` |
| S, I | Unauthenticated webhook calls; leaked credentials | The webhook listens on 127.0.0.1, needs a bearer token compared in constant time before reading the body; OPC UA passwords come from a file or variable, never a map, URL or `--password`, and never appear in output | `src/live/node/feeds.ts`, `src/live/node/opcua-client.ts`, `bin/opcua-cli.mjs`; `test/live-site-node.test.ts`, `test/live-bridge-opcua-cli.test.ts` |
| T | The plant emulator's writes reaching a real plant | The emulator listens on 127.0.0.1; `ModbusClient` refuses writes unless made with `allowWrite: true`, fixed when made | `src/emulate/modbus-server.ts`; `test/emulate-modbus.test.ts`, `test/emulate-control.test.ts` |

**Residual risk.** Whoever can publish on a feed's topics decides what a
mirrored view shows and can raise or hide shadow-mode alarms: secure the
broker (credentials, topic permissions, TLS). Modbus TCP has no
authentication or encryption: run the bridge on the plant network or a
tunnel. `connectWebSocket` (unlike `connectMqtt`) parses each frame with no
size cap of its own, so the server a page connects to can make it parse a
very large frame; connect only to feeds you control. The emulator has no
authentication: anyone who can reach it drives the model.

## Fleet write-back (`openflow3d/fleet-control`)

The one part that commands equipment: VDA 5050 orders and instant actions to
vehicles over MQTT.

- **Assets:** vehicles, loads and the people near them.
- **Boundaries:** the host's options; the plan the library would send; the
  vehicles' `state` and `connection` messages; the broker.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| E | Commands sent by mistake | Dry run by default: nothing is published unless `enabled: true` and `mode: 'live'`; the command line also needs `--i-understand-this-moves-real-vehicles` | `src/fleet-control/controller.ts`, `bin/fleet-control.mjs`; `test/fleet-control.test.ts`, `test/fleet-control-cli.test.ts` |
| T, E | Orders to the wrong vehicle, place or speed | An allow-list of serial numbers; a required geofence on every node and along every edge (every 25 cm); speed, edge length, horizon, length and rate limits; known fields only; an optional approval hook | `src/fleet-control/controller.ts`, `examples/fleet-control/allow.json`; `test/fleet-control.test.ts` |
| D | A vehicle out of contact still moving on old orders | A watchdog holds a vehicle on lost state, an e-stop, an error or a rejected order; a stop switch pauses the fleet; nothing is retried | `src/fleet-control/controller.ts`; `test/fleet-control.test.ts` |
| R | Not knowing what was sent | An audit log of every message sent or suppressed, with the reason | `src/fleet-control/controller.ts`; `test/fleet-control.test.ts` |

**Residual risk.** The controller trusts vehicle `state` and `connection`
messages: anyone who can publish there can hold a vehicle or make it look
idle. The geofence is checked at 25 cm steps, so a forbidden strip narrower
than that between two allowed zones can be crossed; draw zones without such
gaps. It is not a safety system and has been tested only against simulated
vehicles and a local broker: real use needs the site owner's approval and
the site's own safety systems.

## Signed model bundles (`openflow3d/bundle`)

Ed25519 signatures; optional AES-256-GCM encryption under a random key or a
passphrase (PBKDF2-SHA256).

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| S, T | A changed or forged bundle | The signature is checked against the reader's trusted keys before decrypting; a changed file, digest or field is `BundleTamperedError`, an unknown signer `BundleUntrustedError` | `src/bundle/open.ts`, `src/bundle/format.ts`; `test/model-bundle.test.ts` |
| D | A bundle that asks for a huge PBKDF2 iteration count | Iterations are bounded (600,000 to 10,000,000), and only a trusted signer's bundle gets as far as key derivation | `src/bundle/format.ts`, `src/bundle/create.ts`; `test/model-bundle.test.ts` |
| I | Keys and passphrases leaking | Private and bundle keys are written 0600 and never printed; passphrases come from a file or variable, never the command line; nothing is overwritten | `bin/bundle-cli.mjs`; `test/model-bundle-cli.test.ts` |
| I | The key leaving a page | The page asks for it in a form and never stores or sends it | `src/standalone/bundle-unlock.ts`, `src/standalone/bundle-page.ts`; `test/model-bundle-page.test.ts` |

**Residual risk.** Encryption protects a model in transit and at rest, not
from whoever holds the key: a browser that runs a model holds it in the
clear. The metadata is not encrypted. The trusted key built into a page is
only as safe as the channel that delivers the page. Only server-run mode
(`examples/server-run/server.mjs`, `test/server-run.test.ts`) keeps the model
from the viewer.

## Shared viewing (`openflow3d/share`, `openflow3d-share`)

Viewers exchange small JSON messages (clock, presenter, camera) through a
relay or a `BroadcastChannel`; messages never carry the scenario.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| T | Malformed messages, prototype keys | `parseShareMessage`: at most 4096 bytes, one known type, every field typed and in range, no other keys | `src/share/protocol.ts`; `test/share-protocol.test.ts` |
| S | A member posing as the presenter | Through the relay each stream may send as one id only, and an id belongs to one stream; sessions judge changes by the proven sender | `bin/share-relay.mjs`, `src/share/session.ts`; `test/share-relay.test.ts`, `test/share-session.test.ts` |
| S | Strangers using a relay | An optional bearer token, compared as SHA-256 digests in constant time, from a file or variable, never a flag | `bin/share-relay.mjs`, `bin/openflow3d-share.mjs`; `test/share-relay.test.ts` |
| D | Floods | Per-stream rate limits, room, viewer and buffer caps, header and body timeouts | `bin/share-relay.mjs`; `test/share-relay.test.ts` |
| I | History or logs exposing rooms | The relay stores nothing and `/health` shows counts only | `bin/share-relay.mjs`; `test/share-relay.test.ts` |

**Residual risk.** The room name is the only key to a room: make it long and
random. On a `BroadcastChannel` or a custom channel nothing proves the
sender. The relay speaks plain HTTP: put it behind TLS to reach it from
other machines. It does not tell people apart or limit connections per
address.

## The studio (`openflow3d studio`) and the container

The studio is an HTTP server for one person that reads and writes the
scenario files of one folder.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| S | Other local users, other sites, DNS rebinding | 127.0.0.1 by default; a 256-bit session token in the address's fragment and a header, compared in constant time; foreign `Origin`, cross-site `Sec-Fetch-Site` and other `Host` values refused | `bin/studio.mjs`; `test/studio.test.ts` |
| T | Writing outside the folder | Relative `.json` names only, no links on the way, no writing through a link; new file then rename, keeping a `.bak` | `bin/studio.mjs`; `test/studio.test.ts` |
| D | Large requests and runs | 8 MiB requests and files, listing, seed, variant and run caps on worker threads | `bin/studio.mjs`; `test/studio.test.ts` |
| E | Script in the page | A strict CSP; the 3D frame is sandboxed and allows only its own script, by hash | `bin/studio/index.html`, `bin/studio.mjs`; `test/studio.test.ts` |

The `Dockerfile` builds the command line for batch runs: it packs the
library as npm would publish it, installs it without dev dependencies or
install scripts, runs as the unprivileged `node` user, and `.dockerignore`
keeps secrets out of the build context (`test/batch-jobs.test.ts`).

**Residual risk.** Anyone with the studio's address and token, or who can
run code as the user, can read and change the folder's scenarios. The
container's base image is named by tag, not by digest, so a rebuild takes
whatever that tag points to; pin a digest when you build images you
distribute. The studio in a container listens on the container's own
127.0.0.1 unless told otherwise; publishing its port exposes it to whoever
can reach the host.

## The assistant panel (`openflow3d/assistant`)

A chat panel in which a model of the host's choosing reads and runs the
page's scenario and proposes changes. openflow3d calls no model and holds no
key: the host supplies the `chat` function.

- **Assets:** the scenario on the page; the model API key; the tab.
- **Boundaries:** the model's replies and tool calls (untrusted: a scenario
  or a document the model read may carry injected instructions); the proxy.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| T | A model changing the scenario behind the user's back | A change is only a proposal, shown as a table of the values that change; nothing applies until the user accepts, and Undo restores the one before | `src/assistant/assistant.ts`; `test/assistant.test.ts`, `test/assistant-react.test.tsx` |
| D | Endless tool loops, long runs | At most 8 tool calls a turn, 4 simulated hours, 10 s a run (hard in the worker runner), 120 s a reply, 40,000 characters a result; scenarios validated with `SCENARIO_LIMITS` | `src/assistant/assistant.ts`, `src/assistant/tools.ts`, `src/assistant/worker.ts`; `test/assistant-tools.test.ts`, `test/assistant-worker.test.ts` |
| E | Script injection through model text | Replies and tool details are rendered as text, never as HTML | `src/assistant/react/AssistantPanel.tsx`; `test/assistant-react.test.tsx` |
| I | The API key in the page | The docs and the example proxy keep the key on a server: it listens on 127.0.0.1, takes one path from one origin, drops any key the page sends, caps bodies at 2 MB and can limit models | `examples/assistant/proxy.mjs`, `docs/assistant.md`; `test/assistant-adapters.test.ts` |

**Residual risk.** A model can be steered by text in what it reads and can
propose any valid scenario: the user's review of the proposal is the
control. A key typed into a page is visible to that browser and its
extensions. The proxy is an example, not a hardened server: any process
that can reach it spends from the key, so put it behind your own sign-in
before anyone else can reach it. What the host's `chat` function sends to a
model provider (the scenario, the conversation) is the host's choice.

## Optional peer packages

three.js, React, react-three-fiber, node-opcua, web-ifc, koffi, a path tracer and
a splat renderer are optional peer dependencies, imported only by the entry
points that need them (`package.json`). The user installs them and keeps
them up to date; they are not in openflow3d's SBOM (`scripts/sbom.mjs`,
`test/security-evidence.test.ts`). openflow3d has no runtime dependencies.

**Residual risk.** A flaw in a peer package (glTF, IFC or OPC UA parsing in
particular) is reported to that project, but reaches openflow3d's users:
keep peers current, and parse models and IFC files from untrusted sources
in a worker or a process you can stop.

**Binary FMUs.** `loadFmu` (`openflow3d/cosim/node`) runs another tool's
FMU binary through koffi, a foreign function interface: that is native code
in the Node process with all of its rights, and no check of openflow3d's
can contain it. It refuses unless the caller passes
`allowNativeCode: true`; the zip is unpacked with path, link and size
checks and modelDescription.xml is read without a document type
declaration, but those guard only the unpacking. Treat an FMU as a program:
load only FMUs from sources you trust, or run it in a separate process or
container coupled over JSON-RPC (docs/cosim.md, "Binary FMUs").

## The npm release path

- **Assets:** the `openflow3d` package on npm and the trust of everyone who
  installs it; the release's provenance and SBOM.
- **Boundaries:** a push of a `v*` tag; the `Publish` workflow's runner;
  npm's trusted-publisher check of the OIDC token.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| S | A stolen npm token publishing a version | No long-lived token exists: npm Trusted Publishing (OIDC) accepts only the `publish.yml` workflow of this repository; only the publish job gets `id-token: write` | `.github/workflows/publish.yml`, `scripts/check-workflows.mjs`; `test/security-evidence.test.ts` |
| T, R | A package that does not match the source | `--provenance`: a signed, publicly logged statement of the repository, commit and run (`npm audit signatures`); the tag must match `package.json`; `npm run check` passes first | `.github/workflows/publish.yml`; `test/security-evidence.test.ts` |
| T | Hidden dependencies | A CycloneDX SBOM made before the publish, attached to the draft GitHub release by a separate job that runs no project code; CI makes it on every pull request | `scripts/sbom.mjs`, `.github/workflows/publish.yml`, `.github/workflows/ci.yml`; `test/security-evidence.test.ts` |
| T | Publishing to the wrong dist-tag | A release goes to `latest`, a release candidate to `next`, or to the dist-tag in the repository variable `NPM_PRERELEASE_TAG` (set to `latest` since rc.9), which may only be `next` or `latest`. Variables are not secrets; only maintainers can set them | `.github/workflows/publish.yml` |

**Residual risk.** The publish jobs run in protected environments
(`npm-publish` for `v*` tags, `pypi-publish` for `gym-v*`) that a maintainer
approves run by run, and a tag ruleset lets only maintainers create release
tags and nobody move or delete them; these are repository settings, so an
administrator can still change them. The publish job runs `npm ci` and
`npm run check` while it holds the OIDC token, so a compromised dev
dependency (pinned by the lockfile's integrity hashes; Dependabot proposes
updates weekly and security fixes as they are published) could publish in
its name. The publish job uses the npm that Node 24 ships, checked to be at
least 11.5.1, rather than installing one.

## CI and the repository

- **Assets:** the repository, its Actions token, the Pages site.
- **Boundaries:** pull requests from forks; third-party actions.

| STRIDE | Threat | Mitigation | Where |
|---|---|---|---|
| E | A fork's pull request running with write access or secrets | No workflow uses `pull_request_target`; top-level permissions are read-only and writes are granted per job; no `run` step pastes untrusted event text into the shell | `scripts/check-workflows.mjs`, `.github/workflows/ci.yml`; `test/security-evidence.test.ts` |
| T | A moved tag in a third-party action | Every action is pinned to a full commit SHA with its version in a comment; Dependabot proposes updates weekly | `.github/dependabot.yml`, `scripts/check-workflows.mjs`; `test/security-evidence.test.ts` |
| R | No outside view of these practices | The OpenSSF Scorecard runs on every push to main, weekly and on branch-protection changes, uploads its findings to code scanning and publishes the score shown by the README badge | `.github/workflows/scorecard.yml`; `test/security-evidence.test.ts` |
| I | Secrets in the image or the package | `.dockerignore` and the package's `files` list keep `.env`, `.npmrc` and keys out | `.dockerignore`, `package.json`; `test/batch-jobs.test.ts` |

**Residual risk.** CI installs dev dependencies with their install scripts
on every pull request; the job's token is read-only and holds no secrets,
but a compromised dev dependency runs there. The project has one
maintainer, who merges their own pull requests after the checks pass, so
there is no second reviewer on a change.

**Repository settings (OpenSSF Scorecard).** Scorecard
needs no secret and no setting: it runs with the default token, and code
scanning accepts its SARIF on a public repository. The repository settings
behind its Branch-Protection check, set by the maintainer (rulesets, so the
default token can read them; classic branch protection would need an extra
token, `repo_token`):

- **`main`:** changes only through pull requests whose CI checks pass; no
  force pushes, no deletion.
- **Release tags (`v*`, `gym-v*`):** only maintainers create them; nobody
  moves or deletes them.
- **Protected environments for the publish jobs** (`npm-publish`,
  `pypi-publish`): limited to their tags, with a required reviewer, so each
  publish waits for a person; npm's and PyPI's trusted publishers can be
  limited to them too.
- **Immutable releases:** a published release's tag and files can't change.

Checks that stay low for a one-maintainer project: **Code-Review** (needs a
second person approving pull requests), **Contributors** (people from more
than one organisation), **Maintained** (counts from 90 days after the
repository was made) and **CII-Best-Practices** (the maintainer signs up at
bestpractices.dev).

## Keeping this page true

When a surface is added or a limit changes, update SECURITY.md and this
page together. `test/security-evidence.test.ts` checks that every
repository path named here exists and that the Scorecard workflow stays
pinned and least-privilege; the tests named in each table check the
mitigations themselves.
