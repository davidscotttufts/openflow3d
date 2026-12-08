import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { spawnSync } = await mod('node:child_process');
const { mkdtempSync, writeFileSync, copyFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const node = (globalThis as any).process.execPath as string;

// Needs dist/ (npm run build); skipped before it.
const built = distFresh() && (await import(/* @vite-ignore */ '../bin/build-scene.mjs' as string).then(() => true).catch(() => false));
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-build-models-'));
copyFileSync(new URL('../examples/assets/tote.glb', import.meta.url).pathname, join(dir, 'tote.glb'));
writeFileSync(join(dir, 'not-a-model.glb'), 'notglb!');
const models = (name: string, content: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
};
const scenario = () => goodsToPersonSpec({ stations: 2 });
const build = async (modelsFile: string, extra: object = {}) => {
  // @ts-expect-error plain JS module
  const { buildScenePage } = await import('../bin/build-scene.mjs');
  return buildScenePage({ scenario: scenario(), modelsFile, ...extra });
};
const errorOf = async (modelsFile: string, extra: object = {}): Promise<Error & { file?: string }> => {
  try {
    await build(modelsFile, extra);
  } catch (e) {
    return e as Error & { file?: string };
  }
  throw new Error('expected the build to fail');
};

describe('page builder: models.json errors name models.json (or the model file), in plain words', () => {
  it.skipIf(!built)('a slot that is not a model or an object', async () => {
    const f = models('m1.json', { 'load:tote': 5 });
    const e = await errorOf(f);
    expect(e.message).toBe(`${f}: slot "load:tote": must be a model (a file name) or an object with "src", got 5`);
    expect(e.file).toBe(f);
  });

  it.skipIf(!built)('bad options: lod, scale, distance, missing src, unknown and code-only options, all listed at once', async () => {
    const f = models('m2.json', {
      'load:tote': { src: 'tote.glb', lod: 'near' },
      operator: { src: 'tote.glb', scale: 'big', lod: [{ distance: -5, src: 'tote.glb' }] },
      'aisle.lift': { scael: 2 },
      'aisle.shuttle': { src: 'tote.glb', animation: { drive: 'x' } },
    });
    const { message } = await errorOf(f);
    expect(message.startsWith(`${f}: `)).toBe(true);
    expect(message).toContain('slot "load:tote": lod must be a list of { distance, src }, got "near"');
    expect(message).toContain('slot "operator": scale must be a number > 0');
    expect(message).toContain('slot "operator": lod[0].distance must be a number of metres >= 0, got -5');
    expect(message).toContain('slot "aisle.lift": src must be a model file name');
    expect(message).toContain('slot "aisle.lift": unknown option "scael"');
    expect(message).toContain('slot "aisle.shuttle": animation.drive is not supported in models.json');
    expect(message).not.toMatch(/is not a function|must be of type string/);
  });

  it.skipIf(!built)('a file that is not a GLB, or missing, is named with its slot', async () => {
    const bad = await errorOf(models('m3.json', { 'load:tote': 'not-a-model.glb' }));
    expect(bad.message).toMatch(/m3\.json: slot "load:tote" \(not-a-model\.glb\): not a glTF\/GLB file/);
    const missing = await errorOf(models('m4.json', { 'load:tote': { src: 'tote.glb', lod: [{ distance: 30, src: 'gone.glb' }] } }));
    expect(missing.message).toMatch(/m4\.json: slot "load:tote" \(gone\.glb\): model file not found \(looked for .*gone\.glb\)/);
  });

  it.skipIf(!built)('models.json that is not JSON, not an object, or missing', async () => {
    expect((await errorOf(models('bad.json', '{bad'))).message).toMatch(/bad\.json: not valid JSON \(/);
    expect((await errorOf(models('arr.json', [1, 2]))).message).toMatch(/arr\.json: must be a JSON object of slot: model/);
    expect((await errorOf(join(dir, 'nope.json'))).message).toMatch(/nope\.json: file not found/);
  });

  it.skipIf(!built)('a truncated GLB says it is truncated', async () => {
    const { readFileSync } = await mod('node:fs');
    const whole = readFileSync(join(dir, 'tote.glb'));
    writeFileSync(join(dir, 'cut.glb'), whole.subarray(0, 100));
    const e = await errorOf(models('m5.json', { 'load:tote': 'cut.glb' }));
    expect(e.message).toMatch(/m5\.json: slot "load:tote" \(cut\.glb\): GLB is truncated: its header says \d+ bytes, the file has 100/);
  });

  it.skipIf(!built)('good models.json still builds; --strict slot typos name models.json', async () => {
    const ok = await build(models('ok.json', { 'load:tote': { src: 'tote.glb', scale: [1, 1, 1], up: 'y', lod: [{ distance: 40, src: null }] } }));
    expect(ok.report[0]).toMatch(/^model tote\.glb: /);
    const f = models('typo.json', { 'laod:tote': 'tote.glb' });
    expect((await build(f)).warnings[0]).toMatch(/typo\.json: unknown model slot "laod:tote"/);
    expect((await errorOf(f, { strict: true })).message).toMatch(/^.*typo\.json: unknown model slot "laod:tote"/);
  });

  it.skipIf(!built)('the CLI blames models.json, not the scenario', () => {
    const sc = join(dir, 'scene.json');
    writeFileSync(sc, JSON.stringify(scenario()));
    const r = spawnSync(node, [new URL('../bin/openflow3d.mjs', import.meta.url).pathname, 'build', sc, '-o', join(dir, 'out.html'), '--models', models('cli.json', { 'load:tote': { src: 'tote.glb', lod: 'near' } })], { encoding: 'utf8', timeout: 55_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/cli\.json: slot "load:tote": lod must be a list/);
    expect(r.stderr).not.toContain('scene.json');
  }, 60_000);
});

describe('page builder: strings', () => {
  it.skipIf(!built)('unknown string keys are warnings; text where a function is needed is an error naming the strings file', async () => {
    // @ts-expect-error plain JS module
    const { buildScenePage } = await import('../bin/build-scene.mjs');
    const ok = buildScenePage({ scenario: scenario(), strings: { play: 'Lire', bogusKey: 'x' }, stringsFile: 'fr.json' });
    expect(ok.warnings).toEqual(['fr.json: unknown string key "bogusKey": it is never shown']);
    let err: (Error & { file?: string }) | undefined;
    try {
      buildScenePage({ scenario: scenario(), strings: { loadsInSystem: 'x' }, stringsFile: 'fr.json' });
    } catch (e) {
      err = e as Error & { file?: string };
    }
    expect(err?.message).toMatch(/^fr\.json: strings\.loadsInSystem must be a function/);
    expect(err?.file).toBe('fr.json');
  });
});

describe('page builder: a malformed strings file is blamed on the strings file', () => {
  const stringsFile = (name: string, content: string) => {
    const p = join(dir, name);
    writeFileSync(p, content);
    return p;
  };
  it.skipIf(!built)('buildScenePage: strings that are not an object, a bad lang or a bad locale name the strings file', async () => {
    // @ts-expect-error plain JS module
    const { buildScenePage } = await import('../bin/build-scene.mjs');
    const fails = (extra: object): Error & { file?: string } => {
      try {
        buildScenePage({ scenario: scenario(), stringsFile: 'de.json', ...extra });
      } catch (e) {
        return e as Error & { file?: string };
      }
      throw new Error('expected the build to fail');
    };
    for (const [extra, msg] of [
      [{ strings: null }, /^de\.json: must be a JSON object of "key": "text" \(with an optional "lang"\), got null/],
      [{ strings: ['a'] }, /^de\.json: must be a JSON object .*got a list/],
      [{ strings: 'Lire' }, /^de\.json: must be a JSON object .*got string/],
      [{ strings: {}, lang: 5 }, /^de\.json: lang must be a language tag such as "de" or "pt-BR", got 5/],
      [{ strings: {}, lang: 'de"><script>' }, /^de\.json: lang must be a language tag/],
      [{ strings: { locale: 'xx_bogus!' } }, /^de\.json: strings\.locale must be a BCP 47 language tag such as "de-DE", got "xx_bogus!"/],
    ] as const) {
      const e = fails(extra);
      expect(e.message).toMatch(msg);
      expect(e.file).toBe('de.json');
    }
    expect(buildScenePage({ scenario: scenario(), strings: { play: 'Abspielen', locale: 'de-CH' }, lang: 'de', stringsFile: 'de.json' }).html).toContain('<html lang="de">');
  });

  it.skipIf(!built)('openflow3d build --strings: {"lang":5}, null and a list fail naming the strings file, not the scenario', () => {
    const sc = join(dir, 'sc.json');
    writeFileSync(sc, JSON.stringify(scenario()));
    for (const [content, msg] of [
      ['{"lang":5}', /lang must be a language tag/],
      ['null', /must be a JSON object .*got null/],
      ['["a"]', /must be a JSON object .*got a list/],
      ['{"play":5}', /strings\.play must be text/],
    ] as const) {
      const f = stringsFile('bad-strings.json', content);
      const r = spawnSync(node, [new URL('../bin/openflow3d.mjs', import.meta.url).pathname, 'build', sc, '-o', join(dir, 'out.html'), '--strings', f], { encoding: 'utf8', timeout: 55_000 });
      expect(r.status, content).toBe(1);
      expect(r.stderr).toMatch(new RegExp(`^${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `));
      expect(r.stderr).toMatch(msg);
      expect(r.stderr).not.toMatch(/sc\.json|is not a function|Cannot destructure/);
    }
  }, 60_000);
});

