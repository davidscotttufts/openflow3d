import { type Load, Path, type Simulation, Station, StorageAisle, type Track, vec3 } from '../../src/core/index.js';

export interface GoodsToPersonOptions {
  levels?: number;
  bays?: number;
  stations?: number;
  /** Totes on their way to each station at most (spur + station). */
  perStation?: number;
  /** Seconds per pick at a station: [min, max]. */
  pickTime?: [number, number];
  skus?: number;
  fill?: number;
}

export interface GoodsToPerson {
  aisle: StorageAisle;
  stations: Station[];
  tracks: Track[];
}

/**
 * A generic goods-to-person system: one storage aisle with two lifts, an outbound
 * line past N pick stations (each on its own spur), and a return line that takes
 * every tote back into storage.
 */
export function goodsToPerson(sim: Simulation, opts: GoodsToPersonOptions = {}): GoodsToPerson {
  const n = opts.stations ?? 3;
  const perStation = opts.perStation ?? 3;
  const [pMin, pMax] = opts.pickTime ?? [6, 10];
  const skus = opts.skus ?? 300;
  const H = 0.8; // conveyor height
  const pitch = 3; // metres between stations
  const top = 2.5; // z of the first station's divert
  const speed = 1.2;

  const aisle = new StorageAisle(sim, {
    id: 'aisle',
    position: vec3(0, 0, 0),
    levels: opts.levels ?? 8,
    bays: opts.bays ?? 24,
    lifts: 2,
  });

  const tracks: Track[] = [];
  const T = (id: string, path: Path) => {
    const t = sim.track({ id, path, speed });
    tracks.push(t);
    return t;
  };

  // Outbound: from the aisle's outfeed west, then south past the stations.
  const out = T('out', Path.from(vec3(-2.6, H, 0.4), 180).straight(1.4).arc(1, -90).straight(top - 1.4).build());
  const main: Track[] = [out];
  for (let i = 1; i < n; i++) {
    main.push(T(`main${i + 1}`, Path.from(vec3(-5, H, top + (i - 1) * pitch), 90).straight(pitch).build()));
  }
  const last = top + (n - 1) * pitch;
  const tail = T('tail', Path.from(vec3(-5, H, last), 90).straight(1.5).arc(1.5, 180).build());

  // Return: north along x = -8, then east into the aisle's infeed.
  const ret: Track[] = [];
  const retStart = T('ret0', Path.from(vec3(-8, H, last + 1.5), 270).straight(1.5).build());
  ret.push(retStart);
  for (let i = n - 1; i >= 1; i--) {
    ret.push(T(`ret${n - i}`, Path.from(vec3(-8, H, top + i * pitch), 270).straight(pitch).build()));
  }
  const home = T('home', Path.from(vec3(-8, H, top), 270).straight(top - 0.6).arc(1, 90).straight(4.4).build());
  ret.push(home);
  tail.connect(retStart);
  for (let i = 0; i < ret.length - 1; i++) ret[i]!.connect(ret[i + 1]!);
  home.connect(aisle);

  // Stations: a spur from each divert, the pick position, and an exit onto the return line.
  const stations: Station[] = [];
  for (let i = 0; i < n; i++) {
    const z = top + i * pitch;
    const spurPath = Path.from(vec3(-5, H, z), 90).arc(1, 90).straight(0.5);
    const at = spurPath.position;
    const spur = T(`spur${i + 1}`, spurPath.build());
    const exitPath = Path.from(at, 180).straight(0.5).arc(1, 90);
    const exit = T(`exit${i + 1}`, exitPath.build());
    exit.connect(ret[n - i]!); // the return segment that starts where this exit merges
    const st = new Station(sim, {
      id: `pick${i + 1}`,
      position: at,
      yaw: Math.PI / 2,
      processTime: () => sim.rng.range(pMin, pMax),
      output: exit,
      onDone: (tote) => {
        tote.dest = null;
        sim.metrics.mark('picks', sim.time);
      },
    });
    spur.connect(st);
    const into = main[i]!;
    const next = i + 1 < n ? main[i + 1]! : tail;
    into.connect(spur, next);
    stations.push(st);
  }
  aisle.output = out;

  // Inventory.
  aisle.fill(Math.min(opts.fill ?? Math.floor(aisle.slotCount * 0.85), aisle.slotCount - 20), (i) => ({
    kind: 'tote',
    length: 0.6,
    width: 0.4,
    height: 0.32,
    data: { sku: `SKU-${String(i % skus).padStart(4, '0')}` },
  }));

  // Order release: keep each station supplied with up to `perStation` totes.
  const onTheWay = new Map<string, number>();
  const count = () => {
    onTheWay.clear();
    for (const l of sim.loads) if (l.dest) onTheWay.set(l.dest, (onTheWay.get(l.dest) ?? 0) + 1);
  };
  const release = () => {
    count();
    for (const st of stations) {
      const have = (onTheWay.get(st.id) ?? 0) - st.occupancy;
      for (let k = Math.max(0, have); k < perStation; k++) {
        const sku = `SKU-${String(sim.rng.int(0, skus - 1)).padStart(4, '0')}`;
        if (!aisle.retrieveWhere((l: Load) => l.data.sku === sku, st.id)) break;
      }
    }
    sim.schedule(1, release);
  };
  sim.schedule(0.5, release);

  return { aisle, stations, tracks };
}
