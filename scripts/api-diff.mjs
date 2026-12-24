// "Additions only" between two API surfaces (api/exports.json and
// api/signatures.json, as scripts/api-surface.mjs writes them): what a caller
// of the older one could depend on that the newer one no longer has. A new
// export, member or overload is fine; a removed export, a changed kind or a
// changed or removed signature line is listed.
import { execFileSync } from 'node:child_process';

/**
 * A signature line with each run of string literals in a union in alphabetical
 * order. TypeScript prints them in the order it first met each literal, so a new
 * type anywhere can reorder one that nobody touched; the type is the same.
 * A run next to an `&` is left alone.
 */
const unionOrder = (line) =>
  line.replace(/"[^"]*"(?: \| "[^"]*")*/g, (run, at) => (line.slice(0, at).endsWith('& ') || line.slice(at + run.length).startsWith(' &') ? run : run.match(/"[^"]*"/g).sort().join(' | ')));

/**
 * A signature line without the wording of its `description` texts: the JSON
 * Schema constants (scenarioJsonSchema) carry their help texts as literal
 * types, and a reworded one changes nothing a caller depends on.
 */
const withoutDescriptions = (line) => line.replace(/\bdescription: "(?:[^"\\]|\\.)*"/g, 'description: string');

const comparable = (line) => unionOrder(withoutDescriptions(line));

/**
 * Lines describing each removal or change, empty when `now` only adds to `was`.
 * `was` and `now` are { exports, signatures } (signatures may be missing in `was`).
 */
export function apiRemovals(was, now) {
  const out = [];
  for (const [entry, names] of Object.entries(was.exports ?? {}))
    for (const [name, kind] of Object.entries(names)) {
      const is = now.exports?.[entry]?.[name];
      if (is === undefined) out.push(`${entry}  ${name}: removed (was a ${kind})`);
      else if (is !== kind) out.push(`${entry}  ${name}: was a ${kind}, now a ${is}`);
    }
  for (const [entry, names] of Object.entries(was.signatures ?? {}))
    for (const [name, lines] of Object.entries(names)) {
      const is = now.signatures?.[entry]?.[name];
      if (!is) continue; // a removed export is listed above
      const have = new Set(is.map(comparable));
      // A version constant (VERSION, PROOF_ENGINE) is the release's own version as a literal type:
      // it changes at every release by design, so the old release's version giving way to another
      // version string is not a removal. Any other change to it still is.
      if (was.tag && lines.length === 1 && lines[0] === JSON.stringify(was.tag.replace(/^v/, '')) && is.length === 1 && /^"\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?"$/.test(is[0])) continue;
      for (const l of lines) if (!have.has(comparable(l))) out.push(`${entry}  ${name}: no longer has  ${l}`);
    }
  return out;
}

/** The newest release tag (vX.Y.Z or vX.Y.Z-pre.N) whose tree holds api/exports.json, or null. */
// versionsort.suffix=-: a pre-release (v1.0.0-rc.10) sorts before its release (v1.0.0), not after it.
export function lastReleaseWithApi(cwd) {
  let tags;
  try {
    tags = execFileSync('git', ['-c', 'versionsort.suffix=-', 'tag', '--list', 'v*', '--sort=-v:refname'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    return null;
  }
  for (const tag of tags) {
    const exports = gitJson(cwd, tag, 'api/exports.json');
    if (exports) return { tag, exports, signatures: gitJson(cwd, tag, 'api/signatures.json') ?? {} };
  }
  return null;
}

function gitJson(cwd, ref, file) {
  try {
    return JSON.parse(execFileSync('git', ['show', `${ref}:${file}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }));
  } catch {
    return null;
  }
}
