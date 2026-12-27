// Binary FMUs in openflow3d/cosim: the modelDescription.xml reader (FMI 2.0
// and 3.0, hand-written fixtures of an invented tank), the zip reader and its
// refusals, the opt-in refusal, the missing or wrong koffi, wrong platform,
// FMI 1.0 and model-exchange-only FMUs, and the FMI call sequence through a
// fake FFI layer. When a C compiler and koffi are there, two test FMUs
// (test/fixtures/fmu/tank2.c and tank3.c) are built and run for real, coupled
// to openflow3d; their rows must match the reference tank's. Set
// OPENFLOW3D_TEST_FMU to the path of any co-simulation FMU to also load,
// step and terminate it.
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  CoSimulation,
  CosimError,
  FmuError,
  SimParticipant,
  TankParticipant,
  fmuCosimModel,
  fmuPlatform,
  parseFmuModelDescription,
  type CosimModel,
} from '../src/cosim/index.js';
import { FmuParticipant, FmuRuntimeMissingError, FmuRuntimeVersionError, KOFFI_RANGE, KOFFI_VERSION, loadFmu, type FmuNativeInstance, type FmuNativeKind, type FmuRuntime } from '../src/cosim/node.js';
import { checkKoffi, setKoffiImporter } from '../src/cosim/fmu-koffi.js';
import { parseXml, XmlError } from '../src/cosim/xml.js';
import { ZipError, readZip } from '../src/cosim/zip-read.js';
import { crc32 } from '../src/usd/zip.js';

const mod = (m: string) => import(m) as Promise<any>;
const fs = await mod('node:fs');
const zlib = await mod('node:zlib');
const { join } = await mod('node:path');
const { tmpdir } = await mod('node:os');
const { spawnSync } = await mod('node:child_process');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;
const at = (p: string): string => fileURLToPath(new URL(`../${p}`, import.meta.url));
const fixture = (f: string): string => fs.readFileSync(at(`test/fixtures/fmu/${f}`), 'utf8');
const inflate = (d: Uint8Array, max: number) => zlib.inflateRawSync(d, { maxOutputLength: Math.max(1, max) });

afterEach(() => setKoffiImporter(undefined));

/** A zip archive: stored or deflated entries, optionally with Unix mode bits (to make a symbolic link). */
function zip(files: [string, string | Uint8Array, { deflate?: boolean; mode?: number }?][]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content, o = {}] of files) {
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const packed: Uint8Array = o.deflate ? zlib.deflateRawSync(data) : data;
    const n = enc.encode(name);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(8, o.deflate ? 8 : 0, true);
    lh.setUint32(14, crc32(data), true);
    lh.setUint32(18, packed.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, n.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, (o.mode !== undefined ? 3 : 0) << 8 | 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(10, o.deflate ? 8 : 0, true);
    ch.setUint32(16, crc32(data), true);
    ch.setUint32(20, packed.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, n.length, true);
    ch.setUint32(38, ((o.mode ?? 0) << 16) >>> 0, true);
    ch.setUint32(42, offset, true);
    locals.push(new Uint8Array(lh.buffer), n, packed);
    central.push(new Uint8Array(ch.buffer), n);
    offset += 30 + n.length + packed.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const parts = [...locals, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((s, b) => s + b.length, 0));
  let p = 0;
  for (const b of parts) {
    out.set(b, p);
    p += b.length;
  }
  return out;
}

const scratch = fs.mkdtempSync(join(tmpdir(), 'of3d-fmu-test-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
let fileNo = 0;
function writeFmu(files: [string, string | Uint8Array, { deflate?: boolean; mode?: number }?][]): string {
  const p = join(scratch, `t${++fileNo}.fmu`);
  fs.writeFileSync(p, zip(files));
  return p;
}

const plat = fmuPlatform(proc.platform, proc.arch);
const binFolder2 = plat.fmi2 ?? plat.fmi3 ?? 'linux64';
const binFolder3 = plat.fmi3 ?? 'x86_64-linux';

describe('modelDescription.xml', () => {
  it('reads an FMI 2.0 co-simulation description: variables, defaults, units from declared types', () => {
    const d = parseFmuModelDescription(fixture('tank2.xml'));
    expect(d.fmiVersion).toBe('2.0');
    expect(d.modelName).toBe('tank');
    expect(d.token).toBe('{a1f0c3d2-0000-4000-8000-7a6e6b000002}');
    expect(d.description).toBe('dV/dt = gain × inflow − drain × V');
    expect(d.coSimulation).toEqual({ modelIdentifier: 'tank2', canGetAndSetFMUState: true, canHandleVariableCommunicationStepSize: true });
    expect(d.modelExchange).toBeUndefined();
    expect(d.defaultExperiment).toEqual({ startTime: 0, stopTime: 10, stepSize: 1 });
    expect(d.variables.map((v) => [v.name, v.type, v.causality, v.variability, v.valueReference])).toEqual([
      ['inflow', 'Real', 'input', 'continuous', 1],
      ['level', 'Real', 'output', 'continuous', 2],
      ['gain', 'Real', 'parameter', 'fixed', 3],
      ['drain', 'Real', 'parameter', 'tunable', 4],
      ['level0', 'Real', 'parameter', 'fixed', 5],
      ['steps', 'Integer', 'output', 'discrete', 6],
      ['overflow', 'Boolean', 'output', 'discrete', 7],
      ['der(level)', 'Real', 'local', 'continuous', 8],
    ]);
    expect(d.variables.find((v) => v.name === 'drain')).toMatchObject({ unit: '1/s', start: 0.1, initial: 'exact' });
  });

  it('reads an FMI 3.0 description: typed variables, String start, arrays marked', () => {
    const d = parseFmuModelDescription(fixture('tank3.xml'));
    expect(d.fmiVersion).toBe('3.0');
    expect(d.token).toBe('{a1f0c3d2-0000-4000-8000-7a6e6b000003}');
    expect(d.coSimulation).toEqual({ modelIdentifier: 'tank3', canGetAndSetFMUState: true, canHandleVariableCommunicationStepSize: true, hasEventMode: false });
    const by = Object.fromEntries(d.variables.map((v) => [v.name, v]));
    expect(by.steps).toMatchObject({ type: 'Int32', causality: 'output', variability: 'discrete' });
    expect(by.level).toMatchObject({ type: 'Float64', variability: 'continuous' });
    expect(by.drain!.unit).toBe('1/s');
    expect(by.alarmAt).toMatchObject({ type: 'UInt8', start: 10 });
    expect(by.label!.start).toBe('tank & drain');
    expect(by.profile).toMatchObject({ array: true });
    expect(by.profile!.start).toBeUndefined();
  });

  it('turns it into a co-simulation model: inputs, outputs and parameters; other types skipped; names made safe', () => {
    const d3 = fmuCosimModel(parseFmuModelDescription(fixture('tank3.xml')));
    expect(d3.model.variables.map((v) => `${v.name}:${v.type}:${v.causality}`)).toEqual([
      'inflow:Float64:input',
      'level:Float64:output',
      'gain:Float64:parameter',
      'drain:Float64:parameter',
      'level0:Float64:parameter',
      'steps:Int64:output',
      'overflow:Boolean:output',
      'alarmAt:Int64:parameter',
    ]);
    expect(d3.skipped).toEqual([
      { name: 'label', why: 'String variables are not passed' },
      { name: 'profile', why: 'arrays are not passed' },
    ]);
    expect(d3.model.capabilities).toEqual({ canGetAndSetState: true, mightReturnEarly: false });
    expect(d3.model.stepSize).toBe(1);
    const d2 = fmuCosimModel(parseFmuModelDescription(fixture('tank2.xml')), { variables: ['inflow', 'level', 'der(level)'] });
    expect(d2.renamed).toEqual({ 'der(level)': 'der_level_' });
    expect(d2.model.variables.map((v) => [v.name, v.causality])).toEqual([
      ['inflow', 'input'],
      ['level', 'output'],
      ['der_level_', 'output'],
    ]);
    expect(() => fmuCosimModel(parseFmuModelDescription(fixture('tank2.xml')), { variables: ['nope'] })).toThrow(/no variable "nope"/);
  });

  it('refuses other FMI versions, a document type declaration, and missing parts', () => {
    expect(() => parseFmuModelDescription('<fmiModelDescription fmiVersion="1.0" modelName="m" guid="g"/>')).toThrow(/FMI version "1.0" is not supported.*FMI 1.0 FMUs can be converted/);
    expect(() => parseFmuModelDescription('<!DOCTYPE x [<!ENTITY a "b">]><fmiModelDescription fmiVersion="2.0"/>')).toThrow(/document type declaration/);
    expect(() => parseFmuModelDescription('<fmiModelDescription fmiVersion="2.0" modelName="m"/>')).toThrow(/guid is missing/);
    expect(() => parseFmuModelDescription('<model/>')).toThrow(/not <fmiModelDescription>/);
    expect(() => parseFmuModelDescription('<fmiModelDescription fmiVersion="2.0" modelName="m" guid="g"><ModelVariables><ScalarVariable name="x"><Real/></ScalarVariable></ModelVariables></fmiModelDescription>')).toThrow(
      /no valid valueReference/,
    );
  });

  it('the XML reader: entities, comments, CDATA skipped; malformed documents refused', () => {
    const r = parseXml('<?xml version="1.0"?><!-- c --><a x="1 &lt; 2 &#x41;&#66;"><b/><![CDATA[<c/>]]><c y=\'q\'></c></a>');
    expect(r).toEqual({ name: 'a', attrs: { x: '1 < 2 AB' }, children: [{ name: 'b', attrs: {}, children: [] }, { name: 'c', attrs: { y: 'q' }, children: [] }] });
    expect(() => parseXml('<a><b></a>')).toThrow(XmlError);
    expect(() => parseXml('<a x="&foo;"/>')).toThrow(/unknown entity/);
    expect(() => parseXml('<a/><b/>')).toThrow(/second root/);
    expect(() => parseXml('<a x="1" x="2"/>')).toThrow(/twice/);
    expect(() => parseXml('<a>')).toThrow(/not closed/);
  });

  it('names FMI platforms', () => {
    expect(fmuPlatform('darwin', 'arm64')).toEqual({ fmi3: 'aarch64-darwin', fmi2: 'darwin64', extension: '.dylib' });
    expect(fmuPlatform('linux', 'x64')).toEqual({ fmi3: 'x86_64-linux', fmi2: 'linux64', extension: '.so' });
    expect(fmuPlatform('linux', 'arm64')).toEqual({ fmi3: 'aarch64-linux', extension: '.so' });
    expect(fmuPlatform('win32', 'x64')).toEqual({ fmi3: 'x86_64-windows', fmi2: 'win64', extension: '.dll' });
  });
});

describe('zip reader', () => {
  it('reads stored and deflated entries and checks their CRC', () => {
    const files = readZip(zip([['a.txt', 'hello'], ['dir/b.txt', 'x'.repeat(5000), { deflate: true }]]), inflate);
    expect(files.map((f) => [f.name, f.data.length])).toEqual([
      ['a.txt', 5],
      ['dir/b.txt', 5000],
    ]);
    const bad = zip([['a.txt', 'hello']]);
    bad[30 + 5] = bad[30 + 5]! ^ 1; // flip a bit of the data
    expect(() => readZip(bad, inflate)).toThrow(/CRC/);
  });

  it('refuses paths out of the folder, links, too many bytes, and what is not a zip', () => {
    for (const name of ['../evil', 'a/../../evil', '/etc/x', 'C:/x', 'a\\b']) expect(() => readZip(zip([[name, 'x']]), inflate)).toThrow(/unsafe path/);
    expect(() => readZip(zip([['link', 'target', { mode: 0o120777 }]]), inflate)).toThrow(/symbolic link/);
    expect(() => readZip(zip([['big', 'x'.repeat(2000), { deflate: true }]]), inflate, { maxTotalBytes: 1000 })).toThrow(/more than 1000 bytes/);
    expect(() => readZip(new TextEncoder().encode('not a zip at all, just text that goes on'), inflate)).toThrow(ZipError);
  });
});

/** A JS tank behind the native interface, recording every FMI call. */
function fakeRuntime(opts: { fmi?: '2.0' | '3.0'; failStepAt?: number; fatal?: boolean; refuse?: boolean } = {}) {
  const calls: string[] = [];
  const opened: { libraryPath: string; resourceLocation?: string; token?: string } = { libraryPath: '' };
  let logFn: (s: number, c: string, m: string) => void = () => undefined;
  const st = { inflow: 0, level: 0, gain: 1, drain: 0.1, level0: 0, steps: 0, time: 0 };
  const saved = new Map<number, typeof st>();
  let nextState = 100;
  const real = (vr: number) => [0, st.inflow, st.level, st.gain, st.drain, st.level0][vr]!;
  const inst: FmuNativeInstance = {
    enterInitializationMode(start, stop) {
      calls.push(`enter(${start},${stop})`);
      st.time = start;
      st.level = st.level0;
      return 0;
    },
    exitInitializationMode() {
      calls.push('exit');
      return 0;
    },
    get(kind: FmuNativeKind, vrs) {
      calls.push(`get ${kind} [${[...vrs]}]`);
      return { status: 0, values: [...vrs].map((vr) => (vr === 6 ? st.steps : vr === 7 ? st.level > 10 : real(vr))) };
    },
    set(kind, vrs, values) {
      calls.push(`set ${kind} [${[...vrs]}]=${values}`);
      const [vr, v] = [vrs[0]!, values[0] as number];
      if (vr === 1) st.inflow = v;
      else if (vr === 3) st.gain = v;
      else if (vr === 4) st.drain = v;
      else if (vr === 5) st.level0 = v;
      return 0;
    },
    doStep(t, h, noSet) {
      calls.push(`doStep(${t},${h},${noSet})`);
      if (opts.failStepAt !== undefined && t >= opts.failStepAt) {
        logFn(3, 'logStatusError', 'the tank burst');
        return { status: opts.fatal ? 4 : 3 };
      }
      st.level = TankParticipant.next(st.level, st.inflow, h, st.gain, st.drain);
      st.time = t + h;
      st.steps++;
      return { status: 0 };
    },
    getState() {
      calls.push('getState');
      saved.set(nextState, { ...st });
      return { status: 0, state: nextState++ };
    },
    setState(s) {
      calls.push(`setState(${s})`);
      Object.assign(st, saved.get(s as number));
      return 0;
    },
    freeState(s) {
      calls.push(`freeState(${s})`);
      saved.delete(s as number);
      return 0;
    },
    terminate() {
      calls.push('terminate');
      return 0;
    },
    free() {
      calls.push('free');
    },
  };
  const runtime: FmuRuntime = {
    name: 'fake',
    open(o) {
      calls.push(`open ${o.fmiVersion} ${o.modelIdentifier}`);
      opened.libraryPath = o.libraryPath;
      logFn = o.log;
      return {
        instantiate(i) {
          calls.push(`instantiate ${i.instanceName}`);
          opened.resourceLocation = i.resourceLocation;
          opened.token = i.token;
          if (opts.refuse) {
            o.log(3, 'logStatusError', 'licence check failed');
            return null;
          }
          return inst;
        },
        close() {
          calls.push('close');
        },
      };
    },
  };
  return { runtime, calls, opened };
}

const tank2Fmu = () =>
  writeFmu([
    ['modelDescription.xml', fixture('tank2.xml'), { deflate: true }],
    [`binaries/${binFolder2}/tank2${plat.extension}`, 'not really a library'],
    ['resources/readme.txt', 'resources'],
  ]);

describe('loadFmu', () => {
  it('refuses unless the caller allows native code, before touching the file', async () => {
    await expect(loadFmu('/nowhere.fmu', {} as any)).rejects.toThrow(/native code that runs inside this process with all of its rights.*allowNativeCode: true/);
    await expect(loadFmu('/nowhere.fmu', { allowNativeCode: 'yes' } as any)).rejects.toThrow(FmuError);
    await expect(loadFmu('/nowhere.fmu', undefined as any)).rejects.toThrow(/allowNativeCode/);
  });

  it('says how to install koffi when it is missing, and refuses a koffi outside the range', async () => {
    setKoffiImporter(async () => {
      throw Object.assign(new Error("Cannot find package 'koffi'"), { code: 'ERR_MODULE_NOT_FOUND' });
    });
    const p = tank2Fmu();
    const e = await loadFmu(p, { allowNativeCode: true }).catch((x) => x);
    expect(e).toBeInstanceOf(FmuRuntimeMissingError);
    expect(e.message).toContain(`npm install koffi@${KOFFI_VERSION}`);
    setKoffiImporter(async () => ({ version: '2.9.0', load() {} }));
    const v = await loadFmu(p, { allowNativeCode: true }).catch((x) => x);
    expect(v).toBeInstanceOf(FmuRuntimeVersionError);
    expect(v.message).toMatch(/2\.9\.0 is outside >=3\.5\.0 <4\.0\.0.*koffi\.proto/);
    expect(() => checkKoffi({ version: '4.0.0' })).toThrow(FmuRuntimeVersionError);
    expect(KOFFI_RANGE).toBe(JSON.parse(fs.readFileSync(at('package.json'), 'utf8')).peerDependencies.koffi);
    expect(JSON.parse(fs.readFileSync(at('package.json'), 'utf8')).peerDependenciesMeta.koffi).toEqual({ optional: true });
  });

  it('refuses a wrong platform, a model-exchange FMU, FMI 1.0, and a file that is not an FMU', async () => {
    const { runtime } = fakeRuntime();
    const other = writeFmu([
      ['modelDescription.xml', fixture('tank2.xml')],
      ['binaries/someos64/tank2.bin', 'x'],
      ['sources/tank2.c', 'int x;'],
    ]);
    await expect(loadFmu(other, { allowNativeCode: true, runtime })).rejects.toThrow(/no binary for this platform.*It has binaries for: someos64\. It has sources\/: build the binary/);
    const me = writeFmu([['modelDescription.xml', fixture('tank2.xml').replace(/<CoSimulation[^>]*\/>/, '<ModelExchange modelIdentifier="tank2"/>')]]);
    await expect(loadFmu(me, { allowNativeCode: true, runtime })).rejects.toThrow(/model-exchange FMU only.*export a co-simulation FMU/);
    const path = writeFmu([['modelDescription.xml', fixture('tank2.xml').replace(/modelIdentifier="tank2"/, 'modelIdentifier="../../x"')]]);
    await expect(loadFmu(path, { allowNativeCode: true, runtime })).rejects.toThrow(/modelIdentifier "\.\.\/\.\.\/x" is not a C identifier/);
    const v1 = writeFmu([['modelDescription.xml', '<fmiModelDescription fmiVersion="1.0" modelName="m" guid="g"/>']]);
    await expect(loadFmu(v1, { allowNativeCode: true, runtime })).rejects.toThrow(/FMI version "1.0" is not supported/);
    await expect(loadFmu(writeFmu([['readme.txt', 'x']]), { allowNativeCode: true, runtime })).rejects.toThrow(/no modelDescription.xml/);
    const notZip = join(scratch, 'plain.fmu');
    fs.writeFileSync(notZip, 'hello');
    await expect(loadFmu(notZip, { allowNativeCode: true, runtime })).rejects.toThrow(/not a readable FMU archive/);
    await expect(loadFmu(join(scratch, 'missing.fmu'), { allowNativeCode: true, runtime })).rejects.toThrow(/does not exist/);
  });

  it('makes the FMI calls in order and removes the unpacked folder at the end', async () => {
    const { runtime, calls, opened } = fakeRuntime();
    const fmu = await loadFmu(tank2Fmu(), { allowNativeCode: true, runtime, variables: ['inflow', 'level', 'drain', 'steps', 'overflow'] });
    expect(fmu).toBeInstanceOf(FmuParticipant);
    expect(fmu.name).toBe('tank2');
    expect(fmu.runtime).toBe('fake');
    expect(opened.libraryPath.endsWith(join('binaries', binFolder2, `tank2${plat.extension}`))).toBe(true);
    expect(opened.resourceLocation).toMatch(/^file:\/\/.*\/resources$/);
    expect(opened.token).toBe('{a1f0c3d2-0000-4000-8000-7a6e6b000002}');
    const dir = opened.libraryPath.slice(0, opened.libraryPath.indexOf(`${join('binaries', binFolder2)}`));
    expect(fs.existsSync(join(dir, 'resources', 'readme.txt'))).toBe(true);
    fmu.setValues({ drain: 0.2 });
    fmu.enterInitializationMode(0, 10);
    fmu.exitInitializationMode();
    fmu.setValues({ inflow: 2 });
    fmu.doStep(0, 1);
    const got = fmu.getValues(['level', 'steps', 'overflow']);
    expect(got.level).toBeCloseTo(TankParticipant.next(0, 2, 1, 1, 0.2), 12);
    expect(got.steps).toBe(1);
    expect(got.overflow).toBe(false);
    const s = fmu.getState();
    fmu.doStep(1, 1);
    fmu.setState(s);
    expect(fmu.time).toBe(1);
    expect(fmu.getValues(['steps']).steps).toBe(1);
    fmu.freeState(s);
    fmu.terminate();
    expect(calls).toEqual([
      'open 2.0 tank2',
      'instantiate tank2',
      'set Real [4]=0.2',
      'enter(0,10)',
      'get Real [2]',
      'get Integer [6]',
      'get Boolean [7]',
      'exit',
      'get Real [2]',
      'get Integer [6]',
      'get Boolean [7]',
      'set Real [1]=2',
      'get Real [2]',
      'get Integer [6]',
      'get Boolean [7]',
      'doStep(0,1,false)',
      'get Real [2]',
      'get Integer [6]',
      'get Boolean [7]',
      'getState',
      'doStep(1,1,false)',
      'get Real [2]',
      'get Integer [6]',
      'get Boolean [7]',
      'setState(100)',
      'freeState(100)',
      'terminate',
      'free',
      'close',
    ]);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('reports errors with what the FMU logged; after a fatal error no further call, not even free', async () => {
    const a = fakeRuntime({ failStepAt: 1 });
    const fmu = await loadFmu(tank2Fmu(), { allowNativeCode: true, runtime: a.runtime });
    fmu.enterInitializationMode(0);
    fmu.exitInitializationMode();
    fmu.doStep(0, 1);
    expect(() => fmu.doStep(1, 1)).toThrow(/doStep from 1 s by 1 s returned Error; the FMU logged: \[Error logStatusError\] the tank burst/);
    expect(fmu.log.at(-1)).toEqual({ status: 3, category: 'logStatusError', message: 'the tank burst' });
    fmu.terminate();
    expect(a.calls.slice(-3)).toEqual(['terminate', 'free', 'close']);

    const b = fakeRuntime({ failStepAt: 0, fatal: true });
    const f2 = await loadFmu(tank2Fmu(), { allowNativeCode: true, runtime: b.runtime });
    f2.enterInitializationMode(0);
    f2.exitInitializationMode();
    expect(() => f2.doStep(0, 1)).toThrow(/returned Fatal/);
    expect(() => f2.setValues({ inflow: 1 })).toThrow(/fatal error; setValues is not possible/);
    f2.terminate();
    expect(b.calls.slice(-2)).toEqual(['doStep(0,1,false)', 'close']);

    const c = fakeRuntime({ refuse: true });
    await expect(loadFmu(tank2Fmu(), { allowNativeCode: true, runtime: c.runtime })).rejects.toThrow(/refused to instantiate: licence check failed/);
    expect(c.calls.at(-1)).toBe('close');
  });

  it('checks integer ranges and holds a fixed-step FMU to one step size', async () => {
    const { runtime } = fakeRuntime();
    const xml = fixture('tank2.xml').replace('canHandleVariableCommunicationStepSize="true"', 'canHandleVariableCommunicationStepSize="false"').replace('<ScalarVariable name="steps" valueReference="6" causality="output"', '<ScalarVariable name="steps" valueReference="6" causality="input"').replace('<Integer/>', '<Integer start="0"/>');
    const p = writeFmu([['modelDescription.xml', xml], [`binaries/${binFolder2}/tank2${plat.extension}`, 'x']]);
    const fmu = await loadFmu(p, { allowNativeCode: true, runtime });
    expect(() => fmu.setValues({ steps: 2 ** 31 })).toThrow(/Integer in the FMU: -2147483648 to 2147483647/);
    fmu.enterInitializationMode(0);
    fmu.exitInitializationMode();
    fmu.doStep(0, 0.5);
    expect(() => fmu.doStep(0.5, 0.25)).toThrow(/one fixed step size.*0.25 s asked after 0.5 s/);
    fmu.close();
    fmu.close();
  });

  it('couples to openflow3d through the master like any participant (fake FFI layer)', async () => {
    const { runtime } = fakeRuntime();
    const fmu = await loadFmu(tank2Fmu(), { allowNativeCode: true, runtime, name: 'tank' });
    const viaFmu = await coupled(fmu);
    const viaJs = await coupled(new TankParticipant('tank'));
    expect(viaFmu).toEqual(viaJs);
  });
});

/** A belt (a load every 2.5 s) feeding a tank its count; the rows of 10 s. */
const belt = {
  version: 1 as const,
  name: 'belt',
  seed: 3,
  nodes: [
    { type: 'source' as const, id: 'src', output: 'belt', interval: 2.5 },
    { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ straight: 4 }] }, speed: 1, exits: ['out'] },
    { type: 'sink' as const, id: 'out' },
  ],
};
const beltModel: CosimModel = { cosim: 1, name: 'belt', variables: [{ name: 'entered', type: 'Int64', causality: 'output', bind: { track: 'belt', field: 'entered' } }] };
async function coupled(tank: TankParticipant | FmuParticipant, algorithm: 'jacobi' | 'gauss-seidel' = 'gauss-seidel') {
  const plant = new SimParticipant({ name: 'plant', scenario: belt, model: beltModel });
  const co = new CoSimulation({ participants: [plant, tank], connections: [{ from: 'plant.entered', to: 'tank.inflow' }], algorithm, stepSize: 1, record: ['plant.entered', 'tank.level'] });
  await co.initialize();
  await co.run(10);
  await co.terminate();
  return co.rows.map((r) => ({ t: r.t, entered: r.values['plant.entered'], level: Math.round((r.values['tank.level'] as number) * 1e9) / 1e9 }));
}

// Real binaries: built here from test/fixtures/fmu/*.c when a C compiler and koffi are available.
const hasCc = proc.platform !== 'win32' && spawnSync('cc', ['--version'], { encoding: 'utf8' }).status === 0;
const hasKoffi = await import('koffi' as string).then(
  () => true,
  () => false,
);
const real = hasCc && hasKoffi && (proc.arch === 'x64' || proc.arch === 'arm64');

function buildFmu(src: string, xml: string, folder: string, id: string): string {
  const out = fs.mkdtempSync(join(scratch, 'build-'));
  const lib = join(out, `${id}${plat.extension}`);
  const args = ['-shared', '-fPIC', '-O1', '-o', lib, at(`test/fixtures/fmu/${src}`)];
  if (proc.platform !== 'darwin') args.push('-lm');
  const r = spawnSync('cc', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`cc failed: ${r.stderr}`);
  return writeFmu([
    ['modelDescription.xml', fixture(xml), { deflate: true }],
    [`binaries/${folder}/${id}${plat.extension}`, fs.readFileSync(lib), { deflate: true }],
  ]);
}

describe.skipIf(!real)('real binary FMUs built from C (needs cc and koffi)', () => {
  it('an FMI 2.0 FMU coupled to openflow3d gives the reference tank rows; states roll back; errors carry its log', async () => {
    const path = buildFmu('tank2.c', 'tank2.xml', binFolder2, 'tank2');
    const messages: string[] = [];
    const fmu = await loadFmu(path, { allowNativeCode: true, name: 'tank', onLog: (m) => messages.push(m.message) });
    expect(fmu.runtime).toMatch(/^koffi 3\./);
    expect(messages).toContain('instantiated');
    for (const algorithm of ['gauss-seidel', 'jacobi'] as const) {
      const f = algorithm === 'gauss-seidel' ? fmu : await loadFmu(path, { allowNativeCode: true, name: 'tank' });
      expect(await coupled(f, algorithm)).toEqual(await coupled(new TankParticipant('tank'), algorithm));
    }
    const g = await loadFmu(path, { allowNativeCode: true, variables: ['inflow', 'level', 'steps', 'overflow', 'der(level)'] });
    g.enterInitializationMode(0);
    g.exitInitializationMode();
    g.setValues({ inflow: 3 });
    g.doStep(0, 2);
    const s = g.getState();
    const before = g.getValues(['level', 'steps', 'der_level_']);
    g.doStep(2, 20);
    expect(g.getValues(['overflow']).overflow).toBe(true);
    g.setState(s);
    expect(g.getValues(['level', 'steps', 'der_level_'])).toEqual(before);
    g.doStep(2, 1); // the FMU's own clock went back too
    g.freeState(s);
    g.setValues({ inflow: -1 });
    expect(() => g.doStep(3, 1)).toThrow(/returned Error; the FMU logged: .*negative inflow/);
    g.terminate();
  });

  it('an FMI 3.0 FMU: Int32, Boolean and UInt8 variables, the same rows, rollback', async () => {
    const path = buildFmu('tank3.c', 'tank3.xml', binFolder3, 'tank3');
    const fmu = await loadFmu(path, { allowNativeCode: true, name: 'tank' });
    expect(fmu.skipped.map((s) => s.name)).toEqual(['label', 'profile']);
    expect(await coupled(fmu)).toEqual(await coupled(new TankParticipant('tank')));
    const g = await loadFmu(path, { allowNativeCode: true });
    g.setValues({ alarmAt: 2 });
    expect(() => g.setValues({ alarmAt: 300 })).toThrow(/UInt8 in the FMU: 0 to 255/);
    g.enterInitializationMode(0, 100);
    g.exitInitializationMode();
    g.setValues({ inflow: 1 });
    g.doStep(0, 1);
    const s = g.getState();
    g.doStep(1, 5);
    expect(g.getValues(['steps', 'overflow', 'alarmAt'])).toEqual({ steps: 2, overflow: true, alarmAt: 2 });
    g.setState(s);
    expect(g.getValues(['steps', 'overflow'])).toEqual({ steps: 1, overflow: false });
    g.terminate();
    expect(() => g.doStep(1, 1)).toThrow(CosimError);
  });
});

const envFmu: string | undefined = proc.env.OPENFLOW3D_TEST_FMU;
describe.skipIf(!envFmu || !hasKoffi)('the FMU in OPENFLOW3D_TEST_FMU (set it to run a third-party FMU)', () => {
  it('loads, initialises, steps and terminates it', async () => {
    const fmu = await loadFmu(envFmu!, { allowNativeCode: true, loggingOn: true });
    const d = fmu.description.defaultExperiment ?? {};
    const start = d.startTime ?? 0;
    const stop = d.stopTime ?? start + 1;
    const h = d.stepSize ?? (stop - start) / 10;
    fmu.enterInitializationMode(start, stop);
    fmu.exitInitializationMode();
    let t = start;
    for (let k = 0; k < 10 && t < stop - 1e-12; k++) {
      const r = fmu.doStep(t, Math.min(h, stop - t));
      t = r.lastSuccessfulTime;
      if (r.terminateSimulation) break;
    }
    const outs = fmu.model.variables.filter((v) => v.causality === 'output').map((v) => v.name);
    const values = fmu.getValues(outs);
    for (const v of Object.values(values)) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
    fmu.terminate();
    expect(t).toBeGreaterThan(start);
  });
});
