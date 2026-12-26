// A library's checks, reading one through the caller's `read`, and finding a
// brick in it. Nothing here opens a file or a URL.
import { closest } from '../assets/slots.js';
import { ID, LibraryError, brickIssues, brickProvenance, brickWarnings, show } from './brick.js';
import { libraryPath } from './ref.js';
import { LIBRARY_FIELDS, LIBRARY_FORMAT, LIBRARY_LIMITS, LIBRARY_VERSION, type Brick, type BrickPort, type BrickProvenance, type Library, type LibraryIssue, type LoadedLibrary } from './spec.js';

type Obj = Record<string, unknown>;
const L = LIBRARY_LIMITS;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const what = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v);
const reason = (e: unknown) => {
  const s = e instanceof Error ? e.message : String(e);
  return s.length > 300 ? `${s.slice(0, 297)}…` : s;
};
/** Why a file could not be read. A JSON parser's message quotes the text it failed on, so it is never passed on: the file may not be the caller's to show. */
const whyNotRead = (e: unknown) => (e instanceof SyntaxError ? 'is not JSON' : reason(e));

/**
 * How `loadLibrary` gets a file: the caller's function. It is given a
 * cleaned-up relative path and gives back the file's JSON, parsed or as
 * text, now or as a promise. Throw (or give `undefined`) when there is no
 * such file. It is never given a URL, an absolute path or a path that leaves
 * the folder through `..`.
 *
 * Those are rules about the text of the path. A link on disk can still lead
 * out of the folder, so a `read` over real files must resolve the file's real
 * path and check that it is inside the folder (docs/library.md has one).
 */
export type LibraryRead = (path: string) => unknown | Promise<unknown>;

/** A brick file's path, cleaned up; throws a RangeError when it is not a relative path of a .json file. */
function brickFile(ref: string): string {
  const path = libraryPath(ref);
  if (!/\.json$/i.test(path)) throw new RangeError('must be a brick, or the relative path of its .json file');
  return path;
}

/** The checks of the library itself and of the bricks written in it. `files`: the cleaned-up path of each brick named by file. */
function checkLibrary(json: unknown, issues: LibraryIssue[], files: Map<number, string>): void {
  const err = (path: string, message: string) => void issues.push({ path, message });
  if (!isObj(json)) return err('$', `a library must be a JSON object, not ${what(json)}`);
  for (const k of Object.keys(json)) {
    if ((LIBRARY_FIELDS as readonly string[]).includes(k)) continue;
    const near = k.length > 60 ? null : closest(k, [...LIBRARY_FIELDS]);
    err(k.length > 60 ? `${k.slice(0, 60)}…` : k, `unknown field${near ? ` (did you mean "${near}"?)` : ''}. Fields: ${LIBRARY_FIELDS.join(', ')}`);
  }
  const text = (v: unknown, path: string, most: number, needed = false) => {
    if (v === undefined) return needed ? (err(path, 'is missing'), false) : false;
    if (typeof v !== 'string') return err(path, `must be text, got ${what(v)}`), false;
    if (v.length > most) return err(path, `is ${v.length} characters long: the most is ${most}`), false;
    if (needed && !v) return err(path, 'must not be empty'), false;
    return true;
  };
  text(json.$schema, '$schema', L.maxUrl);
  if (json.format !== LIBRARY_FORMAT) err('format', `must be "${LIBRARY_FORMAT}", got ${show(json.format)}`);
  if (json.version !== LIBRARY_VERSION) err('version', `must be ${LIBRARY_VERSION} (the library format version), got ${show(json.version)}${typeof json.version === 'number' && json.version > LIBRARY_VERSION ? ': a newer openflow3d wrote this file' : ''}`);
  if (text(json.id, 'id', L.maxId, true) && !ID.test(json.id as string)) err('id', `must be lower-case letters, digits and "-", starting with a letter or digit, got ${show(json.id)}`);
  text(json.title, 'title', L.maxTitle, true);
  text(json.description, 'description', L.maxText);
  if (json.bricks === undefined) return err('bricks', 'is missing: the list of bricks');
  if (!Array.isArray(json.bricks)) return err('bricks', `must be a list of bricks, got ${what(json.bricks)}`);
  if (json.bricks.length > L.maxBricks) return err('bricks', `has ${json.bricks.length} bricks: the most is ${L.maxBricks}`);
  const seenFiles = new Map<string, number>();
  json.bricks.forEach((b: unknown, i: number) => {
    const at = `bricks[${i}]`;
    if (typeof b === 'string') {
      try {
        const path = brickFile(b);
        if (seenFiles.has(path)) err(at, `is the same file as bricks[${seenFiles.get(path)}]: list a brick once`);
        else {
          seenFiles.set(path, i);
          files.set(i, path);
        }
      } catch (e) {
        err(at, reason(e));
      }
    } else issues.push(...brickIssues(b, at));
  });
  sameBrickTwice(json.bricks, err);
}

/** No two bricks of a library have the same id and version. */
function sameBrickTwice(bricks: readonly unknown[], err: (path: string, message: string) => void): void {
  const seen = new Map<string, number>();
  bricks.forEach((b, i) => {
    if (!isObj(b) || typeof b.id !== 'string' || typeof b.version !== 'string') return;
    const key = `${b.id}\n${b.version}`;
    if (seen.has(key)) err(`bricks[${i}].version`, `brick ${show(b.id)} version ${show(b.version)} is also bricks[${seen.get(key)}]: a library holds each version of a brick once`);
    else seen.set(key, i);
  });
}

/**
 * Every problem with a library, each with the path to the field
 * (`bricks[2].ports[0].key`). An empty list means it is valid. Errors only;
 * `libraryWarnings` gives what is odd but allowed.
 *
 * It checks `format` and `version`, the fields, every brick written in the
 * library as `validateBrick` does, that a brick named by file is a relative
 * path of a .json file inside the library's folder, that no brick is there
 * twice with the same id and version, and that nothing is over
 * `LIBRARY_LIMITS`. It opens no file: `loadLibrary` reads the bricks named by
 * file and checks them.
 */
export function validateLibrary(json: unknown): LibraryIssue[] {
  const issues: LibraryIssue[] = [];
  checkLibrary(json, issues, new Map());
  return issues;
}

const parse = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : v);
/** Brick files `loadLibrary` asks `read` for at a time. */
const READ_AT_ONCE = 16;

/**
 * Read a library and every brick it names by file, through the caller's
 * `read`, and check it all. `source` is the library (parsed JSON), or the
 * relative path of its file, which is then read with `read` too; bricks
 * named by file are relative to that file's folder. The result has every
 * brick written out, in the library's order.
 *
 * Any `signature` in a brick is dropped: only `openLibraryBundle` sets one,
 * after it has checked the bundle's signature, so a signature on a loaded
 * brick always means a trusted key signed it.
 *
 * Throws a `LibraryError` listing every problem with its path: the
 * library's own, a file `read` could not give, a brick that is not valid
 * (with its file), the same brick and version twice. It opens no file and
 * no URL itself.
 */
export async function loadLibrary(source: unknown, read?: LibraryRead): Promise<LoadedLibrary> {
  const issues: LibraryIssue[] = [];
  const err = (path: string, message: string) => void issues.push({ path, message });
  let folder = '';
  let json = source;
  if (typeof source === 'string') {
    let path: string;
    try {
      path = libraryPath(source);
    } catch (e) {
      throw new LibraryError([{ path: '$', message: `the library's path ${reason(e)}` }]);
    }
    if (!read) throw new LibraryError([{ path: '$', message: 'is a path: give a read function to read it with' }]);
    try {
      json = parse(await read(path));
    } catch (e) {
      throw new LibraryError([{ path: '$', message: `could not read "${path}": ${whyNotRead(e)}` }]);
    }
    if (json === undefined) throw new LibraryError([{ path: '$', message: `could not read "${path}": no such file` }]);
    folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  }
  const files = new Map<number, string>();
  checkLibrary(json, issues, files);
  if (!isObj(json) || !Array.isArray(json.bricks) || json.bricks.length > L.maxBricks) throw new LibraryError(issues);
  const bricks = [...(json.bricks as unknown[])];
  if (files.size && !read) for (const [i, path] of files) err(`bricks[${i}]`, `is a file ("${path}"): give a read function to read it with, or write the brick in the library`);
  else {
    const readOne = async ([i, path]: [number, string]) => {
      const at = `bricks[${i}]`;
      let brick: unknown;
      try {
        brick = parse(await read!(folder + path));
      } catch (e) {
        return err(at, `could not read "${folder + path}": ${whyNotRead(e)}`);
      }
      if (brick === undefined) return err(at, `could not read "${folder + path}": no such file`);
      bricks[i] = brick;
      for (const issue of brickIssues(brick, at)) err(issue.path, `${issue.message} (in ${folder + path})`);
    };
    // A few files at a time, in the library's order: a library of 2000 bricks does not open 2000 files at once.
    const list = [...files];
    for (let k = 0; k < list.length; k += READ_AT_ONCE) await Promise.all(list.slice(k, k + READ_AT_ONCE).map(readOne));
  }
  if (files.size) sameBrickTwice(bricks, err);
  if (issues.length) {
    // Files are read side by side: put what they said in the library's order.
    const index = (p: string) => Number(/^bricks\[(\d+)\]/.exec(p)?.[1] ?? -1);
    throw new LibraryError(issues.map((issue, k) => ({ issue, k })).sort((a, b) => index(a.issue.path) - index(b.issue.path) || a.k - b.k).map((x) => x.issue));
  }
  return {
    ...(json as unknown as Library),
    bricks: (bricks as Brick[]).map((b) => {
      if (b.signature === undefined) return b;
      const { signature: _unchecked, ...rest } = b;
      return rest;
    }),
  };
}

/** Compare two versions: MAJOR.MINOR.PATCH by number; one with a `-suffix` comes before the same without. */
function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const cut = v.indexOf('-');
    return { nums: (cut < 0 ? v : v.slice(0, cut)).split('.').map(Number), pre: cut < 0 ? '' : v.slice(cut + 1) };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] ?? 0) !== (y.nums[i] ?? 0)) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * A brick of a library by id: the version asked for, or without one the
 * highest (`1.10.0` is after `1.9.0`; `2.0.0-beta` is before `2.0.0`).
 * `undefined` when the library has no such brick. Bricks named by file are
 * not looked at: give a library from `loadLibrary`.
 */
export function findBrick(library: Library | LoadedLibrary, id: string, version?: string): Brick | undefined {
  let best: Brick | undefined;
  for (const b of library.bricks) {
    if (typeof b === 'string' || b.id !== id) continue;
    if (version !== undefined) {
      if (b.version === version) return b;
    } else if (!best || compareVersions(b.version, best.version) > 0) best = b;
  }
  return best;
}

/**
 * Where the figures of a brick of the library come from (see
 * `brickProvenance`): the brick with that id, at `version` or the highest.
 * Null when the library has no such brick written in it, or it is not valid.
 */
export function libraryProvenance(library: Library | LoadedLibrary, id: string, version?: string): BrickProvenance | null {
  const brick = findBrick(library, id, version);
  return brick ? brickProvenance(brick) : null;
}

/**
 * What is odd about a valid library but allowed, each with its path: what
 * `brickWarnings` says of each brick written in it, a flow or mount port
 * that no port of any brick in the library fits, and one line for a brick
 * that gives a basis or figures but leaves some parameters without a basis
 * (a brick that gives none gets no line, so a library from before basis
 * warns as it did). Gives nothing for a
 * library `validateLibrary` refuses, and does not look at bricks named by
 * file: give a library from `loadLibrary` to cover them.
 */
export function libraryWarnings(json: unknown): LibraryIssue[] {
  if (validateLibrary(json).length) return [];
  const bricks = (json as Library).bricks;
  const out: LibraryIssue[] = [];
  const all: BrickPort[] = [];
  for (const b of bricks) if (typeof b !== 'string') all.push(...b.ports);
  const partner = (p: BrickPort) => (p.kind === 'flow-in' ? 'flow-out' : p.kind === 'flow-out' ? 'flow-in' : p.kind);
  bricks.forEach((b, i) => {
    if (typeof b === 'string') return;
    out.push(...brickWarnings(b, `bricks[${i}]`));
    // A brick that says where some of its figures come from, and not others: one line for the brick.
    const names = Object.keys(b.params.properties);
    const bare = names.filter((n) => !b.params.properties[n]!.basis);
    if (bare.length && (bare.length < names.length || b.figures?.length))
      out.push({ path: `bricks[${i}].params`, message: `${bare.length} of the ${names.length} parameters have no basis (${bare.slice(0, 8).join(', ')}${bare.length > 8 ? ', …' : ''}): say where their figures come from` });
    b.ports.forEach((p, j) => {
      if (p.kind === 'signal') return;
      // A mount port needs another mount port: its own brick's other ports count, itself does not.
      if (!all.some((q) => q !== p && q.key === p.key && q.kind === partner(p))) out.push({ path: `bricks[${i}].ports[${j}].key`, message: `no ${partner(p)} port in the library has the key ${show(p.key)}: nothing here fits this port` });
    });
  });
  return out;
}
