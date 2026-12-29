// What is in a project's files, checked with each kind's own validator.
// The caller reads the files: nothing here opens a file or a URL.
import { checkModelSlots } from '../assets/slots.js';
import { checkModelOptions } from '../assets/spec.js';
import { validateAreas } from '../areas/areas.js';
import { validateCameras } from '../cameras/validate.js';
import { validateCinema } from '../cinema/script.js';
import { validateComposeFile } from '../compose/compose.js';
import { validateOperations } from '../operations/validate.js';
import { validateArmFile } from '../kinematics/schema.js';
import { validateEquipment } from '../scenario/equipment.js';
import { validateScenario } from '../scenario/validate.js';
import { readSplatAlignment } from '../splat/sidecar.js';
import { validateRecording } from '../tracks/recording.js';
import type { ProjectFile, ProjectFileKind, ProjectFormat, ProjectIssue } from './spec.js';
import { projectFiles, validateProject } from './validate.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (s: string) => (s.length > 300 ? `${s.slice(0, 297)}…` : s);
const reason = (e: unknown) => clip(e instanceof Error ? e.message : String(e));
/** Why a file could not be read. A JSON parser's message quotes the text it failed on, so it is never passed on: the file may not be the caller's to show. */
const whyNotRead = (e: unknown) => (e instanceof SyntaxError ? 'is not JSON' : `could not be read: ${reason(e)}`);

/** One problem `checkProject` found: the file it is in, and the path to the field inside that file. */
export interface ProjectFileIssue {
  /** The file, by its path in the project (or the manifest's own name, `project.json`). */
  file: string;
  /** Where in that file, as its own validator gives it, like "camera.shots[0].fov". "$" is the file itself. */
  path: string;
  message: string;
}

/**
 * How `checkProject` gets a file: the caller's function. It is given the
 * cleaned-up relative path and gives back the file's JSON, parsed or as
 * text, now or as a promise. Throw (or give `undefined`) when there is no
 * such file. It is never given a URL, an absolute path or a path that leaves
 * the project folder.
 *
 * Those are rules about the text of the path. A link on disk can still lead
 * out of the folder, so a `read` over real files must resolve the file's real
 * path and check that it is inside the folder (docs/project.md has one).
 */
export type ProjectRead = (path: string) => unknown | Promise<unknown>;

/** What a kind's check is given beside the file's JSON. */
export interface ProjectCheckContext {
  /** The project's scenario, when it was read and is valid; otherwise `null`. */
  scenario: unknown | null;
  /** The file being checked. */
  file: ProjectFile;
}

/** A kind's check: every problem with one file's JSON, with paths inside that file. Errors only. */
export type ProjectValidator = (json: unknown, context: ProjectCheckContext) => ProjectIssue[];

/** Options of `checkProject`. */
export interface CheckProjectOptions {
  /**
   * Checks by kind, added to the built-in ones or in place of them. Use it
   * for the kinds with no built-in check (`timeline`, `rig`, `other`); a
   * kind set to `null` is not read at all.
   */
  validators?: Partial<Record<ProjectFileKind, ProjectValidator | null>>;
  /** What to call the manifest in issues about the manifest itself. Default "project.json". */
  name?: string;
}

/** models.json as `openflow3d build` reads it: slot → a file name, or an object with `src`. */
const checkModels: ProjectValidator = (json, { scenario }) => {
  if (!isObj(json)) return [{ path: '$', message: 'must be a JSON object of slot: model' }];
  const out: ProjectIssue[] = [];
  for (const [slot, given] of Object.entries(json)) {
    const at = JSON.stringify(slot);
    if (typeof given === 'string') {
      if (!given) out.push({ path: at, message: 'the model file name is empty' });
      continue;
    }
    for (const message of checkModelOptions(given, { checkSrc: true })) out.push({ path: at, message });
    if (isObj(given) && given.src !== undefined && typeof given.src !== 'string') out.push({ path: `${at}.src`, message: 'must be a model file name' });
  }
  const nodes = isObj(scenario) && Array.isArray(scenario.nodes) ? scenario.nodes.flatMap((n: unknown) => (isObj(n) && typeof n.id === 'string' ? [n.id] : [])) : undefined;
  for (const i of checkModelSlots(Object.keys(json), nodes)) out.push({ path: JSON.stringify(i.slot), message: `${i.message}${i.suggestion ? ` (did you mean "${i.suggestion}"?)` : ''}` });
  return out;
};

/** An equipment library file, in the shapes the CLI reads: one OpenEBF record, a list of them, or { records: [...] }. */
const checkLibrary: ProjectValidator = (json) => {
  const wrapped = isObj(json) && Array.isArray(json.records);
  const list = Array.isArray(json) ? json : wrapped ? (json.records as unknown[]) : null;
  if (!list) return validateEquipment(json);
  const base = wrapped ? 'records' : '';
  return list.flatMap((record: unknown, i: number) => validateEquipment(record).map((issue) => ({ path: `${base}[${i}]${issue.path.replace(/^\$/, '')}`, message: issue.message })));
};

const checkSplat: ProjectValidator = (json) => {
  try {
    readSplatAlignment(json);
    return [];
  } catch (e) {
    return [{ path: '$', message: reason(e).replace(/^splat alignment: /, '') }];
  }
};

/** An arm file: its validator gives `path: message` lines. */
const checkArm: ProjectValidator = (json) =>
  validateArmFile(json).map((line) => {
    const m = /^([A-Za-z_$][\w$.[\]]*): (.*)$/s.exec(line);
    return m && m[1] !== 'arm file' ? { path: m[1]!, message: m[2]! } : { path: '$', message: m ? m[2]! : line };
  });

/** Paths of the areas and tracks validators: "" is the file itself. */
const rooted = (issues: ProjectIssue[]): ProjectIssue[] => issues.map((i) => ({ path: i.path || '$', message: i.message }));

/** The checks of the formats a file of kind `other` can say it has (`format`). */
const BY_FORMAT: Record<ProjectFormat, ProjectValidator> = {
  areas: (json) => rooted(validateAreas(json)),
  tracks: (json) => rooted(validateRecording(json)),
  arm: checkArm,
};

/**
 * The built-in checks: each kind's own validator. `operations` is checked
 * against the scenario, so it waits for a valid one; `cinema`, `cameras` and
 * `models` use the scenario when it is valid and are checked alone when it
 * is not. `timeline`, `rig` and `other` have none, except a file of kind
 * `other` with a `format` (areas, tracks, arm): that format's own validator.
 */
const BUILT_IN: Partial<Record<ProjectFileKind, ProjectValidator>> = {
  scenario: (json) => validateScenario(json),
  compose: (json) => validateComposeFile(json),
  cinema: (json, { scenario }) => validateCinema(json, isObj(scenario) ? { scenario: scenario as never } : {}),
  operations: (json, { scenario }) => (scenario === null ? [] : validateOperations(json, scenario)),
  cameras: (json, { scenario }) => validateCameras(json, scenario),
  models: checkModels,
  library: checkLibrary,
  'splat-alignment': checkSplat,
};

/** The kinds `checkProject` has a built-in check for. The others are listed by the manifest and not read. */
export const PROJECT_CHECKED_KINDS: readonly ProjectFileKind[] = Object.freeze(Object.keys(BUILT_IN) as ProjectFileKind[]);

/**
 * Check a project: the manifest, then every file of a kind with a check,
 * each with its own validator. `read(path)` is the caller's: this opens no
 * file and fetches no URL. Returns every problem found, each with the file
 * it is in and the path inside that file. An empty list means the manifest
 * and every checked file are valid. Errors only.
 *
 * A manifest with problems is not read from: its problems come back under
 * its own name. The scenario is read first, then `files` in order, one at a
 * time. A file that cannot be read, or is not JSON, is one issue at "$".
 * Entries with a `url` and kinds with no check are not read.
 */
export async function checkProject(project: unknown, read: ProjectRead, options: CheckProjectOptions = {}): Promise<ProjectFileIssue[]> {
  if (typeof read !== 'function') throw new TypeError('checkProject: read must be a function (path) => the file\'s JSON');
  const name = options.name ?? 'project.json';
  const own = validateProject(project);
  if (own.length) return own.map((i) => ({ file: name, ...i }));
  const checks: Partial<Record<ProjectFileKind, ProjectValidator | null>> = { ...BUILT_IN, ...options.validators };
  const out: ProjectFileIssue[] = [];
  let scenario: unknown | null = null;

  for (const file of projectFiles(project)) {
    if (file.node !== undefined && isObj(scenario) && Array.isArray(scenario.nodes) && !scenario.nodes.some((n: unknown) => isObj(n) && n.id === file.node))
      out.push({ file: file.path ?? file.url ?? file.from, path: '$', message: clip(`is for node ${JSON.stringify(file.node)} (${file.from}.node), which the scenario does not have`) });
    // A host's own check for "other" comes first; else a format's own.
    const own = Object.hasOwn(checks, file.kind) ? checks[file.kind] : undefined;
    const check = own === undefined && file.kind === 'other' && file.format !== undefined ? BY_FORMAT[file.format] : own;
    if (!check || file.path === undefined) continue;
    const at = file.path;
    const say = (path: string, message: string) => void out.push({ file: at, path: clip(path), message });
    let json: unknown;
    try {
      json = await read(at);
    } catch (e) {
      say('$', whyNotRead(e));
      continue;
    }
    if (json === undefined || json === null) {
      say('$', 'could not be read: no such file');
      continue;
    }
    if (typeof json === 'string') {
      try {
        json = JSON.parse(json);
      } catch (e) {
        say('$', whyNotRead(e));
        continue;
      }
    }
    let found: ProjectIssue[];
    try {
      found = check(json, { scenario, file });
    } catch (e) {
      say('$', `could not be checked: ${reason(e)}`);
      continue;
    }
    for (const i of found) say(i.path || '$', i.message);
    if (file.kind === 'scenario' && !found.length) scenario = json;
  }
  return out;
}
