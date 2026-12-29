// The checks of a project manifest. It names files; it never opens one.
import { closest } from '../assets/slots.js';
import { projectPath, projectUrl } from './path.js';
import { PROJECT_FIELDS, PROJECT_FILE_FIELDS, PROJECT_FORMATS, PROJECT_KINDS, PROJECT_LIMITS, type Project, type ProjectFile, type ProjectIssue, type ProjectKind } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const what = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v);
/** A value in a message, cut short: a manifest may hold anything. */
const show = (v: unknown): string => {
  if (v === undefined) return 'nothing';
  const s = typeof v === 'number' || typeof v === 'boolean' || v === null ? String(v) : typeof v === 'string' ? JSON.stringify(v.slice(0, 40)) : what(v);
  return s;
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The fields of a `files` entry: `PROJECT_FILE_FIELDS` (as released) and the ones added since. */
const FILE_FIELDS = [...PROJECT_FILE_FIELDS, 'format', 'node'];

/**
 * Every problem with a project manifest, each with the path to the field
 * (`files[2].path`). An empty list means it is valid. Errors only.
 *
 * It checks the manifest and nothing else: `project: 1`, the fields, the
 * kinds, that every path is relative and stays inside the project folder,
 * that every URL is http or https with no user name or password, that no
 * file is named twice, and that nothing is over `PROJECT_LIMITS`. It opens
 * no file: `checkProject` checks what is in them.
 */
export function validateProject(json: unknown): ProjectIssue[] {
  const issues: ProjectIssue[] = [];
  const err = (path: string, message: string) => void issues.push({ path, message });
  if (!isObj(json)) return [{ path: '$', message: `a project manifest must be a JSON object, not ${what(json)}` }];
  const L = PROJECT_LIMITS;
  const unknown = (o: Obj, fields: readonly string[], base: string) => {
    for (const k of Object.keys(o)) {
      if (fields.includes(k)) continue;
      const near = closest(k, [...fields]);
      err(base ? `${base}.${k}` : k, `unknown field${near ? ` (did you mean "${near}"?)` : ''}. Fields: ${fields.join(', ')}`);
    }
  };
  const text = (v: unknown, path: string, most: number) => {
    if (v === undefined) return;
    if (typeof v !== 'string') err(path, `must be text, got ${what(v)}`);
    else if (v.length > most) err(path, `is ${v.length} characters long: the most is ${most}`);
  };

  unknown(json, PROJECT_FIELDS, '');
  if (json.project !== 1) err('project', `must be 1 (the manifest format version), got ${show(json.project)}${typeof json.project === 'number' && json.project > 1 ? ': a newer openflow3d wrote this file' : ''}`);
  text(json.$schema, '$schema', L.maxUrl);
  text(json.title, 'title', L.maxTitle);
  text(json.description, 'description', L.maxText);

  /** The cleaned-up paths and the URLs seen so far, and where. */
  const seen = new Map<string, string>();
  const once = (key: string, path: string) => {
    const first = seen.get(key);
    if (first !== undefined) err(path, `is the same file as ${first}: list a file once`);
    else seen.set(key, path);
  };

  if (json.scenario === undefined) err('scenario', 'is missing: the path of the scenario file, like "scenario.json"');
  else {
    try {
      once(projectPath(json.scenario), 'scenario');
    } catch (e) {
      err('scenario', reason(e));
    }
  }

  if (json.files !== undefined) {
    if (!Array.isArray(json.files)) err('files', `must be a list of files, got ${what(json.files)}`);
    else if (json.files.length > L.maxFiles) err('files', `has ${json.files.length} files: the most is ${L.maxFiles}`);
    else {
      json.files.forEach((f: unknown, i: number) => {
        const at = `files[${i}]`;
        if (!isObj(f)) return err(at, `must be an object { kind, path }, got ${what(f)}`);
        unknown(f, FILE_FIELDS, at);
        if (typeof f.kind !== 'string' || !(PROJECT_KINDS as readonly string[]).includes(f.kind)) {
          const near = typeof f.kind === 'string' ? closest(f.kind, [...PROJECT_KINDS]) : null;
          err(`${at}.kind`, f.kind === 'scenario' ? 'the scenario is named by "scenario", not in files' : `must be one of ${PROJECT_KINDS.join(', ')}${near ? ` (did you mean "${near}"?)` : ''}, got ${typeof f.kind === 'string' ? JSON.stringify(f.kind.slice(0, 40)) : what(f.kind)}`);
        }
        text(f.title, `${at}.title`, L.maxTitle);
        text(f.note, `${at}.note`, L.maxText);
        if (f.format !== undefined) {
          if (f.kind !== 'other') err(`${at}.format`, `is for kind "other" only (a file of kind ${JSON.stringify(String(f.kind).slice(0, 40))} has its own format)`);
          else if (!(PROJECT_FORMATS as readonly unknown[]).includes(f.format)) err(`${at}.format`, `must be one of ${PROJECT_FORMATS.join(', ')}, got ${typeof f.format === 'string' ? JSON.stringify(f.format.slice(0, 40)) : what(f.format)}`);
        }
        if (f.node !== undefined && !(typeof f.node === 'string' && f.node.length > 0 && f.node.length <= L.maxTitle)) err(`${at}.node`, `must be a node id (1 to ${L.maxTitle} characters), got ${what(f.node)}`);
        if (f.path !== undefined && f.url !== undefined) err(at, 'has both "path" and "url": give one');
        else if (f.path === undefined && f.url === undefined) err(at, 'needs a "path" (a file in the project) or a "url"');
        else if (f.path !== undefined) {
          try {
            once(projectPath(f.path), `${at}.path`);
          } catch (e) {
            err(`${at}.path`, reason(e));
          }
        } else {
          try {
            once(projectUrl(f.url), `${at}.url`);
          } catch (e) {
            err(`${at}.url`, reason(e));
          }
        }
      });
    }
  }
  return issues;
}

/** Thrown by `assertProject` and `projectFiles` with every problem found. */
export class ProjectError extends Error {
  constructor(readonly issues: ProjectIssue[]) {
    super(`Invalid project manifest:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
    this.name = 'ProjectError';
  }
}

/** The manifest, or a `ProjectError` listing every problem with its path. */
export function assertProject(json: unknown): Project {
  const issues = validateProject(json);
  if (issues.length) throw new ProjectError(issues);
  return json as Project;
}

/**
 * The files of a project as one flat list with their kinds: the scenario
 * first, then `files` in their order. Paths are cleaned up (`./a/../b.json`
 * is `b.json`), so the same file always has the same path. Throws a
 * `ProjectError` when the manifest is not valid. Nothing is opened.
 */
export function projectFiles(project: unknown): ProjectFile[] {
  const p = assertProject(project);
  const out: ProjectFile[] = [{ kind: 'scenario', path: projectPath(p.scenario), from: 'scenario' }];
  (p.files ?? []).forEach((f, i) => {
    out.push({
      kind: f.kind as ProjectKind,
      ...(f.path !== undefined ? { path: projectPath(f.path) } : { url: f.url }),
      ...(f.title !== undefined && { title: f.title }),
      ...(f.note !== undefined && { note: f.note }),
      ...(f.format !== undefined && { format: f.format }),
      ...(f.node !== undefined && { node: f.node }),
      from: `files[${i}]`,
    });
  });
  return out;
}
