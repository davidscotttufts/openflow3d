// Tests that run the built library (dist/, bin/, the standalone runtime) must not
// run against an old build: a dist/ older than src/ gives confusing failures.
// `distFresh()` is true when dist/ exists and was built after the last change
// to src/; otherwise it says once why those tests are skipped.
//
// `npm run check` builds before it tests, so they always run there. CI also sets
// OF3D_REQUIRE_BUILD=1, which turns such a skip into a failure.

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { existsSync, readdirSync, statSync } = await mod('node:fs');
const { join } = await mod('node:path');
const { fileURLToPath } = await mod('node:url');

const root: string = fileURLToPath(new URL('../../', import.meta.url));

function newest(dir: string): number {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) t = Math.max(t, newest(p));
    else if (/\.(ts|tsx|mts)$/.test(e.name)) t = Math.max(t, statSync(p).mtimeMs);
  }
  return t;
}

let cached: { ok: boolean; why: string } | null = null;
let warned = false;

/** Why dist/ can't be used, or null when it is there and newer than src/. */
export function distProblem(): string | null {
  if (!cached) {
    // tsc writes dist/core/index.js on every build; the standalone script is written last.
    const markers = ['dist/core/index.js', 'dist/standalone/worker.js'].map((f) => join(root, f));
    const missing = markers.find((f) => !existsSync(f));
    if (missing) cached = { ok: false, why: 'there is no build (dist/)' };
    else {
      const built = Math.min(...markers.map((f) => statSync(f).mtimeMs));
      const src = newest(join(root, 'src'));
      cached = built + 1 >= src ? { ok: true, why: '' } : { ok: false, why: 'dist/ is older than src/ (a source file changed after the last build)' };
    }
  }
  return cached.ok ? null : cached.why;
}

/** True when the built library is there and up to date; otherwise warns once and returns false (skip). */
export function distFresh(): boolean {
  const why = distProblem();
  // CI sets this: there a skipped test of the built library is a failure, not a skip.
  if (why && (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.OF3D_REQUIRE_BUILD)
    throw new Error(`OF3D_REQUIRE_BUILD is set but ${why}: run npm run build first`);
  if (why && !warned) {
    warned = true;
    console.warn(`Skipping tests that run the built library: ${why}. Run \`npm run build\` (\`npm run check\` builds first).`);
  }
  return !why;
}
