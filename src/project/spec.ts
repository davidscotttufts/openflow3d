// The project manifest (project.json): the files of one project, by path and kind.
// Types, kinds and limits only: no checks here, and nothing is read.

/** The kinds of side file a project can name. `other` is anything else: it is listed and never checked. */
export const PROJECT_KINDS = ['compose', 'cinema', 'timeline', 'operations', 'cameras', 'models', 'rig', 'library', 'splat-alignment', 'other'] as const;

/** A kind of side file in a project. */
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** A side file's kind, or `scenario` for the project's scenario. */
export type ProjectFileKind = ProjectKind | 'scenario';

/** The fields a project manifest may have. */
export const PROJECT_FIELDS = ['$schema', 'project', 'title', 'description', 'scenario', 'files'] as const;

/** The fields one entry of `files` may have. */
export const PROJECT_FILE_FIELDS = ['kind', 'path', 'url', 'title', 'note'] as const;

/**
 * The most a manifest may hold, so a mistake or a hostile file is an issue
 * rather than a run out of memory: entries in `files`, and the characters of
 * a path, a URL, a title, and a description or note. The JSON Schema has the
 * same caps.
 */
export const PROJECT_LIMITS = {
  maxFiles: 1000,
  maxPath: 1024,
  maxUrl: 2048,
  maxTitle: 200,
  maxText: 10_000,
} as const;

/** One side file of a project: its kind, and where it is. */
export interface ProjectFileEntry {
  /** What the file is. Its own format and validator say what is in it. */
  kind: ProjectKind;
  /** The file, relative to the folder the manifest is in, with `/` between folders. Give this or `url`. */
  path?: string;
  /** A file kept somewhere else: an http or https URL with no user name or password in it. Give this or `path`. */
  url?: string;
  /** A short name to show. */
  title?: string;
  /** A note for people. Nothing reads it. */
  note?: string;
  /** For `kind: "other"`: a format the engine checks (`checkProject` runs its validator); see `PROJECT_FORMATS`. */
  format?: ProjectFormat;
  /** The scenario node the file is for, such as the equipment a rig or an arm belongs to (at most `maxTitle` characters). `checkProject` checks that the scenario has it. */
  node?: string;
}

/** The formats a file of kind `other` can say it has, each checked by its own validator: areas (`validateAreas`), a tracks recording (`validateRecording`), a robot arm (`validateArmFile`). */
export const PROJECT_FORMATS = ['areas', 'tracks', 'arm'] as const;

/** A format of a file of kind `other` (see `PROJECT_FORMATS`). */
export type ProjectFormat = (typeof PROJECT_FORMATS)[number];

/** A project manifest: the scenario and every side file of one project. */
export interface Project {
  $schema?: string;
  /** The manifest format version: 1. */
  project: 1;
  /** A short name to show. */
  title?: string;
  /** What the project is, for people. */
  description?: string;
  /** The scenario file, relative to the folder the manifest is in. */
  scenario: string;
  /** The side files. A file is listed once. */
  files?: ProjectFileEntry[];
}

/** One file of a project, as `projectFiles` lists them. */
export interface ProjectFile {
  kind: ProjectFileKind;
  /** The cleaned-up relative path (`./a//b/../c.json` is `a/c.json`). Not set when the file is a `url`. */
  path?: string;
  /** The URL, when the entry gave one. */
  url?: string;
  title?: string;
  note?: string;
  /** The format of a file of kind `other`, when the entry gave one. */
  format?: ProjectFormat;
  /** The scenario node the file is for, when the entry gave one. */
  node?: string;
  /** Where the manifest names it: `scenario` or `files[2]`. */
  from: string;
}

/** One problem with a manifest, with the path to the field. */
export interface ProjectIssue {
  /** Where, like "files[2].path". "$" is the manifest itself. */
  path: string;
  message: string;
}
