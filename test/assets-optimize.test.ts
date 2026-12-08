import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

// `assets optimize` hands the work to gltfpack, an external tool CI doesn't
// install. These tests check everything around it: the argument checks made
// before gltfpack runs, the "install gltfpack" message when it is missing, and
// the exact gltfpack command line (with a stand-in gltfpack on PATH that
// records its arguments and copies the input).

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const proc = (globalThis as any).process;
const node = proc.execPath as string;
const windows = proc.platform === 'win32';

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-optimize-'));
const tote = join(dir, 'tote.glb');
copyFileSync(new URL('../examples/assets/tote.glb', import.meta.url).pathname, tote);
const notes = join(dir, 'notes.txt');
writeFileSync(notes, 'not a model');
const empty = join(dir, 'no-tools');
mkdirSync(empty);
// A stand-in gltfpack: records its arguments, copies -i to -o.
const fake = join(dir, 'fake-bin');
mkdirSync(fake);
const argsFile = join(dir, 'args.txt');
writeFileSync(
  join(fake, 'gltfpack'),
  `#!/bin/sh
[ "$1" = "-h" ] && exit 0
echo "$@" > "${argsFile}"
[ -n "$FAIL" ] && exit 3
while [ $# -gt 0 ]; do case "$1" in -i) IN="$2"; shift;; -o) OUT="$2"; shift;; esac; shift; done
[ -n "$NO_OUT" ] || cp "$IN" "$OUT"
`,
);
chmodSync(join(fake, 'gltfpack'), 0o755);
// The stand-in needs cp; the system folders have no gltfpack.
const withFake = `${fake}:/usr/bin:/bin`;

const run = (path: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(node, [bin, 'assets', 'optimize', ...args], { encoding: 'utf8', timeout: 55_000, env: { ...proc.env, PATH: path, ...env } });
  return { code: r.status as number, out: r.stdout as string, err: r.stderr as string };
};

describe.skipIf(!built || windows)('openflow3d assets optimize', () => {
  it('checks its arguments before looking for gltfpack', () => {
    const bad: [string[], RegExp][] = [
      [[tote], /needs an input and an output file: openflow3d assets optimize <in\.glb> <out\.glb>, got 1 file/],
      [[join(dir, 'missing.glb'), join(dir, 'o.glb')], /missing\.glb: no such file/],
      [[dir, join(dir, 'o.glb')], /: not a file/],
      [[notes, join(dir, 'o.glb')], /notes\.txt: expected a \.glb or \.gltf model/],
      [[tote, join(dir, 'o.png')], /o\.png: the output must end in \.glb or \.gltf/],
      [[tote, tote], /the output is the input file; write to another file/],
      [[tote, join(dir, '.', 'tote.glb')], /the output is the input file/],
      [[tote, join(dir, 'nope', 'o.glb')], /the folder .*nope does not exist/],
      [[tote, join(dir, 'o.glb'), '--simplify', '0'], /--simplify must be a number > 0, not "0"/],
      [[tote, join(dir, 'o.glb'), '--simplify', '2'], /--simplify must be at most 1/],
    ];
    for (const [args, msg] of bad) {
      const r = run(empty, args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err).toMatch(msg);
      expect(r.err).not.toMatch(/gltfpack is not installed/);
    }
  }, 60_000);

  it('without gltfpack: says how to install it and shows the command it would run', () => {
    const r = run(empty, [tote, join(dir, 'o.glb'), '--simplify', '0.5', '--ktx2', '--keep-names']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/gltfpack is not installed\. Install it \(npm install -g gltfpack/);
    expect(r.err).toContain(`gltfpack -i ${tote} -o ${join(dir, 'o.glb')} -cc -si 0.5 -tc -kn -km`);
    expect(existsSync(join(dir, 'o.glb'))).toBe(false);
  }, 60_000);

  it('with gltfpack: passes the right arguments and reports the sizes', () => {
    const out = join(dir, 'small.glb');
    const r = run(withFake, [tote, out, '--simplify', '0.25']);
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(argsFile, 'utf8').trim()).toBe(`-i ${tote} -o ${out} -cc -si 0.25`);
    expect(r.out).toMatch(/tote\.glb \d+ KB → .*small\.glb \d+ KB \(-?\d+% smaller\)/);
    expect(r.out).toMatch(/Load it with loadModels\(\)/);
  }, 60_000);

  it('when gltfpack fails, or writes nothing, the command fails and says so', () => {
    const r = run(withFake, [tote, join(dir, 'f.glb')], { FAIL: '1' });
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/gltfpack failed with exit code 3; .*f\.glb was not written/);
    const r2 = run(withFake, [tote, join(dir, 'g.glb')], { NO_OUT: '1' });
    expect(r2.code).toBe(1);
    expect(r2.err).toMatch(/gltfpack reported success but did not write .*g\.glb/);
  }, 60_000);
});
