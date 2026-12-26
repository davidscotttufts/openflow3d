// Paths and URLs a brick or a library may name. Text only: nothing is opened
// or fetched. The rules are those of the project manifest (openflow3d/project,
// its path.ts): once that module is on main, these two functions can call it.
import { LIBRARY_LIMITS } from './spec.js';

/** Characters no path or URL may hold: controls, and DEL. */
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A scheme (`https:`, `data:`), which also catches a Windows drive (`C:`). */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function show(v: unknown): string {
  if (v === undefined) return 'nothing';
  if (typeof v === 'string') return JSON.stringify(v.slice(0, 40));
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return String(v);
  return Array.isArray(v) ? 'a list' : typeof v;
}

/**
 * A relative path cleaned up: `.` parts dropped and `..` parts applied, with
 * `/` between folders. Throws a RangeError that says what is wrong when the
 * path is not one a library may name: not text, empty, too long, absolute, a
 * URL (so no `data:` URL carrying a file's bytes) or a drive, with a
 * backslash or a control character, with an empty part, leaving the library's
 * folder through `..`, or naming the folder itself. It also refuses what only
 * some readers take for `..` or `/`: any `%` (a reader that goes through a URL
 * decodes `%2e%2e` to `..` and `%2f` to `/`), a part that ends in a space or a
 * dot, and a space at either end.
 */
export function libraryPath(path: unknown): string {
  const problem = (message: string): never => {
    throw new RangeError(message);
  };
  if (typeof path !== 'string') return problem(`must be a relative path (text), got ${show(path)}`);
  if (!path) return problem('must not be empty');
  if (path.length > LIBRARY_LIMITS.maxPath) return problem(`is ${path.length} characters long: the most is ${LIBRARY_LIMITS.maxPath}`);
  if (CONTROL.test(path)) return problem('must not hold control characters');
  if (path !== path.trim()) return problem('must not start or end with a space');
  if (path.includes('\\')) return problem('must use "/" between folders, not "\\"');
  if (path.includes('%')) return problem('must not hold "%": a reader that decodes it could leave the library\'s folder');
  if (SCHEME.test(path)) return problem(/^[A-Za-z]:/.test(path) ? 'must be relative to the library\'s folder, not a drive' : 'must be a relative path, not a URL (a file kept elsewhere goes in "url")');
  if (path.startsWith('/')) return problem('must be relative to the library\'s folder, not absolute');
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '') return problem(path.endsWith('/') ? 'must name a file, not a folder (it ends in "/")' : 'has an empty part ("//")');
    if (part === '.') continue;
    if (/^\.+$/.test(part) && part !== '..') return problem('has a part that is only dots');
    if (/[ .]$/.test(part) && part !== '..') return problem('has a part that ends in a space or a dot');
    if (part === '..') {
      if (!out.length) return problem('leaves the library\'s folder ("..")');
      out.pop();
    } else out.push(part);
  }
  if (!out.length) return problem('must name a file, not the library\'s folder');
  return out.join('/');
}

/**
 * A URL a library may name, as given. Throws a RangeError that says what is
 * wrong when it is not one: not text, too long, not http or https (so no
 * `data:` URL), not a URL, or with a user name or password in it. The message
 * never repeats the URL, so a password in it is not passed on.
 */
export function libraryUrl(url: unknown): string {
  const problem = (message: string): never => {
    throw new RangeError(message);
  };
  if (typeof url !== 'string') return problem(`must be an http or https URL (text), got ${show(url)}`);
  if (!url) return problem('must not be empty');
  if (url.length > LIBRARY_LIMITS.maxUrl) return problem(`is ${url.length} characters long: the most is ${LIBRARY_LIMITS.maxUrl}`);
  if (CONTROL.test(url) || /\s/.test(url)) return problem('must not hold spaces or control characters');
  if (!/^https?:\/\//i.test(url)) return problem('must start with "https://" or "http://"');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return problem('is not a URL');
  }
  const authority = url.slice(url.indexOf('//') + 2).split(/[/?#]/)[0]!;
  if (parsed.username || parsed.password || authority.includes('@')) return problem('must not hold a user name or password: give credentials to whatever fetches the file, not to the library');
  if (!parsed.hostname) return problem('is not a URL');
  return url;
}
