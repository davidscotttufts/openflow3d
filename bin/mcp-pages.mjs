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
//   that this tool wrote into this same folder and nobody has changed since:
//   each page carries its own mark (<meta name="openflow3d-mcp-page">) with a
//   token for the folder and a SHA-256 of the rest of the page. A page made by
//   `openflow3d build` (it has only the generic generator mark), a page made
//   by this tool in another folder, and a page edited by hand are all refused;
// - the page is written to a new temporary file and renamed over the target;
// - one session (one server process) writes at most LIMITS.pages pages.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LIMITS, PAGE_LIMITS, PAGE_NAME, ROOT } from './mcp-tools.mjs';

const MARK = '<meta name="generator" content="openflow3d build">';
let written = 0;
/** file:// URIs of the pages written this session, which resources/read may serve. */
const pages = new Map();

/** The mark only build_scene_page writes, on its own line after the generator mark. */
const STAMP = /\n<meta name="openflow3d-mcp-page" content="build_scene_page ([0-9a-f]{16}) ([0-9a-f]{64})">/;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/** A token for the scenes folder (its real path), so a page copied in from another folder is not "ours". */
const folderToken = (dir) => sha256(`openflow3d build_scene_page\0${realpathSync(dir)}`).slice(0, 16);

/** `html` with this tool's mark added after the generator mark: the folder token and a hash of `html` itself. */
export function stampPage(html, dir) {
  const at = html.indexOf(MARK);
  if (at < 0) throw new Error('Refused to write: not a page made by the page builder.');
  const end = at + MARK.length;
  return `${html.slice(0, end)}\n<meta name="openflow3d-mcp-page" content="build_scene_page ${folderToken(dir)} ${sha256(html)}">${html.slice(end)}`;
}

/**
 * True only if the file at `full` is a page this tool wrote into `dir` and
 * nobody has changed: its mark names this folder and the rest of the file
 * hashes to the mark's SHA-256. Anything else (a page from \`openflow3d build\`,
 * a page edited by hand, any other file) is false.
 */
function madeByUs(full, dir) {
  const fd = openSync(full, 'r');
  let text;
  try {
    // A page this tool wrote is at most PAGE_LIMITS.maxBytes plus its mark: a bigger file is not one.
    const buf = Buffer.alloc(PAGE_LIMITS.maxBytes + 512);
    let n = 0;
    for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, n)) > 0; ) n += r;
    if (n === buf.length) return false;
    text = buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
  const m = STAMP.exec(text);
  if (!m || m[1] !== folderToken(dir)) return false;
  return sha256(text.slice(0, m.index) + text.slice(m.index + m[0].length)) === m[2];
}

/**
 * Write a page built by the build_scene_page handler. `out.file` is
 * "scenes/<name>.html"; returns { path, uri, replaced, bytes } (bytes as written, with the mark). Throws a clear Error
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
    if (!madeByUs(full, dir)) throw new Error(`Refused to replace "${out.file}": it was not made by build_scene_page in this folder, or it has been changed since (a page from \`openflow3d build\` or one edited by hand is never replaced). Give another \`name\`.`);
    replaced = true;
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
  }
  const tmp = join(dir, `.${m[1]}.${process.pid}.${Date.now()}.tmp`);
  const html = stampPage(out.html, dir);
  try {
    writeFileSync(tmp, html, { flag: 'wx' }); // a new file: never through a planted link
    renameSync(tmp, full);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new Error(`The page could not be written: ${e instanceof Error ? e.message : String(e)}`);
  }
  written++;
  const uri = pathToFileURL(full).href;
  pages.set(uri, { full, root });
  return { path: full, uri, replaced, bytes: Buffer.byteLength(html, 'utf8') };
}

/** A page written this session, by its file:// URI (for resources/read), else undefined. */
export function writtenPage(uri) {
  return pages.get(uri)?.full;
}

/**
 * The text of a page written this session, for resources/read, under the same
 * fence as the write: "scenes" must still be a plain folder in the working
 * folder, and the page a plain file there, not a link (the file is opened
 * without following one). Returns undefined for a URI this session did not
 * write; throws when the page is gone or has been replaced by anything else.
 */
export function readWrittenPage(uri) {
  const entry = pages.get(uri);
  if (entry === undefined) return undefined;
  const { full, root } = entry;
  const dir = join(root, PAGE_LIMITS.folder);
  const d = lstatSync(dir);
  if (d.isSymbolicLink() || !d.isDirectory() || relative(realpathSync(root), realpathSync(dir)) !== PAGE_LIMITS.folder) throw new Error('not in the scenes folder');
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a plain file');
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}
