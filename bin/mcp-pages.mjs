// Writing build_scene_page's pages: the MCP server's only write to disk.
// Runs on the server's main thread, which keeps the per-session count.
//
// Fence:
// - pages go only to <working folder>/scenes/<name>.html, where name is
//   letters, digits, - and _ (no separators, no dots), so no argument can name
//   another folder or another kind of file (a scenario is .json, never .html);
// - "scenes" must be a real folder in the working folder, not a link; it is
//   created (one level, no parents) if missing;
// - an existing file is replaced only if it is a regular file (not a link)
//   that this tool made (it carries the page builder's generator mark);
// - the page is written to a new temporary file and renamed over the target;
// - one session (one server process) writes at most LIMITS.pages pages.
import { closeSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIMITS, PAGE_LIMITS, PAGE_NAME, ROOT } from './mcp-tools.mjs';

const MARK = '<meta name="generator" content="openflow3d build">';
let written = 0;
/** file:// URIs of the pages written this session, which resources/read may serve. */
const pages = new Map();

/** True if the start of the file at `full` carries the page builder's mark. */
function madeByUs(full) {
  const fd = openSync(full, 'r');
  try {
    const buf = Buffer.alloc(2048);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8').includes(MARK);
  } finally {
    closeSync(fd);
  }
}

/**
 * Write a page built by the build_scene_page handler. `out.file` is
 * "scenes/<name>.html"; returns { path, uri, replaced }. Throws a clear Error
 * (the tool reports it) when the fence refuses.
 */
export function writeScenePage(out, root = ROOT) {
  if (written >= LIMITS.pages) throw new Error(`This server session has already written ${LIMITS.pages} pages, its limit (set OPENFLOW3D_MCP_MAX_PAGES to change it, or restart the server).`);
  const m = /^scenes\/([^/\\]+)\.html$/.exec(out.file);
  if (PAGE_LIMITS.folder !== 'scenes' || !m || !PAGE_NAME.test(m[1])) throw new Error(`Refused to write "${out.file}": pages go only to ${PAGE_LIMITS.folder}/<name>.html.`);
  if (typeof out.html !== 'string' || !out.html.includes(MARK)) throw new Error('Refused to write: not a page made by the page builder.');
  const dir = join(root, PAGE_LIMITS.folder);
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    mkdirSync(dir); // one level: the working folder itself must exist
    st = lstatSync(dir);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`Refused to write: "${PAGE_LIMITS.folder}" in the working folder is not a plain folder (a link or a file is never followed or replaced).`);
  const rel = relative(realpathSync(root), realpathSync(dir));
  if (rel !== PAGE_LIMITS.folder || isAbsolute(rel)) throw new Error(`Refused to write: "${PAGE_LIMITS.folder}" is not inside the working folder.`);
  const full = join(dir, `${m[1]}.html`);
  let replaced = false;
  try {
    const t = lstatSync(full);
    if (t.isSymbolicLink() || !t.isFile()) throw new Error(`Refused to replace "${out.file}": it is not a plain file.`);
    if (!madeByUs(full)) throw new Error(`Refused to replace "${out.file}": it was not made by build_scene_page. Give another \`name\`.`);
    replaced = true;
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
  }
  const tmp = join(dir, `.${m[1]}.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, out.html, { flag: 'wx' }); // a new file: never through a planted link
    renameSync(tmp, full);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new Error(`The page could not be written: ${e instanceof Error ? e.message : String(e)}`);
  }
  written++;
  const uri = pathToFileURL(full).href;
  pages.set(uri, full);
  return { path: full, uri, replaced };
}

/** A page written this session, by its file:// URI (for resources/read), else undefined. */
export function writtenPage(uri) {
  return pages.get(uri);
}
