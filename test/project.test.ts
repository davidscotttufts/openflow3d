import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PROJECT_CHECKED_KINDS,
  PROJECT_FIELDS,
  PROJECT_FILE_FIELDS,
  PROJECT_FORMATS,
  PROJECT_KINDS,
  PROJECT_LIMITS,
  ProjectError,
  assertProject,
  checkProject,
  projectFiles,
  projectJsonSchema,
  projectPath,
  projectUrl,
  validateProject,
  type Project,
} from '../src/project/index.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const json = (p: string) => JSON.parse(readFileSync(here(p), 'utf8')) as unknown;
type Loose = Record<string, any>;

/** An invented project: every kind, in the repo's own example files. */
const sample = (): Project => ({
  $schema: 'https://github.com/davidscotttufts/openflow3d/schema/project-v1.json',
  project: 1,
  title: 'Example distribution centre',
  description: 'An invented site, for the tests.',
  scenario: 'scenario.json',
  files: [
    { kind: 'compose', path: 'parts/site.json', title: 'The site, from fragments' },
    { kind: 'cinema', path: 'film/film.json' },
    { kind: 'timeline', path: 'film/timeline.json' },
    { kind: 'operations', path: 'operations.json' },
    { kind: 'cameras', path: 'cameras.json' },
    { kind: 'models', path: 'models/models.json' },
    { kind: 'rig', path: 'models/rig.json' },
    { kind: 'library', path: 'library/generic.json' },
    { kind: 'library', url: 'https://example.com/libraries/generic.json', note: 'The same library, where it is published.' },
    { kind: 'splat-alignment', path: 'scan/hall-alignment.json' },
    { kind: 'other', path: 'notes/readme.txt', note: 'Not checked.' },
  ],
});

const paths = (p: unknown) => validateProject(p).map((i) => i.path);
const withFiles = (files: unknown): unknown => ({ project: 1, scenario: 's.json', files });
const one = (entry: unknown) => validateProject(withFiles([entry]));

describe('validateProject', () => {
  it('takes the sample, and the least a manifest can be', () => {
    expect(validateProject(sample())).toEqual([]);
    expect(validateProject({ project: 1, scenario: 's.json' })).toEqual([]);
    expect(validateProject({ project: 1, scenario: 's.json', files: [] })).toEqual([]);
    expect(assertProject(sample())).toEqual(sample());
  });

  it('refuses what is not a manifest', () => {
    for (const [bad, word] of [[null, 'null'], [[], 'a list'], ['x', 'string'], [3, 'number'], [undefined, 'undefined']] as const) {
      expect(validateProject(bad)).toEqual([{ path: '$', message: `a project manifest must be a JSON object, not ${word}` }]);
    }
    expect(validateProject({})).toEqual([
      { path: 'project', message: 'must be 1 (the manifest format version), got nothing' },
      { path: 'scenario', message: 'is missing: the path of the scenario file, like "scenario.json"' },
    ]);
    expect(validateProject({ project: 2, scenario: 's.json' })[0]!.message).toBe('must be 1 (the manifest format version), got 2: a newer openflow3d wrote this file');
    expect(paths({ project: '1', scenario: 's.json' })).toEqual(['project']);
    // A value of any size is not copied into the message.
    expect(validateProject({ project: 'x'.repeat(100_000), scenario: 's.json' })[0]!.message.length).toBeLessThan(120);
    expect(validateProject({ project: { a: 1 }, scenario: 's.json' })[0]!.message).toBe('must be 1 (the manifest format version), got object');
    expect(JSON.stringify(one({ kind: 'k'.repeat(100_000), path: 'a.json' })).length).toBeLessThan(400);
  });

  it('names unknown fields, with the likely one', () => {
    expect(validateProject({ project: 1, scenario: 's.json', descripton: 'x' })).toEqual([
      { path: 'descripton', message: 'unknown field (did you mean "description"?). Fields: $schema, project, title, description, scenario, files' },
    ]);
    expect(one({ kind: 'cinema', path: 'a.json', tittle: 'x' })).toEqual([{ path: 'files[0].tittle', message: 'unknown field (did you mean "title"?). Fields: kind, path, url, title, note, format, node' }]);
    expect(PROJECT_FIELDS).toEqual(['$schema', 'project', 'title', 'description', 'scenario', 'files']);
    expect(PROJECT_FILE_FIELDS).toEqual(['kind', 'path', 'url', 'title', 'note']);
  });

  it('checks kinds', () => {
    expect(PROJECT_KINDS).toEqual(['compose', 'cinema', 'timeline', 'operations', 'cameras', 'models', 'rig', 'library', 'splat-alignment', 'other']);
    for (const kind of PROJECT_KINDS) expect(one({ kind, path: 'a.json' })).toEqual([]);
    expect(one({ kind: 'cinma', path: 'a.json' })).toEqual([
      { path: 'files[0].kind', message: 'must be one of compose, cinema, timeline, operations, cameras, models, rig, library, splat-alignment, other (did you mean "cinema"?), got "cinma"' },
    ]);
    expect(one({ kind: 'scenario', path: 'a.json' })).toEqual([{ path: 'files[0].kind', message: 'the scenario is named by "scenario", not in files' }]);
    expect(paths(withFiles([{ path: 'a.json' }, { kind: 7, path: 'b.json' }, 'c.json', null]))).toEqual(['files[0].kind', 'files[1].kind', 'files[2]', 'files[3]']);
    expect(paths({ project: 1, scenario: 's.json', files: {} })).toEqual(['files']);
  });

  it('wants a path or a url, not both', () => {
    expect(one({ kind: 'other' })).toEqual([{ path: 'files[0]', message: 'needs a "path" (a file in the project) or a "url"' }]);
    expect(one({ kind: 'other', path: 'a.txt', url: 'https://example.com/a.txt' })).toEqual([{ path: 'files[0]', message: 'has both "path" and "url": give one' }]);
  });

  it('keeps every path relative and inside the project folder', () => {
    const bad: [unknown, string][] = [
      ['/etc/passwd', 'must be relative to the project folder, not absolute'],
      ['//server/share/a.json', 'must be relative to the project folder, not absolute'],
      ['../a.json', 'leaves the project folder ("..")'],
      ['a/../../b.json', 'leaves the project folder ("..")'],
      ['a/b/../../../c.json', 'leaves the project folder ("..")'],
      ['..', 'leaves the project folder ("..")'],
      ['C:/site/a.json', 'must be relative to the project folder, not a drive'],
      ['c:a.json', 'must be relative to the project folder, not a drive'],
      ['a\\b.json', 'must use "/" between folders, not "\\"'],
      ['..\\..\\a.json', 'must use "/" between folders, not "\\"'],
      ['https://example.com/a.json', 'must be a relative path, not a URL (a file kept elsewhere goes in "url")'],
      ['file:///etc/passwd', 'must be a relative path, not a URL (a file kept elsewhere goes in "url")'],
      ['data:application/json,{}', 'must be a relative path, not a URL (a file kept elsewhere goes in "url")'],
      ['a//b.json', 'has an empty part ("//")'],
      ['a/b/', 'must name a file, not a folder (it ends in "/")'],
      ['.', 'must name a file, not the project folder'],
      ['a/..', 'must name a file, not the project folder'],
      ['', 'must not be empty'],
      // What a URL parser or Windows would read as "..".
      ['%2e%2e/a.json', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['a/%2E%2e/%2e./b.json', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['..%2f..%2fsecret.json', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['a/%2F..%2Fb.json', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['..%5c..%5ca.json', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['%252e%252e/x', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['%25252e/x', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['50%.json', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['a/.../b.json', 'has a part that is only dots'],
      ['a/%2e/b.json', 'must not hold "%": a reader that decodes it could leave the project folder'],
      ['.. /a.json', 'has a part that ends in a space or a dot'],
      ['a/b./c.json', 'has a part that ends in a space or a dot'],
      [' ../a.json', 'must not start or end with a space'],
      ['a.json ', 'must not start or end with a space'],
      ['a\u0000.json', 'must not hold control characters'],
      ['a\n.json', 'must not hold control characters'],
      [7, 'must be a relative path (text), got 7'],
      [null, 'must be a relative path (text), got null'],
      [['a.json'], 'must be a relative path (text), got ["a.json"]'],
    ];
    for (const [path, message] of bad) {
      expect(one({ kind: 'other', path }), JSON.stringify(path)).toEqual([{ path: 'files[0].path', message }]);
      expect(validateProject({ project: 1, scenario: path }), JSON.stringify(path)).toEqual([{ path: 'scenario', message }]);
      expect(() => projectPath(path)).toThrow(RangeError);
    }
    // Inside the folder, however it is written.
    for (const [path, clean] of [['a.json', 'a.json'], ['./a.json', 'a.json'], ['a/b/../c.json', 'a/c.json'], ['a/./b/c.json', 'a/b/c.json'], ['..a/b..json', '..a/b..json'], ['a b/ü.json', 'a b/ü.json'], ['~/a.json', '~/a.json']] as const) {
      expect(one({ kind: 'other', path })).toEqual([]);
      expect(projectPath(path)).toBe(clean);
    }
  });

  it('takes http and https URLs with no user name or password', () => {
    for (const url of ['https://example.com/a.json', 'http://example.com:8080/a/b.json?v=2#top', 'HTTPS://EXAMPLE.COM/a', 'https://example.com/a@b.json', 'https://example.com/?to=me@example.com']) {
      expect(one({ kind: 'library', url }), url).toEqual([]);
      expect(projectUrl(url)).toBe(url);
    }
    const secret = 'must not hold a user name or password: give credentials to whatever fetches the file, not to the manifest';
    const bad: [unknown, string][] = [
      ['https://me:hunter2@example.com/a.json', secret],
      ['https://me@example.com/a.json', secret],
      ['https://:hunter2@example.com/a.json', secret],
      ['https://@example.com/a.json', secret],
      ['ftp://example.com/a.json', 'must start with "https://" or "http://"'],
      ['file:///etc/passwd', 'must start with "https://" or "http://"'],
      ['javascript:alert(1)', 'must start with "https://" or "http://"'],
      ['example.com/a.json', 'must start with "https://" or "http://"'],
      ['//example.com/a.json', 'must start with "https://" or "http://"'],
      ['https://', 'is not a URL'],
      ['https://exa mple.com/a', 'must not hold spaces or control characters'],
      ['', 'must not be empty'],
      [3, 'must be an http or https URL (text), got 3'],
    ];
    for (const [url, message] of bad) {
      expect(one({ kind: 'library', url }), JSON.stringify(url)).toEqual([{ path: 'files[0].url', message }]);
      expect(() => projectUrl(url)).toThrow(RangeError);
    }
    // The password is not repeated in the issue.
    expect(JSON.stringify(one({ kind: 'library', url: 'https://me:hunter2@example.com/a.json' }))).not.toContain('hunter2');
  });

  it('lists a file once', () => {
    expect(validateProject(withFiles([{ kind: 'cinema', path: 'a.json' }, { kind: 'other', path: './x/../a.json' }]))).toEqual([{ path: 'files[1].path', message: 'is the same file as files[0].path: list a file once' }]);
    expect(validateProject(withFiles([{ kind: 'cinema', path: './s.json' }]))).toEqual([{ path: 'files[0].path', message: 'is the same file as scenario: list a file once' }]);
    expect(paths(withFiles([{ kind: 'library', url: 'https://example.com/a' }, { kind: 'library', url: 'https://example.com/a' }]))).toEqual(['files[1].url']);
    // Case is kept: on some disks these are two files.
    expect(validateProject(withFiles([{ kind: 'other', path: 'A.json' }, { kind: 'other', path: 'a.json' }]))).toEqual([]);
  });

  it('gives every problem at once', () => {
    expect(paths({ project: 3, title: 7, scenario: '../s.json', files: [{ kind: 'x', path: '/a' }, { kind: 'other', url: 'ftp://h/a', note: 4 }], extra: 1 })).toEqual([
      'extra', 'project', 'title', 'scenario', 'files[0].kind', 'files[0].path', 'files[1].note', 'files[1].url',
    ]);
  });
});

describe('size limits', () => {
  const L = PROJECT_LIMITS;
  const files = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'other', path: `f/${i}.txt` }));

  it('has the caps the schema has', () => {
    const s = projectJsonSchema as Loose;
    const entry = s.properties.files.items.properties;
    expect(L).toEqual({ maxFiles: 1000, maxPath: 1024, maxUrl: 2048, maxTitle: 200, maxText: 10_000 });
    expect(s.properties.files.maxItems).toBe(L.maxFiles);
    expect(s.properties.scenario.maxLength).toBe(L.maxPath);
    expect(entry.path.maxLength).toBe(L.maxPath);
    expect(entry.url.maxLength).toBe(L.maxUrl);
    expect(s.properties.$schema.maxLength).toBe(L.maxUrl);
    expect(s.properties.title.maxLength).toBe(L.maxTitle);
    expect(entry.title.maxLength).toBe(L.maxTitle);
    expect(s.properties.description.maxLength).toBe(L.maxText);
    expect(entry.note.maxLength).toBe(L.maxText);
    // Every text in the schema has a cap.
    const uncapped: string[] = [];
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== 'object') return;
      const o = node as Loose;
      if (o.type === 'string' && typeof o.maxLength !== 'number') uncapped.push(at);
      if (o.type === 'array' && typeof o.maxItems !== 'number') uncapped.push(at);
      for (const [k, v] of Object.entries(o)) walk(v, `${at}/${k}`);
    };
    walk(projectJsonSchema, '');
    expect(uncapped).toEqual([]);
  });

  it('takes files at the limit and refuses one more, once', () => {
    expect(validateProject(withFiles(files(L.maxFiles)))).toEqual([]);
    expect(validateProject(withFiles(files(L.maxFiles + 1)))).toEqual([{ path: 'files', message: 'has 1001 files: the most is 1000' }]);
    // Two million entries, none of them a file: one issue, and none of them looked at.
    expect(validateProject(withFiles(new Array(2_000_000).fill(null)))).toEqual([{ path: 'files', message: 'has 2000000 files: the most is 1000' }]);
  });

  it('takes text at its limit and refuses longer text', () => {
    const x = (n: number) => 'x'.repeat(n);
    const url = (n: number) => `https://example.com/${x(n - 20)}`;
    const full = (d: number) => ({
      $schema: x(L.maxUrl + d),
      project: 1,
      title: x(L.maxTitle + d),
      description: x(L.maxText + d),
      scenario: x(L.maxPath + d),
      files: [{ kind: 'other', path: `a/${x(L.maxPath - 2 + d)}`, title: x(L.maxTitle + d), note: x(L.maxText + d) }, { kind: 'other', url: url(L.maxUrl + d) }],
    });
    expect(validateProject(full(0))).toEqual([]);
    expect(validateProject(full(1))).toEqual([
      { path: '$schema', message: 'is 2049 characters long: the most is 2048' },
      { path: 'title', message: 'is 201 characters long: the most is 200' },
      { path: 'description', message: 'is 10001 characters long: the most is 10000' },
      { path: 'scenario', message: 'is 1025 characters long: the most is 1024' },
      { path: 'files[0].title', message: 'is 201 characters long: the most is 200' },
      { path: 'files[0].note', message: 'is 10001 characters long: the most is 10000' },
      { path: 'files[0].path', message: 'is 1025 characters long: the most is 1024' },
      { path: 'files[1].url', message: 'is 2049 characters long: the most is 2048' },
    ]);
  });
});

describe('projectFiles', () => {
  it('is the flat list with kinds, the scenario first, paths cleaned up', () => {
    const p = sample();
    p.scenario = './scenario.json';
    p.files![1]!.path = 'film/extra/../film.json';
    const before = JSON.stringify(p);
    const list = projectFiles(p);
    expect(JSON.stringify(p)).toBe(before);
    expect(list).toHaveLength(12);
    expect(list[0]).toEqual({ kind: 'scenario', path: 'scenario.json', from: 'scenario' });
    expect(list[1]).toEqual({ kind: 'compose', path: 'parts/site.json', title: 'The site, from fragments', from: 'files[0]' });
    expect(list[2]).toEqual({ kind: 'cinema', path: 'film/film.json', from: 'files[1]' });
    expect(list[9]).toEqual({ kind: 'library', url: 'https://example.com/libraries/generic.json', note: 'The same library, where it is published.', from: 'files[8]' });
    expect(list.map((f) => f.kind)).toEqual(['scenario', 'compose', 'cinema', 'timeline', 'operations', 'cameras', 'models', 'rig', 'library', 'library', 'splat-alignment', 'other']);
    expect(projectFiles({ project: 1, scenario: 's.json' })).toEqual([{ kind: 'scenario', path: 's.json', from: 'scenario' }]);
  });

  it('throws every problem of a manifest that is not valid', () => {
    let thrown: unknown;
    try {
      projectFiles({ project: 1, scenario: '../s.json', files: [{ kind: 'other', path: '/a' }] });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ProjectError);
    expect((thrown as ProjectError).issues.map((i) => i.path)).toEqual(['scenario', 'files[0].path']);
    expect((thrown as ProjectError).message).toBe('Invalid project manifest:\n  scenario: leaves the project folder ("..")\n  files[0].path: must be relative to the project folder, not absolute');
    expect(() => assertProject(null)).toThrow(ProjectError);
  });
});

describe('checkProject', () => {
  const cameras = {
    cameras: 1,
    list: [{ id: 'sec-west', name: 'West door', kind: 'security', position: [-11, 4, -8.5], target: [-4, 0, 0], lens: { fov: 70 } }],
  };
  /** The sample's files, from the repo's own examples. */
  const disk = (): Record<string, unknown> => ({
    'scenario.json': json('examples/operations/forklift-dock.json'),
    'parts/site.json': json('examples/compose/site.json'),
    'film/film.json': { cinema: 1, camera: { shots: [{ kind: 'hold', start: 0, end: 10, position: [10, 6, 10], target: [0, 1, 0] }] } },
    'operations.json': json('examples/operations/forklift-dock-operations.json'),
    'cameras.json': structuredClone(cameras),
    'models/models.json': json('examples/assets/models.json'),
    'library/generic.json': json('equipment/generic.json'),
    'scan/hall-alignment.json': readFileSync(here('examples/splat/hall-alignment.json'), 'utf8'),
  });
  /** A `read` over a table, which notes what it was asked for. */
  const reader = (files: Record<string, unknown>) => {
    const asked: string[] = [];
    const read = (path: string) => {
      asked.push(path);
      if (!Object.hasOwn(files, path)) throw new Error(`no such file: ${path}`);
      return files[path];
    };
    return { read, asked };
  };

  it('finds nothing wrong with the sample, and reads only the kinds it checks', async () => {
    const { read, asked } = reader(disk());
    expect(await checkProject(sample(), read)).toEqual([]);
    // In the manifest's order, the scenario first. No timeline, rig or other, and never the URL.
    expect(asked).toEqual(['scenario.json', 'parts/site.json', 'film/film.json', 'operations.json', 'cameras.json', 'models/models.json', 'library/generic.json', 'scan/hall-alignment.json']);
    expect(PROJECT_CHECKED_KINDS).toEqual(['scenario', 'compose', 'cinema', 'operations', 'cameras', 'models', 'library', 'splat-alignment']);
  }, 60_000);

  it('checks areas, tracks and arm files (kind "other" with a format) with their own validators, and a file\'s node against the scenario', async () => {
    const scenario = json('examples/operations/forklift-dock.json') as Loose;
    const node = scenario.nodes[0].id as string;
    const good = {
      'scenario.json': scenario,
      'areas.json': { areas: 1, list: [{ id: 'a1', polygon: [[0, 0], [4, 0], [4, 3]] }] },
      'tracks.json': { tracks: 1, points: { F1: [[0, 0, 0], [1, 1, 0]] } },
      'arm.json': json('examples/kinematics/generic-arm.json'),
    };
    const manifest = (n = node) => ({
      project: 1,
      scenario: 'scenario.json',
      files: [
        { kind: 'other', format: 'areas', path: 'areas.json' },
        { kind: 'other', format: 'tracks', path: 'tracks.json' },
        { kind: 'other', format: 'arm', path: 'arm.json', node: n },
      ],
    });
    expect(PROJECT_FORMATS).toEqual(['areas', 'tracks', 'arm']);
    expect(validateProject(manifest())).toEqual([]);
    expect(projectFiles(manifest())[3]).toEqual({ kind: 'other', path: 'arm.json', format: 'arm', node, from: 'files[2]' });
    const { read, asked } = reader(good);
    expect(await checkProject(manifest(), read)).toEqual([]);
    expect(asked).toEqual(['scenario.json', 'areas.json', 'tracks.json', 'arm.json']);
    const bad = { ...good, 'areas.json': { areas: 2, list: [] }, 'tracks.json': 'time,tag,x,y\n0,F1,0,0', 'arm.json': { arm: 1 } };
    const issues = await checkProject(manifest('nope'), reader(bad).read);
    expect(issues.filter((i) => i.file === 'areas.json')).toEqual([{ file: 'areas.json', path: 'areas', message: 'must be 1 (the format version)' }]);
    expect(issues.filter((i) => i.file === 'tracks.json')).toEqual([{ file: 'tracks.json', path: '$', message: 'is not JSON' }]);
    expect(issues.filter((i) => i.file === 'arm.json').map((i) => i.path)).toEqual(['$', 'geometry', 'joints']);
    expect(issues.find((i) => i.file === 'arm.json')!.message).toBe('is for node "nope" (files[2].node), which the scenario does not have');
    // A host's own check for "other" still comes first; null still skips the kind.
    expect(await checkProject(manifest(), reader(bad).read, { validators: { other: null } })).toEqual([]);
    // Without a format, "other" is still never read.
    expect(await checkProject({ project: 1, scenario: 'scenario.json', files: [{ kind: 'other', path: 'areas.json' }] }, reader(bad).read)).toEqual([]);
    const one = (f: unknown) => validateProject({ project: 1, scenario: 's.json', files: [f] });
    expect(one({ kind: 'rig', path: 'r.json', node: '' })).toEqual([{ path: 'files[0].node', message: 'must be a node id (1 to 200 characters), got string' }]);
    expect(one({ kind: 'rig', path: 'r.json', format: 'arm' })).toEqual([{ path: 'files[0].format', message: 'is for kind "other" only (a file of kind "rig" has its own format)' }]);
    expect(one({ kind: 'other', path: 'r.json', format: 'aera' })).toEqual([{ path: 'files[0].format', message: 'must be one of areas, tracks, arm, got "aera"' }]);
  }, 60_000);

  it('takes a read that gives promises, or JSON text', async () => {
    const files = disk();
    const read = async (path: string) => JSON.stringify(files[path]);
    expect(await checkProject({ project: 1, scenario: 'scenario.json', files: [{ kind: 'operations', path: 'operations.json' }] }, read)).toEqual([]);
  }, 60_000);

  it('gives each file\'s problems with the file and the path inside it', async () => {
    const files = disk();
    (files['scenario.json'] as Loose).nodes[0].nope = 1;
    (files['parts/site.json'] as Loose).compose = 2;
    (files['film/film.json'] as Loose).camera.shots[0].fov = 500;
    (files['cameras.json'] as Loose).list[0].kind = 'spy';
    (files['models/models.json'] as Loose).opertor = 'picker.glb';
    (files['models/models.json'] as Loose)['load:tote'].scale = -1;
    (files['library/generic.json'] as Loose).records[1].version = 'one';
    files['scan/hall-alignment.json'] = { version: 2 };
    const issues = await checkProject(sample(), reader(files).read);
    const by = (file: string) => issues.filter((i) => i.file === file).map((i) => i.path);
    expect(by('scenario.json')).toEqual(['nodes[0].nope']);
    expect(by('parts/site.json')).toEqual(['$.compose']);
    expect(by('film/film.json')).toEqual(['camera.shots[0].fov']);
    expect(by('cameras.json')).toEqual(['list[0].kind']);
    expect(by('models/models.json')).toEqual(['"load:tote"', '"opertor"']);
    expect(by('library/generic.json')).toEqual(['records[1].version']);
    expect(issues.find((i) => i.file === 'scan/hall-alignment.json')).toEqual({ file: 'scan/hall-alignment.json', path: '$', message: 'version must be 1, got 2 (a newer openflow3d wrote this file)' });
    expect(issues.find((i) => i.path === '"opertor"')!.message).toContain('did you mean "operator"?');
    // The operations file is checked against the scenario, so it waits for a valid one.
    expect(by('operations.json')).toEqual([]);
    expect(new Set(issues.map((i) => i.file)).size).toBe(7);
    for (const i of issues) expect(Object.keys(i).sort()).toEqual(['file', 'message', 'path']);
  }, 60_000);

  it('checks files against the scenario', async () => {
    const files = disk();
    const ops = files['operations.json'] as Loose;
    (files['film/film.json'] as Loose).camera.shots[0].target = 'node:no-such-node';
    (files['cameras.json'] as Loose).list.push({ id: 'on-truck', kind: 'other', mount: { type: 'attached', to: 'no-such-node' } });
    (files['models/models.json'] as Loose)['node:no-such-node'] = 'tote.glb';
    ops.nope = 1;
    const issues = await checkProject(sample(), reader(files).read);
    expect(issues.map((i) => `${i.file}: ${i.path}`)).toEqual(['film/film.json: camera.shots[0].target', 'operations.json: nope', 'cameras.json: list[1].mount.to', 'models/models.json: "node:no-such-node"']);
  }, 60_000);

  it('says which file is missing, not JSON, or not readable', async () => {
    const files = disk();
    delete files['cameras.json'];
    files['film/film.json'] = '{ "cinema": 1,';
    files['parts/site.json'] = undefined;
    const issues = await checkProject(sample(), reader(files).read);
    expect(issues).toHaveLength(3);
    expect(issues[0]).toEqual({ file: 'parts/site.json', path: '$', message: 'could not be read: no such file' });
    expect(issues[1]!.file).toBe('film/film.json');
    expect(issues[1]!.message).toBe('is not JSON');
    expect(issues[2]).toEqual({ file: 'cameras.json', path: '$', message: 'could not be read: no such file: cameras.json' });
    // A read that rejects, with a very long reason.
    const long = await checkProject({ project: 1, scenario: 's.json' }, () => Promise.reject(new Error('x'.repeat(5000))));
    expect(long).toHaveLength(1);
    expect(long[0]!.message.length).toBeLessThan(330);
  }, 60_000);

  it('never repeats the text of a file that is not JSON', async () => {
    const one = { project: 1, scenario: 's.json' };
    const text = 'secret-user:x:0:0:/home/secret';
    const expected = [{ file: 's.json', path: '$', message: 'is not JSON' }];
    expect(await checkProject(one, () => text)).toEqual(expected);
    // The same when the caller's read does the parsing.
    expect(await checkProject(one, () => JSON.parse(text))).toEqual(expected);
  });

  it('cuts a very long path inside a file short', async () => {
    const issues = await checkProject({ project: 1, scenario: 's.json' }, () => ({}), {
      validators: { scenario: () => [{ path: 'x'.repeat(5000), message: 'bad' }] },
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.path.length).toBe(300 - 2);
  });

  it('does not read from a manifest that is not valid', async () => {
    const { read, asked } = reader(disk());
    const bad = { ...sample(), scenario: '../../etc/scenario.json' };
    expect(await checkProject(bad, read)).toEqual([{ file: 'project.json', path: 'scenario', message: 'leaves the project folder ("..")' }]);
    expect(await checkProject(bad, read, { name: 'site/hall.project.json' })).toEqual([{ file: 'site/hall.project.json', path: 'scenario', message: 'leaves the project folder ("..")' }]);
    expect(await checkProject(null, read)).toEqual([{ file: 'project.json', path: '$', message: 'a project manifest must be a JSON object, not null' }]);
    expect(asked).toEqual([]);
    await expect(checkProject(sample(), undefined as never)).rejects.toThrow(/read must be a function/);
  });

  it('never asks for a path outside the folder, or a URL', async () => {
    const asked: string[] = [];
    const p = { project: 1, scenario: './a/../s.json', files: [{ kind: 'cinema', path: 'x/./y/../film.json' }, { kind: 'cinema', url: 'https://example.com/film.json' }] };
    await checkProject(p, (path) => {
      asked.push(path);
      return {};
    });
    expect(asked).toEqual(['s.json', 'x/film.json']);
  });

  it('takes the caller\'s checks for kinds that have none, and in place of its own', async () => {
    const files: Record<string, unknown> = { ...disk(), 'film/timeline.json': { timeline: 2 }, 'models/rig.json': { rig: 1 }, 'notes/readme.txt': 'not JSON' };
    const { read, asked } = reader(files);
    const seen: unknown[] = [];
    const issues = await checkProject(sample(), read, {
      validators: {
        timeline: (file, context) => {
          seen.push(context.file, context.scenario === files['scenario.json']);
          return (file as Loose).timeline === 1 ? [] : [{ path: 'timeline', message: 'must be 1' }];
        },
        rig: () => {
          throw new Error('no rigs yet');
        },
        compose: () => [{ path: '', message: 'my own check' }],
        cameras: null,
      },
    });
    expect(issues).toEqual([
      { file: 'parts/site.json', path: '$', message: 'my own check' },
      { file: 'film/timeline.json', path: 'timeline', message: 'must be 1' },
      { file: 'models/rig.json', path: '$', message: 'could not be checked: no rigs yet' },
    ]);
    expect(seen).toEqual([{ kind: 'timeline', path: 'film/timeline.json', from: 'files[2]' }, true]);
    expect(asked).toContain('film/timeline.json');
    expect(asked).not.toContain('cameras.json');
    expect(asked).not.toContain('notes/readme.txt');
  }, 60_000);

  it('gives the same answer twice', async () => {
    const files = disk();
    (files['cameras.json'] as Loose).list[0].kind = 'spy';
    const a = await checkProject(sample(), reader(files).read);
    const b = await checkProject(sample(), reader(files).read);
    expect(a).toEqual(b);
    expect(a).toHaveLength(1);
  }, 60_000);
});

describe('the module', () => {
  it('is headless: nothing it loads is three.js or a package', async () => {
    const { build } = await import('esbuild');
    const r = await build({ entryPoints: [here('src/project/index.ts')], bundle: true, write: false, metafile: true, format: 'esm', platform: 'neutral', logLevel: 'silent' });
    const inputs = Object.keys(r.metafile.inputs);
    expect(inputs.length).toBeGreaterThan(8);
    expect(inputs.filter((f) => f.includes('node_modules'))).toEqual([]);
    expect(inputs.filter((f) => /src\/(three|react|r3f|standalone|editor)\//.test(f))).toEqual([]);
    const text = r.outputFiles[0]!.text;
    for (const word of ['document.', 'window.', 'node:fs', 'fetch(']) expect(text.includes(word), word).toBe(false);
  }, 60_000);

  it('is in no page script', () => {
    const dir = here('src/standalone');
    const using = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && /['"]\.\.\/project\//.test(readFileSync(`${dir}/${f}`, 'utf8')));
    expect(using).toEqual([]);
  });
});

describe('the JSON Schema', () => {
  it('is the committed file', () => {
    expect(json('schema/project-v1.json')).toEqual(JSON.parse(JSON.stringify(projectJsonSchema)));
  });

  it('agrees with the validator on kinds, fields and the path and URL rules it can state', () => {
    const s = projectJsonSchema as Loose;
    const entry = s.properties.files.items;
    expect(Object.keys(s.properties)).toEqual([...PROJECT_FIELDS]);
    expect(Object.keys(entry.properties)).toEqual([...PROJECT_FILE_FIELDS, 'format', 'node']);
    expect(entry.properties.format.enum).toEqual([...PROJECT_FORMATS]);
    expect(entry.properties.kind.enum).toEqual([...PROJECT_KINDS]);
    expect(s.required).toEqual(['project', 'scenario']);
    expect(s.additionalProperties).toBe(false);
    expect(entry.additionalProperties).toBe(false);
    const path = new RegExp(s.properties.scenario.pattern, 'u');
    expect(entry.properties.path.pattern).toBe(s.properties.scenario.pattern);
    for (const ok of ['a.json', './a.json', 'a/b/c.json', 'a b/ü.json']) expect(path.test(ok), ok).toBe(true);
    for (const bad of ['/a.json', 'C:/a.json', 'https://example.com/a', 'a\\b.json', 'file:a', 'a\u0000b']) expect(path.test(bad), bad).toBe(false);
    const url = new RegExp(entry.properties.url.pattern, 'u');
    for (const ok of ['https://example.com/a.json', 'http://example.com:8080/a?b#c', 'https://example.com/a@b']) expect(url.test(ok), ok).toBe(true);
    for (const bad of ['https://me:pw@example.com/a', 'https://me@example.com', 'ftp://example.com/a', 'example.com/a', 'https://']) expect(url.test(bad), bad).toBe(false);
  });
});
