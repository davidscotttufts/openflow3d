import type { Order } from '../core/demand.js';
import type { Load } from '../core/load.js';

/** One name for an order across streams, each of which numbers its orders from 1: "orders/12", or "12" for an order from no stream. */
export function orderKey(order: Pick<Order, 'id' | 'stream'>): string {
  return order.stream === undefined ? String(order.id) : `${order.stream}/${order.id}`;
}

/** The key of the order a load's `data` names, if any. */
export function loadOrder(load: Load): string | undefined {
  const { order, orderStream } = load.data;
  if (typeof order !== 'number' && typeof order !== 'string') return undefined;
  return typeof orderStream === 'string' ? `${orderStream}/${order}` : String(order);
}

/** Is `key` the order asked for: by its key, or by its number in any stream? */
export function sameOrder(key: string, want: string | number): boolean {
  return key === String(want) || (typeof want === 'number' && key.endsWith(`/${want}`));
}
