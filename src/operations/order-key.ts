import type { Order } from '../core/demand.js';
import type { Load } from '../core/load.js';

/** One name for an order across streams, each of which numbers its orders from 1: "orders/12", or "orders/SO-1042" for one with a number of its own, or "12" for an order from no stream. */
export function orderKey(order: Pick<Order, 'id' | 'stream' | 'ref'>): string {
  const n = order.ref ?? String(order.id);
  return order.stream === undefined ? n : `${order.stream}/${n}`;
}

/** The key of the order a load's `data` names, if any. */
export function loadOrder(load: Load): string | undefined {
  const { order, orderStream } = load.data;
  if (typeof order !== 'number' && typeof order !== 'string') return undefined;
  return typeof orderStream === 'string' ? `${orderStream}/${order}` : String(order);
}

/** The keys of every order a load is or carries: several for a pallet stacked at a door. */
export function loadOrders(load: Load): string[] {
  const { orders } = load.data;
  if (Array.isArray(orders)) return orders.map(String);
  const one = loadOrder(load);
  return one === undefined ? [] : [one];
}

/** Is `key` the order asked for: by its key, or by its own number in any stream? */
export function sameOrder(key: string, want: string | number): boolean {
  return key === String(want) || key.endsWith(`/${want}`);
}
