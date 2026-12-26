// Paths and URLs a manifest may name. Text only: nothing is opened or fetched.
import { PROJECT_LIMITS } from './spec.js';

/** Characters no path or URL may hold: controls, and DEL. */
const CONTROL = /[\u0000-\u001f\u007f]/;
/** A scheme (`https:`), which also catches a Windows drive (`C:`). */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * A relative path cleaned up: `.` parts dropped and `..` parts applied, with
 * `/` between folders. Throws a RangeError that says what is wrong when the
 * path is not one a project may name: not text, empty, too long, absolute, a
 * URL or a drive, with a backslash or a control character, with an empty
 * part (`a//b`, a `/` at the end), leaving the project folder through `..`,
 * or naming the folder itself. It also refuses what only some readers take
 * for `..` or `/`: any `%` (a reader that goes through a URL decodes `%2e%2e`
 * to `..` and `%2f` to `/`, and one that decodes twice does the same to
 * `%252e`), a part that ends in a space or a dot (which Windows drops), and a
 * space at either end of the path.
 */
export function projectPath(path: unknown): string {
  const problem = (message: string): never => {
    throw new RangeError(message);
  };
  if (typeof path !== 'string') return problem(`must be a relative path (text), got ${show(path)}`);
  if (!path) return problem('must not be empty');
  if (path.length > PROJECT_LIMITS.maxPath) return problem(`is ${path.length} characters long: the most is ${PROJECT_LIMITS.maxPath}`);
  if (CONTROL.test(path)) return problem('must not hold control characters');
  if (path !== path.trim()) return problem('must not start or end with a space');
  if (path.includes('\\')) return problem('must use "/" between folders, not "\\"');
  if (path.includes('%')) return problem('must not hold "%": a reader that decodes it could leave the project folder');
  if (SCHEME.test(path)) return problem(/^[A-Za-z]:/.test(path) ? 'must be relative to the project folder, not a drive' : 'must be a relative path, not a URL (a file kept elsewhere goes in "url")');
  if (path.startsWith('/')) return problem('must be relative to the project folder, not absolute');
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '') return problem(path.endsWith('/') ? 'must name a file, not a folder (it ends in "/")' : 'has an empty part ("//")');
    if (part === '.') continue;
    // What Windows would read as "." or "..": "...", ".. ".
    if (/^\.+$/.test(part) && part !== '..') return problem('has a part that is only dots');
    if (/[ .]$/.test(part) && part !== '..') return problem('has a part that ends in a space or a dot');
    if (part === '..') {
      if (!out.length) return problem('leaves the project folder ("..")');
      out.pop();
    } else out.push(part);
  }
  if (!out.length) return problem('must name a file, not the project folder');
  return out.join('/');
}

/**
 * A URL a project may name, as given. Throws a RangeError that says what is
 * wrong when it is not one: not text, too long, not http or https, not a
 * URL, or with a user name or password in it (`https://me:secret@host/…`).
 * The message never repeats the URL, so a password in it is not passed on.
 */
export function projectUrl(url: unknown): string {
  const problem = (message: string): never => {
    throw new RangeError(message);
  };
  if (typeof url !== 'string') return problem(`must be an http or https URL (text), got ${show(url)}`);
  if (!url) return problem('must not be empty');
  if (url.length > PROJECT_LIMITS.maxUrl) return problem(`is ${url.length} characters long: the most is ${PROJECT_LIMITS.maxUrl}`);
  if (CONTROL.test(url) || /\s/.test(url)) return problem('must not hold spaces or control characters');
  if (!/^https?:\/\//i.test(url)) return problem('must start with "https://" or "http://"');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return problem('is not a URL');
  }
  // "https://user@host" and "https://:pw@host" both count; so does an empty pair, "https://@host".
  const authority = url.slice(url.indexOf('//') + 2).split(/[/?#]/)[0]!;
  if (parsed.username || parsed.password || authority.includes('@')) return problem('must not hold a user name or password: give credentials to whatever fetches the file, not to the manifest');
  if (!parsed.hostname) return problem('is not a URL');
  return url;
}

function show(v: unknown): string {
  if (v === undefined) return 'nothing';
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}
