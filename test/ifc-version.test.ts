import { afterEach, describe, expect, it, vi } from 'vitest';
import { importIfc, IfcReaderMissingError, IfcReaderVersionError, WEB_IFC_RANGE, WEB_IFC_VERSION, type WebIfcModule } from '../src/ifc/index.js';
import { resetWebIfcWarnings, setWebIfcImporter } from '../src/ifc/load.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const real = await mod('web-ifc'); // any: the fakes subclass its IfcAPI
const hallText: string = readFileSync(new URL('../examples/ifc/small-hall.ifc', import.meta.url), 'utf8');
const expected = JSON.stringify((await importIfc(hallText, { backdrop: false })).layout);

// Fake web-ifc modules: the real one under another version, or with a method taken away.
const reporting = (version: string) =>
  class extends real.IfcAPI {
    GetVersion() {
      return version;
    }
  } as unknown as WebIfcModule['IfcAPI'];
const without = (name: string, value: unknown = undefined): WebIfcModule['IfcAPI'] => {
  const C = class extends real.IfcAPI {};
  Object.defineProperty(C.prototype, name, { value, configurable: true });
  return C;
};

afterEach(() => {
  setWebIfcImporter(undefined);
  resetWebIfcWarnings();
  vi.restoreAllMocks();
});

describe('web-ifc version and shape check', () => {
  it('rejects a version outside the range and a missing method with a typed error naming both versions and the method', async () => {
    const e = await importIfc(hallText, { webIfc: { IfcAPI: without('OpenModelFromCallback'), version: '0.0.70' } as WebIfcModule, backdrop: false }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(IfcReaderVersionError);
    const err = e as IfcReaderVersionError;
    expect(err.found).toBe('0.0.70');
    expect(err.tested).toBe(WEB_IFC_VERSION);
    expect(err.range).toBe(WEB_IFC_RANGE);
    expect(err.missing).toEqual(['OpenModelFromCallback']);
    expect(err.message).toContain('web-ifc 0.0.70');
    expect(err.message).toContain(`outside ${WEB_IFC_RANGE}`);
    expect(err.message).toContain('IfcAPI.OpenModelFromCallback');
    expect(err.message).toContain(`tested with web-ifc ${WEB_IFC_VERSION}`);
    expect(err.message).toContain(`npm install web-ifc@${WEB_IFC_VERSION}`);
  });

  it('rejects a version web-ifc reports after loading (0.1.0 and 0.0.78)', async () => {
    for (const v of ['0.1.0', '0.0.78']) {
      const e = await importIfc(hallText, { webIfc: { IfcAPI: reporting(v) }, backdrop: false }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(IfcReaderVersionError);
      expect((e as IfcReaderVersionError).found).toBe(v);
      expect((e as IfcReaderVersionError).missing).toEqual([]);
      expect((e as Error).message).toMatch(new RegExp(`web-ifc ${v.replace(/\./g, '\\.')}: its version is outside`));
    }
  });

  it('rejects a method that is missing, or that takes too few arguments, even at the tested version', async () => {
    const gone = await importIfc(hallText, { webIfc: { IfcAPI: without('StreamAllMeshes') }, backdrop: false }).catch((x: unknown) => x);
    expect(gone).toBeInstanceOf(IfcReaderVersionError);
    expect((gone as IfcReaderVersionError).found).toBeUndefined();
    expect((gone as IfcReaderVersionError).missing).toEqual(['StreamAllMeshes']);
    expect((gone as Error).message).toContain('a web-ifc that does not say its version');
    const short = await importIfc(hallText, { webIfc: { IfcAPI: without('GetLine', (_model: number) => null), version: WEB_IFC_VERSION } as WebIfcModule, backdrop: false }).catch((x: unknown) => x);
    expect(short).toBeInstanceOf(IfcReaderVersionError);
    expect((short as IfcReaderVersionError).missing).toEqual(['GetLine (takes 1 arguments, needs 2)']);
    // SetWasmPath is needed only when wasmPath is given.
    const noPath = without('SetWasmPath');
    expect(JSON.stringify((await importIfc(hallText, { webIfc: { IfcAPI: noPath }, backdrop: false })).layout)).toBe(expected);
    const e = await importIfc(hallText, { webIfc: { IfcAPI: noPath }, wasmPath: '/wasm/', backdrop: false }).catch((x: unknown) => x);
    expect((e as IfcReaderVersionError).missing).toEqual(['SetWasmPath']);
  });

  it('reads a newer version in the range, warning once that it was tested with 0.0.79', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await importIfc(hallText, { webIfc: { IfcAPI: reporting('0.0.85') }, backdrop: false });
    expect(JSON.stringify(r.layout)).toBe(expected);
    // Another module of the same version: no second warning.
    await importIfc(hallText, { webIfc: { IfcAPI: reporting('0.0.85') }, backdrop: false });
    const ours = warn.mock.calls.filter((c) => String(c[0]).startsWith('openflow3d/ifc'));
    expect(ours).toEqual([[`openflow3d/ifc: using web-ifc 0.0.85; openflow3d is tested with ${WEB_IFC_VERSION}.`]]);
  });

  it('says nothing for the tested version itself', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await importIfc(hallText, { webIfc: { IfcAPI: real.IfcAPI }, backdrop: false });
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('openflow3d/ifc'))).toEqual([]);
  });

  it('checks the version from the installed package.json before loading the wasm', async () => {
    let made = 0;
    const counting = class extends real.IfcAPI {
      Init(...a: any[]) {
        made++;
        return super.Init(...a);
      }
    };
    setWebIfcImporter(async () => ({ IfcAPI: counting }), async () => '0.3.0');
    const e = await importIfc(hallText, { backdrop: false }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(IfcReaderVersionError);
    expect((e as IfcReaderVersionError).found).toBe('0.3.0');
    expect(made).toBe(0);
    // The same install at a newer version in range works.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setWebIfcImporter(async () => ({ IfcAPI: counting }), async () => '0.0.90');
    expect(JSON.stringify((await importIfc(hallText, { backdrop: false })).layout)).toBe(expected);
    expect(warn).toHaveBeenCalledWith(`openflow3d/ifc: using web-ifc 0.0.90; openflow3d is tested with ${WEB_IFC_VERSION}.`);
  });

  it('the missing-package message gives the tested version and the accepted range', async () => {
    setWebIfcImporter(() => import(/* @vite-ignore */ ['web-ifc', 'not', 'installed'].join('-')));
    const e = await importIfc(hallText).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(IfcReaderMissingError);
    expect((e as Error).message).toContain(`npm install web-ifc@${WEB_IFC_VERSION}`);
    expect((e as Error).message).toContain(`any version ${WEB_IFC_RANGE} is accepted`);
  });
});
