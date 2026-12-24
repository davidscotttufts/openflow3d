// openflow3d/layers: layer sets, a FlowView's own layers by name, the layer bar, building modes, measuring, and placing the site on the earth.
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene } from 'three';
import { LayerSet, floorPoint, flowViewLayers, latLonToPlan, measure, metresPerDegree, planToLatLon, setBuildingMode, validateSite, type SiteFile } from '../src/layers/index.js';

describe('layer sets', () => {
  it('shows, hides, toggles, saves and restores', () => {
    const a = new Group();
    const b = new Group();
    const set = new LayerSet().add('tracks', 'Tracks', a).add('areas', 'Areas', b);
    const seen: string[] = [];
    set.onChange((id, on) => void seen.push(`${id}:${on}`));
    expect(set.list()).toEqual([{ id: 'tracks', label: 'Tracks', shown: true }, { id: 'areas', label: 'Areas', shown: true }]);
    expect(set.toggle('tracks')).toBe(false);
    expect(a.visible).toBe(false);
    const saved = set.state();
    set.show('tracks');
    set.restore(saved);
    expect(set.state()).toEqual({ tracks: false, areas: true });
    expect(seen).toEqual(['tracks:false', 'tracks:true', 'tracks:false', 'areas:true']);
    expect(() => set.show('nope')).toThrow(/no layer "nope"/);
  });

  it("finds a FlowView's own layers by name", () => {
    const scene = new Scene();
    for (const n of ['equipment', 'loads', 'heat', 'floor', 'grid', 'other']) scene.add(Object.assign(new Group(), { name: n }));
    const set = flowViewLayers({ scene });
    expect(set.list().map((l) => l.id)).toEqual(['equipment', 'loads', 'heat', 'floor']);
    set.show('floor', false);
    expect(scene.children.filter((o) => !o.visible).map((o) => o.name)).toEqual(['floor', 'grid']);
  });
});

describe('building modes', () => {
  it('swaps materials for solid or see-through and puts the own ones back', () => {
    const own = new MeshStandardMaterial({ color: '#884422' });
    const wall = new Mesh(new BoxGeometry(1, 1, 1), own);
    const building = new Group().add(wall);
    setBuildingMode([building], 'transparent');
    expect((wall.material as { transparent: boolean; opacity: number }).transparent).toBe(true);
    setBuildingMode([building], 'solid');
    expect(wall.material).not.toBe(own);
    setBuildingMode([building], 'color');
    expect(wall.material).toBe(own);
    expect(() => setBuildingMode([building], 'glass' as never)).toThrow(/mode must be/);
  });
});

describe('measuring', () => {
  it('distances, and the floor point at the centre of the view', () => {
    expect(measure({ x: 0, z: 0 }, { x: 3, z: 4 })).toEqual({ distance: 5, floor: 5, dx: 3, dz: 4 });
    expect(measure({ x: 0, y: 0, z: 0 }, { x: 3, y: 12, z: 4 }).distance).toBe(13);
    const cam = new PerspectiveCamera(50, 1, 0.1, 1000);
    cam.position.set(5, 20, 17);
    cam.lookAt(5, 0, 7);
    cam.updateMatrixWorld(true);
    const p = floorPoint(cam, 0, 0)!;
    expect([p.x, p.y, p.z].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([5, 0, 7]);
    cam.lookAt(5, 40, 7); // looking up: no floor
    cam.updateMatrixWorld(true);
    expect(floorPoint(cam, 0, 0)).toBeNull();
  });
});

describe('the site on the earth', () => {
  const site: SiteFile = { site: 1, lat: 45, lon: 7, bearingX: 90 };
  it('checks the file', () => {
    expect(validateSite(site)).toEqual([]);
    expect(validateSite({ site: 1, lat: 95, lon: 7, x: 1 }).map((i) => i.path)).toEqual(['x', 'lat']);
  });
  it('turns plan metres to latitude and longitude and back', () => {
    // At 45°, a degree of latitude is 111 132 m and of longitude 78 847 m (WGS 84).
    const m = metresPerDegree(45);
    expect(m.lat).toBeCloseTo(111132.0, -1);
    expect(m.lon).toBeCloseTo(78847.0, -1);
    // +x is east, so +z is south: 1000 m south is lat − 1000 / 111 132 (to 1e-7°, about a centimetre: the
    // ground plane curves away from the meridian by under a millimetre over 1 km).
    const p = planToLatLon(site, 0, 1000);
    expect(p.lat).toBeCloseTo(45 - 1000 / m.lat, 7);
    expect(p.lon).toBeCloseTo(7, 12);
    const q = planToLatLon(site, 500, 0);
    expect(q.lon).toBeCloseTo(7 + 500 / m.lon, 7);
    // Turned: +x pointing north (bearing 0): x metres become north.
    const turned: SiteFile = { ...site, bearingX: 0 };
    expect(planToLatLon(turned, 1000, 0).lat).toBeCloseTo(45 + 1000 / m.lat, 7);
    // Round trip within a millimetre over 2 km, at any bearing.
    for (const b of [0, 33, 90, 200]) {
      const s: SiteFile = { ...site, bearingX: b };
      const ll = planToLatLon(s, 1234.5, -876.25);
      const back = latLonToPlan(s, ll.lat, ll.lon);
      expect(Math.abs(back.x - 1234.5)).toBeLessThan(1e-3);
      expect(Math.abs(back.z + 876.25)).toBeLessThan(1e-3);
    }
  });
});

describe('schema file', () => {
  it('is up to date (npm run scenarios)', async () => {
    const { siteJsonSchema } = await import('../src/layers/schema.js');
    const { readFileSync } = await ((m: string) => import(m) as Promise<{ readFileSync: (u: URL, e: string) => string }>)('node:fs');
    expect(JSON.parse(readFileSync(new URL('../schema/site-v1.json', import.meta.url), 'utf8'))).toEqual(JSON.parse(JSON.stringify(siteJsonSchema)));
  });
});
