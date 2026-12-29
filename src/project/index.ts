// openflow3d/project (experimental): the project manifest, one project.json
// that names a project's scenario and side files by relative path and kind.
// Node and browser, no DOM, no three.js; in no page bundle. It opens no file:
// `checkProject` is given a `read` function by the caller.
import '../core/aisle-stages.js';
export { PROJECT_FIELDS, PROJECT_FILE_FIELDS, PROJECT_FORMATS, PROJECT_KINDS, PROJECT_LIMITS } from './spec.js';
export type { Project, ProjectFile, ProjectFileEntry, ProjectFileKind, ProjectFormat, ProjectIssue, ProjectKind } from './spec.js';
export { projectPath, projectUrl } from './path.js';
export { ProjectError, assertProject, projectFiles, validateProject } from './validate.js';
export { PROJECT_CHECKED_KINDS, checkProject } from './check.js';
export type { CheckProjectOptions, ProjectCheckContext, ProjectFileIssue, ProjectRead, ProjectValidator } from './check.js';
export { projectJsonSchema } from './schema.js';
