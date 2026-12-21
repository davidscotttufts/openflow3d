# Security policy

## Supported versions

Security fixes go into the latest 1.x release candidate or release.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's
[security advisories](https://github.com/davidscotttufts/openflow3d/security/advisories/new),
not in a public issue. Include the version, a description, and steps or a scenario
file that reproduces it. You should get a reply within a week.

Areas of most interest: the offline scene builder and embed runtime (CSP, scenario
injection into generated HTML), the embed postMessage protocol, scenario/glTF
parsing, the MCP server (path sandbox, resource limits; see below), and the
hosted viewer for scene links (below).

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

## The local servers

openflow3d ships two stdio servers. Neither opens a network port: each talks to
the one process that started it, over stdin and stdout.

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
  `nodes` list) is refused without listing its keys, and `diff_scenarios`
  validates both sides as scenarios, so no tool returns the content of another
  `.json` file under the working directory. `list_scenarios` reads `.json`
  files under it (not through links, not in dot folders or `node_modules`, at
  most 2000 files of up to 4 MB) to validate them, and returns only the paths
  of valid scenarios. An error never quotes the text of a file that does not hold
  a scenario; for one that does (an object with `version` and `nodes`), validation
  errors can quote its values, as `show_scenario` returns a valid one whole. Apart from that, the server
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
  path relative to the working directory. Any file the process can read is
  allowed (there is no sandbox). An error about the file never quotes its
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
