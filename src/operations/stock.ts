import { StorageAisle } from '../core/equipment/storage.js';
import type { BuiltOperations } from './build.js';

/** Loads in the places of one bay on one level, on one side of the aisle. */
export interface StockCell {
  stored: number;
  /** Of those, held back. */
  held: number;
  /** Of those, the item asked for. */
  item: number;
  /** Of the item's, held back. */
  itemHeld: number;
}

/** One storage aisle at this moment. */
export interface AisleStock {
  id: string;
  levels: number;
  bays: number;
  /** Places in each cell: 1, or 2 in a rack two deep. */
  depth: number;
  places: number;
  /** Loads in places. Those on a lift, a shuttle or a conveyor aren't in it. */
  stored: number;
  /** Places with nothing in them and nothing on its way to them. */
  free: number;
  /** Loads held back, by reason. */
  held: Record<string, number>;
  /** Loads of the item asked for; those held back are in it. */
  item: number;
  /** For each side of the aisle, left then right, looking from the front: its cells, level 0 first, each level from the front. */
  sides: [StockCell[], StockCell[]];
}

/** An item and its loads in the racks. */
export interface StockItem {
  sku: string;
  stored: number;
  held: number;
}

export interface StockState {
  aisles: AisleStock[];
  /** Every item in stock, by name. */
  items: StockItem[];
}

/** What is in the storage aisles now, place by place, and how much there is of each item (a load's `data.sku`). */
export function stockState(site: Pick<BuiltOperations, 'nodes'>, opts: { /** Count this item by itself. */ item?: string } = {}): StockState {
  const items = new Map<string, StockItem>();
  const aisles = [...new Set(site.nodes.values())]
    .filter((n): n is StorageAisle => n instanceof StorageAisle)
    .map((a): AisleStock => {
      const side = (): StockCell[] => Array.from({ length: a.levels * a.bays }, () => ({ stored: 0, held: 0, item: 0, itemHeld: 0 }));
      const sides: [StockCell[], StockCell[]] = [side(), side()];
      const held: Record<string, number> = {};
      let item = 0;
      a.slots.forEach((load, slot) => {
        if (!load) return;
        const at = a.slotAddress(slot);
        const cell = sides[at.side < 0 ? 0 : 1][at.level * a.bays + at.bay]!;
        const why = a.heldFor(load);
        cell.stored++;
        if (why !== undefined) {
          cell.held++;
          held[why] = (held[why] ?? 0) + 1;
        }
        const sku = load.data.sku;
        if (typeof sku !== 'string') return;
        let i = items.get(sku);
        if (!i) items.set(sku, (i = { sku, stored: 0, held: 0 }));
        i.stored++;
        if (why !== undefined) i.held++;
        if (sku === opts.item) {
          cell.item++;
          if (why !== undefined) cell.itemHeld++;
          item++;
        }
      });
      return { id: a.id, levels: a.levels, bays: a.bays, depth: a.depth, places: a.slotCount, stored: a.stored, free: a.freePlaces, held, item, sides };
    });
  return { aisles, items: [...items.values()].sort((x, y) => (x.sku < y.sku ? -1 : 1)) };
}
