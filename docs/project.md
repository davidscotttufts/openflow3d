# Project manifests

A project is a scenario and the files beside it: a cinema script, an operations
file, cameras, a `models.json`, and so on. A **project manifest** is one
`project.json` that names them all, each by a path and a kind.

It is in `openflow3d/project`. It is experimental: it may change in a minor
release. It has no DOM and no three.js, runs in Node and in the browser, and is
in no page script.

The manifest only names files. What is in a file stays that file's own
business: a cinema script is still checked by the cinema script's checks, and
its format is still in its own schema. The scenario format is unchanged.

## The file

```json
{
  "$schema": "https://github.com/davidscotttufts/openflow3d/schema/project-v1.json",
  "project": 1,
  "title": "Example distribution centre",
  "description": "An invented site with one film.",
  "scenario": "scenario.json",
  "files": [
    { "kind": "cinema", "path": "film/film.json", "title": "The tour" },
    { "kind": "operations", "path": "operations.json" },
    { "kind": "models", "path": "models/models.json" },
    { "kind": "library", "url": "https://example.com/libraries/generic.json" },
    { "kind": "other", "path": "notes/readme.txt", "note": "How the site was measured." }
  ]
}
```

| Field | What it is |
|---|---|
| `project` | `1`, the format version. Needed. |
| `scenario` | The path of the scenario file. Needed. |
| `title`, `description` | For people. |
| `files` | The side files. |

Each entry of `files` has:

| Field | What it is |
|---|---|
| `kind` | What the file is. See the table below. Needed. |
| `path` | The file, relative to the folder the manifest is in. Give this or `url`. |
| `url` | A file kept somewhere else. Give this or `path`. |
| `title` | A short name to show. |
| `note` | A note for people. Nothing reads it. |
| `format` | For kind `other`: `areas`, `tracks` or `arm`, a format the engine checks (see below). |
| `node` | The scenario node the file is for, such as the equipment a rig or an arm belongs to. `checkProject` says so when the scenario has no such node. |

The schema is [`schema/project-v1.json`](../schema/project-v1.json).

## Kinds

| Kind | The file | Checked by `checkProject` with |
|---|---|---|
| `compose` | A site or a fragment ([compose.md](compose.md)) | `validateComposeFile` |
| `cinema` | A cinema script ([cinema.md](cinema.md)) | `validateCinema`, with the scenario |
| `timeline` | A timeline of keyed values | Nothing yet: give your own check |
| `operations` | An operations file ([operations.md](operations.md)) | `validateOperations`, against the scenario |
| `cameras` | A cameras file ([cameras.md](cameras.md)) | `validateCameras`, with the scenario |
| `models` | A `models.json` ([assets.md](assets.md)) | The slot and option checks of `openflow3d build` |
| `rig` | A rig | Nothing yet: give your own check |
| `library` | Equipment records: one, a list, or `{ "records": [...] }` ([equipment-records.md](equipment-records.md)) | `validateEquipment`, record by record |
| `splat-alignment` | A splat alignment file ([splat.md](splat.md)) | `readSplatAlignment` |
| `other` | Anything else | Never, unless it has a `format` |
| `other` with `"format": "areas"` | Areas drawn on the floor ([areas.md](areas.md)) | `validateAreas` |
| `other` with `"format": "tracks"` | A recording of people and vehicles ([tracks.md](tracks.md)) | `validateRecording` |
| `other` with `"format": "arm"` | A robot arm file ([kinematics.md](kinematics.md)) | `validateArmFile` |

Areas, tracks and arm files are `other` with a `format` (`PROJECT_FORMATS`) so
that the 1.x kinds stay as released: `{ "kind": "other", "format": "arm",
"path": "cell/arm.json", "node": "cell" }`. A host's own check for `other`
(`validators.other`) comes before the format's.

The scenario itself is checked with `validateScenario`. A project may have
several files of one kind: two films, say.

## Paths and URLs

A `path` is relative to the folder the manifest is in, with `/` between
folders. These rules keep a manifest from naming a file outside its project:

- It is relative. `/etc/x.json` and `C:/x.json` are refused.
- It stays inside the folder. `a/../b.json` is fine and means `b.json`.
  `../b.json` is refused.
- It uses `/`, not `\`. It names a file, not a folder.
- It is not a URL. A file kept elsewhere goes in `url`.
- It holds no `%`, and no part ends in a space or a dot. A reader that goes
  through a URL decodes `%2e%2e` to `..` and `%2f` to `/`, and Windows drops a
  space or a dot at the end, so a path that looks safe here could leave the
  folder there.

A `url` starts with `https://` or `http://`. It may not hold a user name or a
password (`https://me:secret@example.com/…` is refused). Give credentials to
whatever fetches the file, never to the manifest. A manifest is shared, and so
is everything in it. The same goes for a token in a query string, which no
check can tell from an ordinary value.

A file is listed once. `a.json` and `./x/../a.json` are the same file.

## Limits

A manifest holds at most 1,000 files. A path is at most 1,024 characters, a URL
2,048, a title 200, and a description or a note 10,000. These are
`PROJECT_LIMITS`, and the schema has the same caps. A list over its limit is one
issue; it is not looked into.

## Checking a manifest

`validateProject(json)` returns every problem with the path to the field. An
empty list means the manifest is valid. It opens no file.

`projectFiles(project)` is the flat list of files with their kinds: the scenario
first, then `files` in order. Paths are cleaned up, so `./a/../b.json` comes
back as `b.json`. It throws a `ProjectError` when the manifest is not valid.

```ts run
import { projectFiles, validateProject } from 'openflow3d/project';

const project = {
  project: 1,
  title: 'Example distribution centre',
  scenario: 'scenario.json',
  files: [
    { kind: 'cinema', path: './film/film.json' },
    { kind: 'library', url: 'https://example.com/libraries/generic.json' },
  ],
};

console.log(validateProject(project)); // []
console.log(projectFiles(project).map((f) => `${f.kind}: ${f.path ?? f.url}`));
// [ 'scenario: scenario.json', 'cinema: film/film.json', 'library: https://example.com/libraries/generic.json' ]

// A path that leaves the folder, and a password in a URL.
const bad = { project: 1, scenario: '../scenario.json', files: [{ kind: 'library', url: 'https://me:secret@example.com/lib.json' }] };
for (const issue of validateProject(bad)) console.log(`${issue.path}: ${issue.message}`);
// scenario: leaves the project folder ("..")
// files[0].url: must not hold a user name or password: give credentials to whatever fetches the file, not to the manifest
```

## Checking the files

`checkProject(project, read)` checks the manifest, and then each file with its
own kind's check. It opens nothing itself: you give it `read(path)`, which
returns a file's JSON, parsed or as text, now or as a promise. So the same code
works over a folder in Node, files a person dropped on a page, or a zip.

It returns every problem, each with the `file` it is in and the `path` inside
that file. An empty list means the manifest and every checked file are valid.

```ts run
import { checkProject } from 'openflow3d/project';

// The project's files. "Reading a folder" below has a read for files on disk.
const files: Record<string, unknown> = {
  'scenario.json': {
    version: 1,
    nodes: [
      { type: 'source', id: 'in', output: 'belt', rate: 600 },
      { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [6, 0.8, 0] }] }, exits: ['out'] },
      { type: 'sink', id: 'out' },
    ],
  },
  'film.json': { cinema: 1, camera: { shots: [{ kind: 'hold', start: 0, end: 10, position: [8, 5, 8], target: 'node:blet' }] } },
};
const read = (path: string) => files[path];

const site = { project: 1, scenario: 'scenario.json', files: [{ kind: 'cinema', path: 'film.json' }] };
const issues = await checkProject(site, read);
for (const i of issues) console.log(`${i.file}: ${i.path}: ${i.message}`);
// film.json: camera.shots[0].target: no node "blet" in the scenario
if (issues.length !== 1 || issues[0]!.file !== 'film.json') throw new Error('expected one problem, in the film');
```

What it does, in order:

1. It checks the manifest. If that has problems, they come back under the
   manifest's name (`project.json`, or the `name` option) and nothing is read.
2. It reads and checks the scenario.
3. It reads and checks each file of `files`, in order, one at a time.

Some details:

- `read` is only ever given a cleaned-up relative path inside the project. It
  is never given a URL: an entry with a `url` is listed and not fetched.
- A file that is missing (`read` throws or gives `undefined`) or is not JSON is
  one issue at `$`. The issue does not quote the file.
- Kinds with no check are not read: `timeline`, `rig` and `other` (an `other`
  with a `format` is read and checked).
- An entry's `node` is checked against the scenario once the scenario is valid,
  whatever the kind.
- An operations file is checked against the scenario, so it is checked once the
  scenario is valid. A cinema script, a cameras file and a `models.json` use the
  scenario when it is valid, and are checked on their own when it is not.
- A scenario that uses `openflow3d/equipment-extra` node types needs that entry
  imported first, as everywhere.

### Reading a folder

The rules above are about the text of a path. A symbolic link inside the folder
can still lead out of it, and `readFile` follows links. So a `read` over real
files must find the file's real path and check that it is inside the folder:

```ts run
import { mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

function folderReader(folder: string) {
  return async (path: string) => {
    const root = await realpath(folder);
    const file = await realpath(join(root, path));
    const inside = relative(root, file);
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('is a link out of the project folder');
    return readFile(file, 'utf8');
  };
}

// A project whose scenario is a link to a file somewhere else.
const elsewhere = await mkdtemp(join(tmpdir(), 'elsewhere-'));
await writeFile(join(elsewhere, 'private.txt'), 'not yours to read');
const folder = await mkdtemp(join(tmpdir(), 'project-'));
await symlink(join(elsewhere, 'private.txt'), join(folder, 'scenario.json'));

const linked = await checkProject({ project: 1, scenario: 'scenario.json' }, folderReader(folder));
console.log(linked[0]!.message); // could not be read: is a link out of the project folder
if (linked.length !== 1 || !linked[0]!.message.includes('link out of')) throw new Error('expected the link to be refused');
```

Use it only on a folder nobody else can change while you read: a link put there
between the check and the read is not caught.

### Your own checks

`validators` adds a check for a kind that has none, or replaces a built-in
one. A check takes the file's JSON and returns issues with paths inside the
file. Set a kind to `null` and its files are not read.

```ts run
// A rig file, and a check for it. The check also gets { scenario, file }.
files['rig.json'] = { joints: 'none' };
const withRig = { project: 1, scenario: 'scenario.json', files: [{ kind: 'rig', path: 'rig.json' }] };
const rigIssues = await checkProject(withRig, read, {
  validators: {
    rig: (json) => (Array.isArray((json as { joints?: unknown }).joints) ? [] : [{ path: 'joints', message: 'must be a list' }]),
  },
});
console.log(rigIssues); // [ { file: 'rig.json', path: 'joints', message: 'must be a list' } ]
if (rigIssues.length !== 1) throw new Error('expected the rig check to run');
```

## API

| Function | What it does |
|---|---|
| `validateProject(json)` | Every problem with a manifest, with JSON paths |
| `assertProject(json)` | The manifest, or a `ProjectError` |
| `projectFiles(project)` | The flat list of files with kinds |
| `checkProject(project, read, options?)` | Every problem with the manifest and its files |
| `projectPath(path)`, `projectUrl(url)` | The path and URL rules on their own; they throw a `RangeError` |
| `PROJECT_KINDS`, `PROJECT_CHECKED_KINDS`, `PROJECT_LIMITS` | The kinds, the kinds with a check, the caps |
| `PROJECT_FORMATS` | The formats a file of kind `other` can have, each with a check |
| `projectJsonSchema` | The JSON Schema |
