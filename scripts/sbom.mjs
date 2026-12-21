#!/usr/bin/env node
// Writes a CycloneDX software bill of materials (SBOM) for the npm package, as
// published: what installing openflow3d brings in. It uses `npm sbom` (built
// into npm 9.5 and later), reads package-lock.json only (no network, no
// node_modules needed), and leaves out dev dependencies and peer dependencies:
// the peers (three, react, @react-three/fiber, and any other optional peer) are
// all optional and are the user's own install, not part of the package.
//
// Then it checks the result, and fails if it can't make it or it is wrong: a
// CycloneDX document whose main component is this package at this version,
// whose direct dependencies are exactly package.json's `dependencies` and
// `optionalDependencies` (none today), and with no dev or peer dependency
// among them.
//
//   node scripts/sbom.mjs                    print it
//   node scripts/sbom.mjs -o file.cdx.json   write it to a file
//
// The publish workflow attaches it to the GitHub release; CI makes it on every
// pull request. See SECURITY.md, "Verifying a release".
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The `npm sbom` arguments used: lockfile only, without dev and peer dependencies. */
export const SBOM_ARGS = ['sbom', '--sbom-format', 'cyclonedx', '--sbom-type', 'library', '--omit', 'dev', '--omit', 'peer', '--package-lock-only'];

/** The names a package's runtime install brings in directly. */
export function runtimeDeps(pkg) {
  return [...new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})])].sort();
}

const nameOfRef = (ref) => {
  // "openflow3d@1.0.0" or "@scope/name@1.0.0" (npm's bom-ref), or a purl.
  const s = String(ref).replace(/^pkg:npm\//, '').replace(/%40/g, '@');
  const at = s.lastIndexOf('@');
  return at > 0 ? s.slice(0, at) : s;
};

/**
 * Problems with a CycloneDX SBOM for the package described by `pkg`
 * (package.json), as strings. An empty list means it is right.
 */
export function checkSbom(sbom, pkg) {
  const problems = [];
  if (!sbom || typeof sbom !== 'object') return ['the SBOM is not a JSON object'];
  if (sbom.bomFormat !== 'CycloneDX') problems.push(`bomFormat is ${JSON.stringify(sbom.bomFormat)}, not "CycloneDX"`);
  if (typeof sbom.specVersion !== 'string' || !/^1\.\d+$/.test(sbom.specVersion)) problems.push(`specVersion is ${JSON.stringify(sbom.specVersion)}, not 1.x`);
  const main = sbom.metadata?.component;
  if (!main) return [...problems, 'no metadata.component (the package itself)'];
  const purl = `pkg:npm/${pkg.name.replace(/^@/, '%40')}@${pkg.version}`;
  if (main.name !== pkg.name) problems.push(`the main component is named ${JSON.stringify(main.name)}, not ${JSON.stringify(pkg.name)}`);
  if (main.version !== pkg.version) problems.push(`the main component's version is ${JSON.stringify(main.version)}, not ${JSON.stringify(pkg.version)}`);
  if (main.purl !== purl) problems.push(`the main component's purl is ${JSON.stringify(main.purl)}, not ${JSON.stringify(purl)}`);
  const licenses = (main.licenses ?? []).map((l) => l.license?.id ?? l.license?.name ?? l.expression);
  if (pkg.license && !licenses.includes(pkg.license)) problems.push(`the main component's licence is ${JSON.stringify(licenses)}, not ${pkg.license}`);

  const components = Array.isArray(sbom.components) ? sbom.components : [];
  const deps = Array.isArray(sbom.dependencies) ? sbom.dependencies : [];
  const rootEntry = deps.find((d) => d.ref === main['bom-ref']);
  if (!rootEntry) problems.push(`no dependencies entry for the main component (${main['bom-ref']})`);
  const direct = [...new Set((rootEntry?.dependsOn ?? []).map(nameOfRef))].sort();
  const want = runtimeDeps(pkg);
  const extra = direct.filter((d) => !want.includes(d));
  const missing = want.filter((d) => !direct.includes(d));
  if (extra.length) problems.push(`direct dependencies the published package does not have: ${extra.join(', ')}`);
  if (missing.length) problems.push(`runtime dependencies missing from the SBOM: ${missing.join(', ')}`);
  // Dev and peer dependencies are never part of the install, unless also a runtime one.
  const notShipped = new Set([...Object.keys(pkg.devDependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})].filter((d) => !want.includes(d)));
  const leaked = [...new Set(components.map((c) => c.name && (c.group ? `${c.group}/${c.name}` : c.name)).filter((n) => notShipped.has(n)))];
  if (want.length === 0 && components.length) problems.push(`the package has no runtime dependencies, but the SBOM lists ${components.length} components (${components.slice(0, 5).map((c) => c.name).join(', ')}${components.length > 5 ? ', ...' : ''})`);
  else if (leaked.length) problems.push(`dev or peer dependencies in the SBOM: ${leaked.join(', ')}`);
  return problems;
}

/** Runs `npm sbom` in `dir` and returns the checked SBOM, or throws with the problems. */
export function makeSbom(dir = root) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const ver = spawnSync(npm, ['--version'], { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32' });
  const [maj, min] = String(ver.stdout ?? '').trim().split('.').map(Number);
  if (ver.status !== 0 || !(maj > 9 || (maj === 9 && min >= 5))) throw new Error(`npm sbom needs npm 9.5 or later; found ${String(ver.stdout ?? '').trim() || 'no npm'}`);
  const r = spawnSync(npm, SBOM_ARGS, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`npm ${SBOM_ARGS.join(' ')} failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim().split('\n').slice(0, 5).join(' / ')}`);
  let sbom;
  try {
    sbom = JSON.parse(r.stdout);
  } catch {
    throw new Error('npm sbom did not print JSON');
  }
  // npm names the main component after the folder it runs in; the package's name is meant.
  if (sbom?.metadata?.component && sbom.metadata.component.purl === `pkg:npm/${pkg.name.replace(/^@/, '%40')}@${pkg.version}`) sbom.metadata.component.name = pkg.name;
  const problems = checkSbom(sbom, pkg);
  if (problems.length) throw new Error(`the SBOM is wrong:\n  ${problems.join('\n  ')}`);
  return sbom;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  let out = null;
  for (let k = 0; k < args.length; k++) {
    if ((args[k] === '-o' || args[k] === '--out') && args[k + 1]) out = args[++k];
    else {
      console.error(`sbom: unknown argument ${JSON.stringify(args[k])}; usage: node scripts/sbom.mjs [-o file.cdx.json]`);
      process.exit(2);
    }
  }
  let sbom;
  try {
    sbom = makeSbom();
  } catch (e) {
    console.error(`sbom: ${e.message}`);
    process.exit(1);
  }
  const text = `${JSON.stringify(sbom, null, 2)}\n`;
  if (out) {
    writeFileSync(out, text);
    const c = sbom.metadata.component;
    console.log(`sbom: ${out}: CycloneDX ${sbom.specVersion} for ${c.name}@${c.version}, ${(sbom.components ?? []).length} runtime components`);
  } else process.stdout.write(text);
}
