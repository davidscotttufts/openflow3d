// @vitest-environment jsdom
// The look of a film: themes, looks over time, the cut, textures, model files by key and their credits.
import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, type BufferGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { type CinemaScript, DEFAULT_COLORS, LOOKS, SurfaceMaterial, cinemaFiles, filmEdit, loadCinemaAssets, lookAt, makeFigure, makeTruck, modelCredit, needsAssets, parseColor, playEdit, proceduralTexture, themeColors } from '../src/cinema/index.js';

describe('themes', () => {
  it('takes colours as numbers or #rrggbb, over neutral defaults', () => {
    expect(parseColor('#ff8000')).toBe(0xff8000);
    expect(parseColor('orange')).toBeNull();
    expect(themeColors({ colors: { accent: '#ff8000', wall: 0x112233 } })).toEqual({ ...DEFAULT_COLORS, accent: 0xff8000, wall: 0x112233 });
  });

  it('a surface keeps its texture when a cutaway copies it', () => {
    const t = proceduralTexture('concrete', 32);
    const m = new SurfaceMaterial({ texture: t, tile: 3 });
    expect(m.clone().customProgramCacheKey()).toBe(m.customProgramCacheKey());
    expect(proceduralTexture('concrete', 32)).toBe(t);
  });
});

describe('looks', () => {
  it('are numbers over time, kept in range', () => {
    expect(lookAt(null, 5)).toEqual(LOOKS.natural);
    const s = { preset: 'golden', interior: [[0, 0], [10, 1]], bloom: 9 } as never;
    expect(lookAt(s, 5).interior).toBeCloseTo(0.5, 6);
    expect(lookAt(s, 5).bloom).toBe(1);
    expect(lookAt(s, 5).warmth).toBe(LOOKS.golden.warmth);
  });
});

describe('the cut', () => {
  it('maps film seconds to simulation time, clip by clip', () => {
    const e = filmEdit([{ from: 10, to: 20, rate: 2 }, { from: 100, to: 103 }]);
    expect(e.duration).toBe(8);
    expect([0, 2.5, 5, 6, 8, 99].map((s) => e.simTime(s))).toEqual([10, 15, 100, 101, 103, 103]);
    expect(() => filmEdit([])).toThrow(/at least one/);
    expect(() => filmEdit([{ from: 5, to: 5 }])).toThrow(/clip 0/);
  });

  it('plays live: each clip at its speed, over the gaps, and round again', () => {
    let frame = () => {};
    const view = { playing: true, time: 0, speed: 10, seek: vi.fn((t: number) => (view.time = t)), pause: vi.fn(), on: (_: string, f: () => void) => ((frame = f), () => {}) };
    playEdit(view as never, filmEdit([{ from: 10, to: 20, rate: 2 }, { from: 100, to: 103 }]));
    const at = (t: number) => ((view.time = t), frame(), [view.time, view.speed]);
    expect(at(0)).toEqual([10, 2]);
    expect(at(15)).toEqual([15, 2]);
    expect(at(20.01)).toEqual([100, 1]);
    expect(at(103)).toEqual([10, 2]);
    // The viewer seeks into the second clip, then picks a speed: it is theirs until they pause.
    expect(at(101)).toEqual([101, 1]);
    view.speed = 50;
    expect(at(102)).toEqual([102, 50]);
    expect(at(103.2)).toEqual([10, 50]);
  });
});

describe('model files', () => {
  const glb = async (build: (g: Group) => void, credit?: string): Promise<ArrayBuffer> => {
    const g = new Group();
    build(g);
    const out = (await new GLTFExporter().parseAsync(g, { binary: true })) as ArrayBuffer;
    if (!credit) return out;
    const v = new DataView(out);
    const len = v.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(out, 20, len)));
    json.asset.extras = { credit };
    let text = JSON.stringify(json);
    text = text.padEnd(Math.ceil(text.length / 4) * 4);
    const rest = new Uint8Array(out, 20 + len);
    const made = new Uint8Array(20 + text.length + rest.length);
    made.set(new Uint8Array(out, 0, 20));
    made.set(new TextEncoder().encode(text), 20);
    made.set(rest, 20 + text.length);
    new DataView(made.buffer).setUint32(12, text.length, true);
    new DataView(made.buffer).setUint32(8, made.length, true);
    return made.buffer;
  };
  const box = (name: string, w: number, h: number, d: number, x = 0) => {
    const m = new Mesh(new BoxGeometry(w, h, d) as BufferGeometry, new MeshStandardMaterial());
    m.name = name;
    m.position.set(x, h / 2, 0);
    return m;
  };

  it('lists every file a script names, and a people folder as its files', () => {
    const s: CinemaScript = { cinema: 1, models: { tractor: 'cab.glb', person: 'people/', agv: { src: 'agv.glb' } }, theme: { logo: { src: 'logo.svg' }, surfaces: { floor: { map: 'data:image/png;base64,AA' } } } };
    const files = cinemaFiles(s).map((f) => f.name);
    expect(files).toEqual(expect.arrayContaining(['cab.glb', 'people/human-male.glb', 'people/skin-male-asian.webp', 'agv.glb', 'logo.svg']));
    expect(files.some((f) => f.startsWith('data:'))).toBe(false);
    expect(needsAssets(s)).toBe(true);
    expect(needsAssets({ cinema: 1, theme: { colors: { wall: 0 } } })).toBe(false);
  });

  it('loads models by key from a folder of the caller\'s, with their credits', async () => {
    const files: Record<string, ArrayBuffer> = {
      'cab.glb': await glb((g) => g.add(box('cab', 5, 3, 2.5)), 'A cab by Someone, CC BY 4.0'),
      'box.glb': await glb((g) => g.add(box('walls', 13, 2.7, 2.5, 6.5), box('floor', 13, 0.2, 2.5, 6.5))),
      'truck.glb': await glb((g) => g.add(box('body', 3, 2, 1.2))),
    };
    const asked: string[] = [];
    const a = await loadCinemaAssets({ cinema: 1, models: { tractor: 'cab.glb', trailer: { src: 'box.glb', shell: ['walls'] }, forklift: { src: 'truck.glb', reach: 0.9, forks: 'mast' } } }, { file: (n) => (asked.push(n), files[n]!), meshopt: false });
    expect(asked.sort()).toEqual(['box.glb', 'cab.glb', 'truck.glb']);
    expect(a.credits).toEqual([{ key: 'tractor', file: 'cab.glb', credit: 'A cab by Someone, CC BY 4.0' }]);
    expect(a.library.slots).toEqual(['vehicle:forklift']);
    expect(a.forklift).toEqual({ reach: 0.9, forks: 'mast' });
    const t = makeTruck({ tractor: a.tractor, trailer: a.trailer });
    expect(t.group.getObjectByName('cab')).toBeDefined();
    const walls = t.group.getObjectByName('walls') as Mesh;
    t.setXray(1);
    expect((walls.material as MeshStandardMaterial).opacity).toBeLessThan(0.3);
    t.setXray(0);
    expect((walls.material as MeshStandardMaterial).opacity).toBe(1);
    t.dispose();
  });

  it('reads a credit or says there is none', async () => {
    expect(modelCredit(await glb((g) => g.add(box('a', 1, 1, 1))))).toBeNull();
    expect(modelCredit(new TextEncoder().encode('{"asset":{"copyright":" 2026 A "}}').buffer as ArrayBuffer)).toBe('2026 A');
    expect(modelCredit(new ArrayBuffer(3))).toBeNull();
  });

  it('says which model is missing', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
    await expect(loadCinemaAssets({ cinema: 1, models: { agv: 'gone.glb' } }, { base: '/x/' })).rejects.toThrow(/models\.agv: gone\.glb .*404/);
    vi.unstubAllGlobals();
  });

  it('stands a figure in for people without a model', () => {
    expect(makeFigure(themeColors({ colors: { vest: '#00ff00' } })).children.length).toBeGreaterThan(8);
  });
});
