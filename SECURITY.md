# Security policy

## Supported versions

| Version | Security fixes |
|---|---|
| 1.x: the newest release, 1.2.0 (`npm install openflow3d@latest`) | Yes |
| Older 1.x releases and the 1.0.0 release candidates | No: update to the newest |
| 0.x | No |

From 1.0.0 on, fixes go into the newest 1.x release. A fix is released as a
new version; versions on npm are never changed in place.

## Reporting a vulnerability

Report vulnerabilities privately with GitHub's private vulnerability
reporting: the repository's
[Security tab, "Report a vulnerability"](https://github.com/davidscotttufts/openflow3d/security/advisories/new).
Please don't open a public issue, discussion or pull request for one. For
help that is not about a vulnerability, see [docs/support.md](docs/support.md).

Include:

- the openflow3d version (`npx openflow3d --version`), Node or browser
  version, and operating system;
- what an attacker can do, and what they need first (a scenario file you
  open, a link you click, access to the MQTT broker, a local account);
- steps or a scenario, link or message that reproduces it. Runs are
  deterministic, so a scenario, seed and time usually pin it down.

## What happens next

openflow3d is maintained on a best-effort basis, so these are targets, not
guarantees, in working days (Monday to Friday, excluding public holidays) from
your report:

| Step | Target |
|---|---|
| Acknowledge your report | 3 working days |
| Assess it: confirm or not, and a severity | 10 working days |

Severity follows the GitHub advisory scale (CVSS). Once a report is confirmed,
the target for a released fix or a documented mitigation is:

| Severity | Fix or mitigation, in calendar days from confirming it |
|---|---|
| Critical | 7 days |
| High | 30 days |
| Medium | 90 days |
| Low | The next planned release |

You hear from us at each step, and when a target slips, with the reason and
a new date.

## Disclosure

Disclosure is coordinated. Please keep the details private until a fixed
version is out, or for 90 days from your report, whichever comes first; tell
us if you need it sooner. When the fix is released, a GitHub security
advisory is published (with a CVE, requested through GitHub, for anything
above Low), the CHANGELOG names the fixed version, and you are credited unless
you prefer not to be. If a vulnerability is being exploited, a mitigation may
be published before the fix.

## Threat model

[docs/threat-model.md](docs/threat-model.md) goes through each surface below
(untrusted scenarios and links, the MCP server, live data and the bridges,
fleet write-back, bundles, shared viewing, the studio, the assistant panel,
optional peer packages, the release path and CI): what is at stake, where
the trust boundaries are, the threats, the code and tests that stop them,
and the risks left to whoever deploys openflow3d.

## Scope

In scope:

- The npm package `openflow3d`: the library and all its entry points, the
  command-line tools (`openflow3d`, `openflow3d-mcp`, `openflow3d-env`,
  `openflow3d-share`), the pages `openflow3d build` writes and the standalone
  scripts in `dist/standalone`.
- The site at `https://davidscotttufts.github.io/openflow3d/`, including the
  hosted viewer for scene links.
- The Python wrapper in `python/openflow3d-gym`.
- How releases are made: the workflows in `.github/workflows`, npm
  provenance and the SBOM (see below).

Of most interest: the offline scene builder and embed runtime (CSP, scenario
injection into generated HTML), the embed postMessage protocol,
scenario/glTF parsing, the MCP server (path sandbox, resource limits; see
below), the hosted viewer for scene links (below), live controller data and
the bridges (below), and the shared viewing relay and protocol (below).

Not in scope:

- Vulnerabilities in other projects, such as three.js, React and the other
  optional peer dependencies, Node or a browser: report those to their
  maintainers. Do tell us if openflow3d's use of one makes it exploitable.
- A valid but heavy scenario that loads a tab or a process within the limits
  documented below; that is the stated worst case.
- What the documented trust boundaries already allow: `openflow3d-env`
  trusts its client, and whoever can publish to a live feed controls what a
  mirrored view shows (see below).
- Attacks that need control of the machine, the user's account or the
  working directory first; social engineering; scanner reports without a
  demonstrated impact.
- Whether a model's figures are right: that is a bug, not a vulnerability.

## Verifying a release

Every version on npm is published by the repository's `Publish` workflow
(`.github/workflows/publish.yml`) from a version tag, with no long-lived npm
token: npm Trusted Publishing (OIDC).

**Provenance.** The package is published with `--provenance`, so npm keeps a
signed statement, logged in the public Sigstore transparency log, of which
repository, commit and workflow run built it. To check the packages a project
installed, in that project:

```sh
npm install openflow3d@latest
npm audit signatures
```

It counts the installed packages with verified registry signatures and with
verified attestations (openflow3d is one of the attested ones), and fails if
any signature or attestation is invalid. The package page on
npmjs.com shows the same under "Provenance", with links to the commit and the
run; `npm view openflow3d@<version> dist.attestations` shows where the
attestations are.

**SBOM.** Each GitHub release has `openflow3d-<version>.cdx.json` attached: a
CycloneDX software bill of materials of what installing that version brings
in, made by `npm sbom` from `package-lock.json` just before the publish. The
`Publish` workflow creates the GitHub release as a **draft** with the SBOM
attached, and the maintainer publishes it after checking it, so the release
and its SBOM are public from then on; a draft is not visible to others, and
`gh release download` can't see it. Until then, the same file is the `sbom`
artifact of the tag's `Publish` run (kept 90 days, set in publish.yml
rather than left to the repository's default retention), which anyone signed in to GitHub can download:
`gh run download <run-id> --repo davidscotttufts/openflow3d --name sbom`, with
the run id from `gh run list --repo davidscotttufts/openflow3d --workflow publish.yml`. It
leaves out dev dependencies and the optional peer dependencies (three.js,
React, react-three-fiber and any other optional peer), which you install
yourself. openflow3d has no runtime dependencies today, so the SBOM lists the
package alone. To make it yourself from a tag, and compare:

```sh
gh release download v<version> --repo davidscotttufts/openflow3d --pattern '*.cdx.json'
git checkout v<version> && node scripts/sbom.mjs -o mine.cdx.json
```

Apart from the timestamp, serial number and npm version, the two should be
the same. CI makes the SBOM on every pull request, so a change that would
break it fails there. Releases tagged before this was added have provenance
but no SBOM attached.

**The package and its signed provenance on the release.** From the release
after 1.0.0-rc.9 (and added to 1.0.0-rc.9 by hand), each GitHub release also
has:

- `openflow3d-<version>.tgz`: the package exactly as npm serves it (the
  workflow checks it against npm's recorded `dist.integrity`);
- `openflow3d-<version>.npm-provenance.sigstore.json`, and the same bundle as
  `openflow3d-<version>.intoto.jsonl`: npm's signed SLSA provenance for that
  tarball (the one `npm audit signatures` checks; its subject is the
  tarball's sha512);
- `openflow3d-<version>.tgz.sigstore.json` (from the release after
  1.0.0-rc.9): GitHub's signed build provenance for the same tarball, which
  the GitHub CLI checks:

```sh
gh release download v<version> --repo davidscotttufts/openflow3d --pattern 'openflow3d-*.tgz*'
gh attestation verify openflow3d-<version>.tgz --repo davidscotttufts/openflow3d
```

**The workflows.** Every action in `.github/workflows` is pinned to a full
commit SHA, each workflow's top-level permissions are read-only, write access
is granted per job (only the publish job gets an OIDC token for npm; only the
job that attaches the SBOM can write to the repository, and it runs no
project code), and no workflow uses `pull_request_target`.
`node scripts/check-workflows.mjs` checks this, and CI runs it on every pull
request. The OpenSSF Scorecard (`.github/workflows/scorecard.yml`) checks
these practices from outside on every push to main and weekly; its score is
public at scorecard.dev and in the README badge.

## Scene links and the hosted viewer

`show_scenario` returns a link to
`https://davidscotttufts.github.io/openflow3d/view.html` with the scenario in
the URL fragment (`#s1=…&v=…`, see [docs/ai.md](docs/ai.md)). Anyone can make
such a link, so the page treats the fragment as untrusted input:

- The fragment is read only in the browser; browsers never send it to the
  site. The page makes no network requests (`default-src 'none'`,
  `connect-src data: blob:`, inline script only, the same policy as built
  pages).
- Before anything runs it refuses: more than 32,768 characters of data; data
  that unpacks to more than 1 MiB (unpacking stops at the cap, so a deflate
  bomb can't fill memory); characters outside base64url; bytes that are not
  UTF-8; JSON that does not parse, or has a `__proto__` key anywhere
  (`constructor` and `prototype` are ordinary keys, since a waypoint may be
  called that, and round-trip); fields other than the title (at most 200
  characters) and the scenario; a scenario `validateScenario` refuses,
  limits included (`SCENARIO_LIMITS`); and a scenario over the link work
  budget (`LINK_BUDGET`). A format it does not know is named.
- Everything shown from a link (the title, error messages that quote node
  ids) is set as text, never parsed as HTML. Links never carry models, files
  or view code.
- The worst a valid but heavy scenario can do is load the tab of whoever
  opens it, as any scenario file can.
- A link carries the whole scenario: passing it on shares the scenario.

## Live controller data (`openflow3d/live`)

`LiveConveyor` reads what a site's PLC gateway or MQTT bridge publishes
([docs/live-conveyor.md](docs/live-conveyor.md)). Treat that feed as untrusted:
anyone who can publish on the topics can send it anything.

- **What it does with a message.** Only what the message kinds allow, to the
  simulation in the page or process: in mirror mode, take equipment down or
  bring it back, put loads on, move or remove them from conveyors, and choose
  the exit a load takes; in shadow mode, nothing but record and compare. It
  never writes files, never makes network requests and never publishes
  (`connectMqtt` is read-only). Text from a message (a reason, an id) is kept
  as data; the example page sets it as text, never as HTML.
- **Input checks.** Each message is checked in full before anything changes:
  its fields and their types, one of `tag`, `node` or `counter`, and the
  fields its kind takes; an unknown field (including `__proto__`) is refused.
  Only a message's own fields are read, and tag, state, reason, exit and
  destination codes are looked up as own keys or in maps, never on a
  prototype. Ids must name something in the model or the mapping.
- **Bad input.** Nothing is thrown: a message is counted as `invalid`,
  `unknown`, `duplicate`, `outOfOrder`, `dropped`, `conflict` or `tooLarge`,
  and the newest 100 are kept with their reason. A reason quotes a value from
  the message only once it has passed its length check (at most 200
  characters), and an unknown field's name cut to 50.
- **Limits** (`CONTROLLER_LIMITS`): 65,536 characters or bytes of JSON per
  payload, checked before parsing; 1,000 messages per batch; 200 characters per
  id and 500 per reason; 32 keys in `info`; 64 sources at once (`maxSources`);
  10,000 plant load ids and 10,000 pending decisions followed (`maxLoads`, the
  oldest forgotten); 100 problems and 1,000 alarms kept. A mapping file holds
  at most 10,000 tags, and is checked against the model when a `LiveConveyor`
  is made; a recording at most 1,000,000 records. Over MQTT, `connectMqtt`'s
  own cap (16 MiB a packet) applies first.
- **What a sender can still do.** Within the limits, a sender can make the
  mirrored view show what it likes (equipment down, loads where there are none)
  and raise or hide shadow-mode alarms: the model can only be as right as the
  feed. Secure the broker (credentials, topic permissions, TLS) and keep
  publish rights to the gateways.

### Warehouse event feeds (`LiveSite`, `webhookReceiver`, `dropFolderWatcher`)

`LiveSite` (`openflow3d/operations`) takes events from a site's warehouse,
yard or labour system ([docs/live-site.md](docs/live-site.md)). Treat the feed
as untrusted, as above.

- **What it does with an event.** It changes only its own record of the site
  (trucks, doors, orders, tasks, shifts, stock), which the screens show and
  forecasts start from. It never writes files, never makes network requests,
  and runs a model only when a forecast is asked for. Text from an event is
  kept as data; the example page sets it as text, never as HTML.
- **Input checks and bad input.** As for controller messages: each event is
  checked in full first, only own fields are read, unknown fields are refused,
  codes are looked up as own keys; nothing is thrown, and an event is counted
  as `invalid`, `unknown`, `duplicate`, `late`, `conflict`, `tooLarge` or
  `dropped`, with the newest 100 kept.
- **Limits** (`WMS_LIMITS`): 65,536 characters or bytes of JSON per payload,
  checked before parsing; 1,000 events per batch; 200 characters per id;
  100 sources, 100,000 orders, 10,000 tasks under way, 10,000 places and items
  per place, 10,000 people; a CSV file at most 8 MiB and 100,000 rows; a
  mapping at most 100,000 codes; a recording at most 1,000,000 records.
- **The webhook** (`webhookReceiver`, Node) listens on 127.0.0.1 unless told
  otherwise, refuses a request without the token (`Authorization: Bearer`, at
  least 16 characters, compared in constant time) before reading its body,
  refuses bodies over `maxBytes` (65,536) or `maxCsvBytes` (8 MiB) by their
  stated length and again as they come, and gives a sender `timeout` ms (10 s).
  It speaks plain HTTP: put it behind a proxy that does TLS if it must be
  reached from another computer, and keep the token out of code and logs.
- **The drop folder** (`dropFolderWatcher`, Node) only reads, only files whose
  names match (`.csv`), each once, up to `maxBytes` (8 MiB). Anyone who can
  write into the folder can feed the site: keep its permissions to the system
  that drops the files.


### Fleet write-back (`openflow3d/fleet-control`)

This is the one part of the library that can send commands to equipment: VDA
5050 orders and instant actions to vehicles ([docs/fleet-control.md](docs/fleet-control.md)).
It is built and tested only against simulated vehicles and a local test broker.

- **Off by default.** Nothing is published unless the host sets both
  `enabled: true` and `mode: 'live'`; the default is a dry run that only logs.
  `openflow3d fleet-control` refuses `--live` without
  `--i-understand-this-moves-real-vehicles`.
- **Guards.** An allow-list of serial numbers, a required geofence, rate,
  length, horizon, speed and edge-length limits, a watchdog that holds a
  vehicle on lost state, an emergency stop, an error or a rejected order, a
  stop switch, an optional approval hook, no retries, and an audit log of
  every message sent or not.
- **What it trusts.** Vehicle `state` and `connection` messages decide when a
  vehicle is held or idle: anyone who can publish on those topics can hold a
  vehicle or make it look idle. Secure the broker (credentials, topic
  permissions, TLS), keep publish rights on `order` and `instantActions` to
  this controller, and on `state` to the vehicles.
- **Not a safety system.** It does not replace the vehicles' own safety
  systems or the site's fleet manager. Real use needs the site owner's
  approval and follows the site's safety rules.

### Controller bridges (`openflow3d/live/node`)

The Modbus TCP poller, the OPC UA PubSub bridge and the OPC UA client
([docs/live-bridges.md](docs/live-bridges.md)) read controllers on a plant
network.

- **Read-only.** The Modbus poller sends only function codes 1 to 4 (read
  coils, discrete inputs, holding and input registers); the function that
  builds requests throws for any other, so no setting in a bridge map can make
  it write a coil or a register. The OPC UA bridge only subscribes
  (`connectMqtt` never publishes). The OPC UA client only browses, reads and
  subscribes: it has no code path to the Write, Call, HistoryUpdate or node
  management services. None of them changes anything on the plant.
- **What it trusts.** A PLC's replies and a publisher's messages are input: a
  Modbus frame must have protocol id 0, a length within the 260-byte frame,
  the transaction id, unit and function code of the request and the right
  byte count, or the connection is closed and opened again; a late reply is
  dropped. PubSub payloads are checked before use (at most 1 MiB of JSON,
  1,000 DataSetMessages, 10,000 fields, names of at most 200 characters, own
  keys only, a value nested no deeper than a DataValue holding a Variant),
  and what cannot be read is counted, never thrown. Messages made
  from them are checked with `checkControllerMessage` before they are sent.
- **Exposure.** Modbus TCP has no authentication or encryption: run the bridge
  on the plant network or behind a tunnel, and point it only at devices you
  are allowed to read. `SimulatedModbusPlc` (for tests and examples) listens on
  127.0.0.1 by default and answers only reads; do not expose it. A poll every
  `every` seconds (at least 0.01) with one request in flight keeps the load
  on a PLC bounded; choose `every` to suit the device.
- **OPC UA security and credentials.** Use a security policy
  (`Basic256Sha256` or an AES policy) with `SignAndEncrypt` on a plant
  network; `None` is for tests. The client checks the server's certificate
  against its trust list and refuses an unknown one unless
  `trustUnknownServer` (tests only) is set. User names, passwords and keys are
  passed by the host, never kept in a bridge map or an endpoint URL (both are
  refused), kept off the bridge object, and taken out of any status line,
  problem or error; on the command line they come from a file or
  `OPENFLOW3D_OPCUA_PASSWORD`, and `--password` is refused. The client uses
  the optional package node-opcua, which the user installs and keeps up to
  date; openflow3d pins the version it is tested with as a devDependency.

### Plant emulator (`openflow3d/emulate`)

The plant emulator ([docs/emulate.md](docs/emulate.md)) is a test tool for
virtual commissioning: the model plays the plant for control code under test.
It is a network server that accepts writes, so it must never be pointed at,
or reachable from, a plant network.

- **Listening.** `ModbusEmulatorServer` and `openflow3d emulate` listen on
  127.0.0.1 unless given another address, and the command warns when it is
  not this machine only. `allow` limits which client addresses may connect;
  at most 8 connections (`maxConnections`) and 64 KiB waiting per connection
  (`maxBuffered`) by default.
- **What a client can do.** Read every served value and write the commands in
  the map, which move only the model in that process. A write to any other
  address is refused (exception 2), and a step request is capped
  (`maxSteps`, default 6000 steps). There is no authentication: anyone who
  can connect can drive the model.
- **What it trusts.** Requests are checked against the protocol's limits (a
  frame of at most 260 bytes with protocol id 0, quantities and byte counts
  that match); a frame that breaks them closes the connection. Commands over
  MQTT are checked as the PubSub bridge checks fields, and what cannot be
  read is counted, never thrown.
- **It writes.** `ModbusClient` in this entry point, used by the example
  control program and the tests, reads only unless made with
  `allowWrite: true` (fixed when it is made); then it can send write requests
  (function codes 5, 6, 15 and 16) to any Modbus TCP server it is given. Use
  that only against the emulator. The live bridges of `openflow3d/live/node` stay read-only.

## The local servers

openflow3d ships two stdio servers. Neither opens a network port: each talks to
the one process that started it, over stdin and stdout. (The relay for shared
viewing, `openflow3d-share`, is a network server: see its own section below;
so is the studio, `openflow3d studio`, on 127.0.0.1: see the last part of this one.)

### MCP server (`openflow3d-mcp`)

Made for an AI assistant, so treat every argument as untrusted input.

- **Files it reads.** A tool's `path` argument can name only a `.json` file
  under the server's working directory. Links are resolved first, so a link
  can't point outside it, and the file a link leads to must itself be a `.json`
  file (a link `a.json` to `.env` is refused), and `..` and absolute paths outside it are refused
  (a name inside it that only starts with two dots, such as `..notes/a.json`,
  is inside and can be read).
  "Outside" and "missing" give the same message, so nothing outside can be
  probed. A file that does not hold a scenario (an object with `version` and a
  `nodes` list) is refused without listing its keys, and so is an
  `operationsPath` file that does not hold operations (an object with an
  `operations` key), and `diff_scenarios`
  validates both sides as scenarios, so no tool returns the content of another
  `.json` file under the working directory. `list_scenarios` reads `.json`
  files under it (not through links, not in dot folders or `node_modules`, at
  most 2000 files of up to 4 MB) to validate them, and returns only the paths
  of valid scenarios. An error never quotes the text of a file that does not hold
  a scenario or operations; for one that does (an object with `version` and `nodes`, or
  for `operationsPath` an object with `operations`), validation errors can name
  its keys and quote its values, as `show_scenario` returns a valid one whole.
  So don't keep secrets in a `.json` file of that shape under the working directory. Apart from that, the server
  reads only its own code and the built library.
- **What it writes.** Only `build_scene_page`'s pages, and only to
  `scenes/<name>.html` in the working directory. `name` is 1 to 64 letters,
  digits, `-` and `_`, so it can't name another folder or extension (a
  scenario is `.json`, never replaced). `scenes` must be a plain folder: a
  link or a file there is refused, never followed or replaced, and it is
  created (one level) only if missing. Each page this tool writes carries
  its own mark (`<meta name="openflow3d-mcp-page">`) with a token for the
  `scenes` folder and a SHA-256 of the rest of the page. An existing file is
  replaced only if it is a plain file (not a link) whose mark names this
  folder and whose content still matches the hash, so a page made by
  `openflow3d build`, a page edited by hand (even one character), a page this
  tool wrote in another folder and copied in, and any other file of the
  user's are never overwritten. The
  page is written to a new temporary file (exclusive create) and renamed
  into place. One server process writes at most 20 pages
  (`OPENFLOW3D_MCP_MAX_PAGES`), and a page may weigh at most 2 MiB. The page
  is the same as `openflow3d build`'s: the scenario is embedded as escaped
  JSON, its title HTML-escaped, and its content security policy allows no
  network access. `resources/read` serves back only the pages written in
  the same session, and only while each is still a plain file in `scenes/`
  (a page replaced by a link is refused, as the write refuses it). It makes no network requests (the link `show_scenario`
  returns is made locally; nothing is sent to the site).
- **Input checks.** Every argument is checked against the tool's schema at
  every depth (required keys, types, enums, unknown keys where the schema
  allows none, such as a `prove_scenario` reference), including the keys
  inside variants, decision variables and `costs`. A
  `__proto__` key anywhere is refused, and so are `__proto__`, `constructor`
  and `prototype` in a variable name or path. The scenario is validated before
  it runs. Count limits below must be whole numbers, or the server does not
  start, with a one-line message naming the variable.
- **Malformed input.** A line that is not JSON, not JSON-RPC, nested too deep
  or over the size limit gets a JSON-RPC error and the server carries on. The
  size limit is checked as the bytes arrive: a line over it is counted, never
  held in memory, so even a line of gigabytes with no newline gets the error
  instead of ending the process.
- **Resource limits.** Each limit can be changed with an environment variable
  (see "Limits per call" in [docs/ai.md](docs/ai.md)):

  | Limit | Default | Variable |
  |---|---|---|
  | Simulated seconds per run (the `duration` or `horizon` argument, or the scenario's own `duration`, in every run tool) | 7 days | `OPENFLOW3D_MCP_MAX_DURATION` |
  | Seeds, runs and points per call | 100, 2000, 200 | `OPENFLOW3D_MCP_MAX_SEEDS`, `_RUNS`, `_POINTS` |
  | `agent_step` actions | 100000 | `OPENFLOW3D_MCP_MAX_ACTIONS` |
  | Wall-clock time per call (the worker is terminated and the call errors) | 600 s | `OPENFLOW3D_MCP_MAX_SECONDS` |
  | Heap per worker thread | 2048 MB | `OPENFLOW3D_MCP_MAX_MEMORY_MB` |
  | Tasks working at once (task-mode calls only) | 32 | `OPENFLOW3D_MCP_MAX_TASKS` |
  | Plain tool calls waiting for a worker or running at once (one more gets JSON-RPC error `-32000`) | 32 | `OPENFLOW3D_MCP_MAX_CALLS` |
  | Request size (bytes of UTF-8, not counting the newline or a `\r` before it) | 32 MB | `OPENFLOW3D_MCP_MAX_REQUEST_MB` |
  | Request nesting depth | 64 (at most 10000) | `OPENFLOW3D_MCP_MAX_DEPTH` |
  | Pages written by `build_scene_page` per session | 20 | `OPENFLOW3D_MCP_MAX_PAGES` |

  Scenario tools run on worker threads, never on the thread that reads the
  protocol, so `ping` and cancels are still answered. A scenario that would run
  for hours, such as a time step of 0.0001 s over a week, is stopped by the
  wall-clock limit (a rate over 1,000,000 per hour or a zero interval is refused
  by validation before it runs). A call that runs out of its worker's
  heap fails on its own, and the worker is replaced. Finished tasks expire
  after an hour, and at most the newest 256 are kept (eight per allowed task
  when `OPENFLOW3D_MCP_MAX_TASKS` is over 32). Calls that wait hold their
  arguments in memory, so the two caps bound that memory: at most
  (tasks + calls) × request size, 64 × 32 MB with the defaults. Lower
  `OPENFLOW3D_MCP_MAX_CALLS` or `OPENFLOW3D_MCP_MAX_REQUEST_MB` to lower it.
  `scenario_schema` and `list_policies` answer at once on the main thread and
  are not counted.

### Environment server (`openflow3d-env`)

This server is for a training process you run yourself, such as the Python
gym in `python/`. It trusts its client.

- **Files it reads.** A `scenario` given as a string is read as a JSON file
  path relative to the working directory (so is an `operations` path, in
  `create` and `evaluate`). Any file the process can read is allowed (there is
  no sandbox), but only a regular file, up to the request-size limit
  (`OPENFLOW3D_ENV_MAX_REQUEST_MB`, 32 MB): a device such as `/dev/zero`, a
  pipe or a folder is refused before anything is read, and so is a larger
  file. An error about the file never quotes its
  text: a file that can't be read or isn't JSON is named, nothing more, and a
  JSON file that isn't a valid scenario gets the usual validation messages,
  which name the paths at fault (such as `$.password: unknown field`) but not
  the values.
- **What it writes.** Nothing. It makes no network requests.
- **Input checks.** `__proto__` keys are refused, as above. A line that isn't
  a JSON object, or whose `params` aren't an object, gets an error reply and the
  server carries on. It reads lines with the same bounded reader as the MCP
  server, so a line over the size limit gets an error reply too, however long
  it is.
- **Resource limits.** Each can be changed with an environment variable; a bad
  value stops the server at start with a message:

  | Limit | Default | Variable |
  |---|---|---|
  | Environments open at once | 256 | `OPENFLOW3D_ENV_MAX_ENVS` |
  | Wall-clock time per request | 600 s | `OPENFLOW3D_ENV_MAX_SECONDS` |
  | Heap of the worker thread that holds the environments | 2048 MB | `OPENFLOW3D_ENV_MAX_MEMORY_MB` |
  | Request size (one line, in UTF-8 bytes; only this much of a line is kept, so a longer one, of any size, gets an error reply) | 32 MB | `OPENFLOW3D_ENV_MAX_REQUEST_MB` |
  | Request nesting depth | 64 | `OPENFLOW3D_ENV_MAX_DEPTH` |

  The environments live on one worker thread. A request over the wall-clock
  limit (a scenario with a tiny time step over a long run, say), or one that runs out
  of the worker's heap, stops that worker. The request gets an error that says
  so and lists the environments that closed with it, and the next request
  starts a fresh worker. Environment ids are never reused. The scenario limits
  (`SCENARIO_LIMITS`, such as 30 days per run) apply as well. Files are still
  not sandboxed, so don't connect the server to a client you don't trust.

The MCP server reads only the `OPENFLOW3D_MCP_MAX_*` variables above, and the
environment server only the `OPENFLOW3D_ENV_MAX_*` ones.

### The studio (`openflow3d studio`)

The studio is an HTTP server that reads and writes the scenario files of one
folder (docs/studio.md). It is meant for one person on their own machine:

- It listens on 127.0.0.1 on a free port unless `--host` and `--port` say
  otherwise (another address is warned about).
- Every `/api/` call needs the session's token: 256 random bits, made at start,
  printed in the address's `#fragment` (which browsers do not send) and sent by
  the page in the `x-studio-token` header. A call without it gets 401.
- Requests with another site's `Origin`, a cross-site `Sec-Fetch-Site`, or a
  `Host` other than the studio's own (DNS rebinding) are refused; writes need an
  `application/json` body.
- Paths are relative names of `.json` files in the folder, with no `.` or `..`
  parts and no back-slashes; a folder on the way or a file that is a link out of
  the folder is refused, and saving never writes through a link. A save writes a
  new file and renames it over the old, keeping the old one as `<file>.bak`.
- Requests and files are capped at 8 MiB, listings at 500 files, calls at 200
  seeds and 8 variants, runs at 2,000 waiting and 10 minutes each (worker
  threads, as the MCP server's).
- Pages carry a strict Content-Security-Policy (scripts and connections only to
  the studio; the 3D view frame is sandboxed and allows only its own inline
  script, by hash).

Anyone who has the address with its token, or can run code as your user, can
read and change the folder's scenario files: don't paste the address anywhere.

## Shared viewing (`openflow3d/share` and `openflow3d-share`)

Viewers watching one simulation together send each other small JSON messages
(the clock, who presents, the presenter's camera; see
[docs/share.md](docs/share.md)). Messages never carry the scenario, models or
code, only a scenario digest.

### The protocol

- **Every message is untrusted.** `parseShareMessage` checks it before
  anything is done with it: at most 4096 bytes of UTF-8 (counted before
  parsing), a JSON object of exactly one known type, every field of the right
  type and in range (times, speeds, coordinates, ids, `#rrggbb` colours, names
  of 1 to 40 characters without control characters), and no other keys, so
  `__proto__` is refused. A refused message is dropped and counted
  (`session.stats.dropped`), never answered with its content.
- **Per sender:** at most 20 messages a second (bursts of 40); at most 64 other
  viewers are tracked. Messages for another scenario are dropped, and a viewer
  that joins with another scenario is told so and leaves.
- **Trust inside a room.** Anyone in a room can see who is there and where
  they look, and in free mode control the shared clock and start presenting.
  A session judges every change by its sender's id (`from`), never by the
  `by` field, which the sender writes: in presenter mode only the presenter's
  room changes are taken, and others may only take presenting over for
  themselves; with the presenter lock (`present({ locked: true })`) not even
  that. In free mode no one can make someone else the presenter. Only the
  clock keeper's clock is taken (the presenter's in presenter mode). Refused
  attempts are dropped and counted as `notAllowed`. Versions more than
  1,000,000 ahead are refused, so one message cannot push them to the largest
  a message may carry and split the room.
- **What proves the sender.** Through the relay, `from` is proved: each viewer
  sends through its own event stream, whose token only it has, and an id
  belongs to one stream in a room (see below). So a room member cannot take
  the lock or the clock without the presenter handing it over. On a
  `BroadcastChannel` or your own channel (`callbackTransport`) nothing proves
  `from`: any participant can send as the presenter and take the lock or the
  clock. Use those only among parties that trust each other, or tie each
  connection to one id in your own server.
- **What the checks don't cover.** Ids are first come, first served: whoever
  joins first with an id (or more than 30 s after its stream ended) has it, so
  keep ids random (the default). A viewer still joining (its first two
  heartbeats) takes the first room it hears, so a member can mislead a
  newcomer, though not the others, about who presents. In free mode a hostile
  member with the smallest id keeps the clock and can ignore others'
  commands. Names are shown as text, never parsed as HTML (`attachView` uses
  the view's text markers).
- **Amplification.** Each viewer answers a newcomer's hello once, and at most
  once a heartbeat for all newcomers; the keeper answers at most a fifth of
  `limits.maxPerSecond` pings a second, and one viewer's at most every half
  heartbeat; a ping or pong for someone else isn't counted against its
  sender's rate. A presenter moving the camera in a room of 32 sends about 17
  messages a second, within the 20 allowed.

### The relay (`openflow3d-share`)

A Node server with no dependencies that passes messages between the viewers of
one room. It is the only openflow3d program that opens a network port.

- **Listens on `127.0.0.1` by default.** To reach it from other machines, put it
  behind a web server that adds TLS (docs/share.md has nginx and Caddy
  settings). Started on another address, it warns that traffic is not
  encrypted.
- **Stores nothing.** Each message is passed to the other streams in its room
  and forgotten: no history, no files, no logs of content. A viewer who joins
  later gets nothing that was sent before. Empty rooms are forgotten.
  `GET /health` shows counts only, never room names.
- **Access token (optional).** Started with `--token-file <path>` or the
  `OPENFLOW3D_SHARE_TOKEN` variable (never `--token`: command lines show in
  process lists), every request but a CORS preflight needs
  `Authorization: Bearer <token>`. A missing or wrong token gets 401 and is
  counted (`unauthorized`); `/health` needs it too. Tokens are compared as
  SHA-256 digests with `timingSafeEqual`, so the time taken doesn't depend on
  how much of a guess is right or how long it is. A token must be 16 to 1024
  visible ASCII characters; errors never quote it or the file it came from,
  and the relay warns when the file can be read by other users. A token given
  to a web page can be read by anyone who opens that page.
- **Rooms are kept apart.** A room name (1 to 64 letters, digits, `-`, `_`) is
  the only key: whoever knows it can join. Make it long and random. Each event
  stream gets a random 128-bit token; a POST must carry the token of a stream
  in the same room, and a stream may only send as the one viewer id it first
  sent as (403 otherwise). An id belongs to one stream in a room: another
  stream that sends as it gets 409 (`idTaken`), and so does one that tries
  within 30 s (`holdMs`) after that stream ends, unless it sends the ended
  stream's token as `x-share-resume` (as `relayTransport` does when it
  reconnects). So every message passed on comes from the viewer it names.
- **Every message is checked** with `parseShareMessage` and written again
  before it is passed on, so a message can't break the event stream.
- **Limits**, each a flag (`openflow3d-share --help`):

  | Limit | Default | Flag |
  |---|---|---|
  | Message size (the body is counted as it arrives; a longer one is cut off with 413) | 4096 bytes | `--max-message-bytes` |
  | Messages per second from one stream (429 over it, checked before the body is read) | 20, bursts of 40 | `--max-per-second`, `--burst` |
  | Streams in one room | 32 | `--max-per-room` |
  | Rooms at once | 256 | `--max-rooms` |
  | Streams at once | 1024 | `--max-viewers` |
  | Unsent data for one stream (a viewer that doesn't read is closed) | 1 MiB | (option `maxBuffered` of `startRelay`) |
  | Time to send the request headers and a POST body | 10 s | |

- **Cross-origin access** is allowed from any page by default
  (`Access-Control-Allow-Origin: *`; no cookies or credentials are used);
  `--allow-origin https://example.com` limits it to one origin.
- What it does not do: tell people apart (one shared token, no accounts), or limit connections per address
  (behind a proxy every connection comes from the proxy). Put those in the web
  server in front if you need them.

## Model bundles (`openflow3d/bundle`)

A bundle is signed with Ed25519 and can be encrypted with AES-256-GCM under a
random key or a key derived from a passphrase (PBKDF2-SHA256, 600,000
iterations or more). See [docs/bundles.md](docs/bundles.md).

- **Signing proves who made a bundle and that it is unchanged,** against the
  public keys the reader trusts. A changed file, digest, metadata field or
  signature is refused (`BundleTamperedError`), as is a sound signature by a key
  not trusted (`BundleUntrustedError`). Files are returned only after every
  check holds.
- **Encryption protects a model in transit and at rest, not from whoever has the
  key.** A browser that runs a model holds it in the clear and its user can read
  it. The metadata (title, author, file names, sizes, digests) is never encrypted.
- **Keys:** `openflow3d bundle keys` writes the private key readable by its owner
  only (0600) and never prints it; bundle keys go to a 0600 file, passphrases come
  from a file or `OPENFLOW3D_PASSPHRASE`, never the command line. Nothing is
  written over an existing file.
- **Pages** (`openflow3d build --bundle`) ask for the key in a form on the page:
  it is not put in the address, not stored and not sent (the page may make no
  network requests). The page checks the bundle against the key built into it;
  anyone who can change the page can change that key, so deliver the page over
  a channel you trust.
- **Server-run mode** (`examples/server-run/`) is the only mode that keeps the
  model from the viewer: it sends positions and KPI values only. It listens on
  `127.0.0.1` by default, refuses any other address without an access token
  (compared as SHA-256 digests with `timingSafeEqual`), and limits viewers at
  once and the length of each run. Put it behind TLS when it is reached over a
  network.
