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
parsing, and the MCP server (path sandbox, resource limits; see below).

## The local servers

openflow3d ships two stdio servers. Neither opens a network port: each talks to
the one process that started it, over stdin and stdout.

### MCP server (`openflow3d-mcp`)

Made for an AI assistant, so treat every argument as untrusted input.

- **Files it reads.** A tool's `path` argument can name only a `.json` file
  under the server's working directory. Links are resolved first, so a link
  can't point outside it, and `..` and absolute paths outside it are refused.
  "Outside" and "missing" give the same message, so nothing outside can be
  probed. An error never quotes the file's text. Apart from that, the server
  reads only its own code and the built library.
- **What it writes.** Nothing. It makes no network requests.
- **Input checks.** Every argument is checked against the tool's schema. A
  `__proto__` key anywhere is refused, and so are `__proto__`, `constructor`
  and `prototype` in a variable name or path. The scenario is validated before
  it runs.
- **Resource limits.** Each limit can be changed with an environment variable
  (see "Limits per call" in [docs/ai.md](docs/ai.md)):

  | Limit | Default | Variable |
  |---|---|---|
  | Simulated seconds per run | 7 days | `OPENFLOW3D_MCP_MAX_DURATION` |
  | Seeds, runs and points per call | 100, 2000, 200 | `OPENFLOW3D_MCP_MAX_SEEDS`, `_RUNS`, `_POINTS` |
  | `agent_step` actions | 100000 | `OPENFLOW3D_MCP_MAX_ACTIONS` |
  | Wall-clock time per call (the worker is terminated and the call errors) | 600 s | `OPENFLOW3D_MCP_MAX_SECONDS` |
  | Heap per worker thread | 2048 MB | `OPENFLOW3D_MCP_MAX_MEMORY_MB` |
  | Tasks working at once | 32 | `OPENFLOW3D_MCP_MAX_TASKS` |
  | Request size | 32 MB | `OPENFLOW3D_MCP_MAX_REQUEST_MB` |
  | Request nesting depth | 64 | `OPENFLOW3D_MCP_MAX_DEPTH` |

  Scenario tools run on worker threads, never on the thread that reads the
  protocol, so `ping` and cancels are still answered. A scenario that makes
  events without end, such as a source with a rate of 1e12 or a zero interval,
  is stopped by the wall-clock limit. A call that runs out of its worker's
  heap fails on its own, and the worker is replaced. Finished tasks expire
  after an hour, and at most the newest 256 are kept.

### Environment server (`openflow3d-env`)

This server is for a training process you run yourself, such as the Python
gym in `python/`. It trusts its client.

- **Files it reads.** A `scenario` given as a string is read as a JSON file
  path relative to the working directory. Any file the process can read is
  allowed (there is no sandbox), but its text is never quoted in an error.
- **What it writes.** Nothing. It makes no network requests.
- **Input checks.** `__proto__` keys are refused, as above.
- **Limits.** There is no wall-clock or event budget per request; the
  scenario limits (`SCENARIO_LIMITS`) still apply. Don't connect it to input
  you don't trust. If you need the env server to take untrusted scenarios, run
  it in a separate process with its own operating-system limits (for example
  `ulimit` or a container).

The MCP server reads only the `OPENFLOW3D_MCP_MAX_*` variables above; the environment server reads none.
