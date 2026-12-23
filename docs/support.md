# Support

openflow3d is open source (Apache-2.0) and supported by its community, on a
best-effort basis. There are no response times for questions and bugs, and
no guarantee that a given request is taken up. Security reports are the
exception: they have response targets, in [SECURITY.md](../SECURITY.md).

Paid support, such as a support contract, guaranteed response times or a
hosted service, is not currently offered.

## Where to ask

| You have | Go to |
|---|---|
| A bug: something crashes, or behaves differently from the docs | [A bug report](https://github.com/davidscotttufts/openflow3d/issues/new?template=bug.yml) |
| An idea for a feature | [A feature request](https://github.com/davidscotttufts/openflow3d/issues/new?template=feature.yml) |
| A question about using it | [GitHub Discussions](https://github.com/davidscotttufts/openflow3d/discussions), when they are turned on for the repository; until then, [an issue](https://github.com/davidscotttufts/openflow3d/issues/new) |
| A security vulnerability | Privately, never in public: see [SECURITY.md](../SECURITY.md) |

Before you open one, look through the [docs](https://davidscotttufts.github.io/openflow3d/docs/),
the [open and closed issues](https://github.com/davidscotttufts/openflow3d/issues?q=is%3Aissue)
and the [changelog](../CHANGELOG.md): a fix may already be on main and in
the next release candidate (`openflow3d@latest`).

## What to include

Runs are deterministic: the same scenario and seed give the same run on any
machine. So the fastest way to an answer is something that shows the problem
when it is run:

- **The version.** `npx openflow3d --version`, and whether it is from npm or
  a checkout of main.
- **Where it runs.** Node version (`node --version`) or browser and version,
  the operating system, and the three.js and React versions if you use them.
- **What you did, what happened and what you expected.** The exact command
  or code, and the whole error message or output.
- **Something that reproduces it.** A scenario file (and an operations file,
  if you use one) with the seed and the simulated time where it goes wrong,
  or a short code sample. Make it as small as you can: `openflow3d validate`
  and `openflow3d check` often narrow it down first.

```sh
npx openflow3d --version
node --version
npx openflow3d validate my-site.json
npx openflow3d check my-site.json --duration 3600
```

Don't post anything confidential. Issues and discussions are public: use
invented names and figures in place of a real site's, customers or
suppliers.

## Checking what you install

Each release is published to npm with provenance, and its GitHub release
has a software bill of materials (SBOM) attached once the maintainer
publishes the release (the workflow creates it as a draft). To check the openflow3d you
installed, run `npm audit signatures` in your project; see "Verifying a
release" in [SECURITY.md](../SECURITY.md).

## Contributing a fix

Pull requests are welcome; [CONTRIBUTING.md](../CONTRIBUTING.md) says how to
set up, and what a change must keep (determinism, the frozen public API,
bundle budgets).
