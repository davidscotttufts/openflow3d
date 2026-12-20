import { assertKnownKeys } from '../core/keys.js';
import { DOOR_STATUS } from './door-look.js';
import type { Handover, HandoverTask } from './handover.js';
import { ORDER_STAGES, type OrderStage } from './order-progress.js';
import type { DoorStatus } from './site-state.js';
import { withStrings } from './strings.js';
import type { TruckForecast } from './truck-forecast.js';

/** The text of the page. Anything from your files is put in as it is. */
export interface HandoverStrings {
  /** The page's language, for the browser. */
  lang: string;
  title: string;
  at: (time: string) => string;
  /** Under the title: what the figures rest on. */
  note: string;
  where: string;
  /** Loads behind (above 0) or ahead, and when it is level again if it is behind. */
  behind: (n: number, level: string | undefined) => string;
  worst: (n: number, time: string) => string;
  done: (done: number, booked: number) => string;
  first: string;
  nothing: string;
  task: (t: HandoverTask, time: (s: number) => string) => string;
  doors: string;
  doorStatus: Record<DoorStatus, string>;
  trucks: (until: string) => string;
  truckNow: Record<TruckForecast['now'], string>;
  orders: string;
  stages: Record<OrderStage, string>;
  lateOrders: string;
  more: (n: number) => string;
  moreTrucks: (n: number) => string;
  ahead: string;
  short: string;
  out: string;
  always: string;
  notes: string;
  /** Headers of the tables. */
  head: Record<'door' | 'now' | 'truck' | 'loads' | 'leaveBy' | 'next' | 'booked' | 'leaves' | 'late' | 'service' | 'total' | 'order' | 'shipBy' | 'stage' | 'team' | 'what' | 'from' | 'to' | 'reason', string>;
}

const loads = (n: number) => `${n} ${n === 1 ? 'load' : 'loads'}`;
const percent = (x: number) => `${Math.round(x * 100)}%`;

export const defaultHandoverStrings: HandoverStrings = {
  lang: 'en',
  title: 'Shift handover',
  at: (t) => `at ${t}`,
  note: 'From a simulated run up to now, and a forecast over several runs from there. The hours ahead are those of a usual day.',
  where: 'Where we are',
  behind: (n, level) => (n > 0 ? `${loads(n)} behind the bookings; ${level === undefined ? 'not level again in the hours ahead' : `level again about ${level}`}.` : n < 0 ? `${loads(-n)} ahead of the bookings.` : 'Level with the bookings.'),
  worst: (n, t) => `Later, about ${t}, it will be ${loads(n)} behind.`,
  done: (done, booked) => `${loads(done)} moved, ${booked} booked to have been.`,
  first: 'What to do first',
  nothing: 'Nothing stands out.',
  task: (t, time) => {
    const door = t.door === undefined ? '' : ` at ${t.door}`;
    if (t.kind === 'blocked') return `Make room for ${t.what}${door}: it can't be unloaded, as the way out is full.`;
    if (t.kind === 'down') return `${t.what} is out of order.`;
    if (t.kind === 'late') return `Get ${t.what}${door} away: it has to leave by ${time(t.to!)} and will be late.`;
    if (t.kind === 'at risk') return `Watch ${t.what}${door}: ${percent(t.chance!)} chance that it leaves after ${time(t.to!)}.`;
    if (t.kind === 'orders') return `${t.count} ${t.count === 1 ? 'order is' : 'orders are'} past the promised time and still here.`;
    return `${t.what}: about ${t.count} more needed from ${time(t.from!)} to ${time(t.to!)}.`;
  },
  doors: 'Doors',
  doorStatus: DOOR_STATUS,
  trucks: (until) => `Trucks until ${until}`,
  truckNow: { due: 'Due', waiting: 'Waiting for a door', 'at the door': 'At the door', left: 'Left', missing: 'Not coming' },
  orders: 'Orders',
  stages: { planned: 'Planned', released: 'Being picked', picked: 'Picked', staged: 'At the door', loaded: 'On the truck', shipped: 'Shipped' },
  lateOrders: 'Late orders',
  more: (n) => `and ${n} more`,
  moreTrucks: (n) => `and ${n} more, less pressing`,
  ahead: 'The hours ahead: work needed / possible, in hours',
  short: 'short',
  out: 'Not in use',
  always: 'to the end',
  notes: 'Notes',
  head: { door: 'Door', now: 'Now', truck: 'Truck', loads: 'Loads', leaveBy: 'Leave by', next: 'Next', booked: 'Booked', leaves: 'Leaves about', late: 'Late', service: 'Service', total: 'Total', order: 'Order', shipBy: 'Promised', stage: 'Where it is', team: 'Crew or fleet', what: 'What', from: 'From', to: 'To', reason: 'Why' },
};

export interface HandoverPageOptions {
  strings?: Partial<HandoverStrings>;
  /** Format a time. Default 13:05, from the start of the run; 25:10 after a midnight. */
  formatTime?: (t: number) => string;
  /** Late orders listed at most. Default 12. */
  orders?: number;
  /** Trucks listed at most: those likeliest to be late and those here first, then the soonest. Default 14. */
  trucks?: number;
}

const esc = (x: unknown) => String(x).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clock = (t: number) => {
  const m = Math.round(t / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
};

const count = (name: string, n: number | undefined, none: number) => {
  if (n === undefined) return none;
  if (!Number.isInteger(n) || n < 0) throw new Error(`handoverPage: ${name} must be a whole number, 0 or more, not ${String(n)}`);
  return n;
};

const STYLE = `@page{size:A4;margin:12mm}*{box-sizing:border-box}body{font:13px/1.4 system-ui,sans-serif;color:#11161c;background:#fff;max-width:190mm;margin:0 auto;padding:16px}
h1{font-size:20px;margin:0}h2{font-size:14px;margin:14px 0 4px;border-bottom:1.5px solid #11161c}p{margin:2px 0}.note{color:#5b6673}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:2px 8px 2px 0;border-bottom:1px solid #d7dce2;vertical-align:top}thead th{color:#5b6673;font-weight:600}
.n{text-align:right}.bad{font-weight:700}ol{margin:4px 0;padding-left:22px}li{margin:2px 0}li::marker{font-weight:700}.box{height:26mm;border:1px solid #8a94a0;border-radius:4px;margin-top:6px}
section{break-inside:avoid}@media print{body{padding:0;max-width:none;font-size:11px}}`;

/**
 * The handover as one page to print or to open in a browser: a complete HTML
 * document without scripts or anything from elsewhere.
 */
export function handoverPage(h: Handover, opts: HandoverPageOptions = {}): string {
  assertKnownKeys(opts, ['strings', 'formatTime', 'orders', 'trucks'], 'handoverPage');
  const s = withStrings('handoverPage', defaultHandoverStrings, opts.strings);
  const time = opts.formatTime ?? clock;
  const most = count('orders', opts.orders, 12);
  const mostTrucks = count('trucks', opts.trucks, 14);
  const press = (t: TruckForecast) => (t.now === 'due' ? (t.late?.share ?? 0) : 1);
  const listed = new Set([...h.trucks].sort((a, b) => press(b) - press(a)).slice(0, mostTrucks));
  const trucks = h.trucks.filter((t) => listed.has(t));
  const at = (t: number | undefined, none = '–') => (t === undefined ? none : esc(time(t)));
  type Cell = string | number | { html: string; bad?: boolean; right?: boolean };
  const table = (head: Cell[], rows: Cell[][]) => {
    const cell = (tag: string) => (c: Cell) => {
      const o = typeof c === 'object' ? c : { html: esc(c), right: typeof c === 'number' };
      const cls = [o.right && 'n', 'bad' in o && o.bad && 'bad'].filter(Boolean).join(' ');
      return `<${tag}${tag === 'th' ? ' scope="col"' : ''}${cls ? ` class="${cls}"` : ''}>${o.html}</${tag}>`;
    };
    return `<table><thead><tr>${head.map(cell('th')).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map(cell('td')).join('')}</tr>`).join('')}</tbody></table>`;
  };
  const part = (title: string, body: string) => `<section><h2>${esc(title)}</h2>${body}</section>`;
  const right = (x: string) => ({ html: esc(x), right: true });
  const { head } = s;
  const out: string[] = [];

  if (h.plan) {
    const p = h.plan;
    const n = Math.round(p.behind);
    // A load or two is noise.
    const worse = p.worst.behind >= 2.5 && p.worst.behind > p.behind + 0.5 && p.worst.t <= h.until;
    out.push(part(s.where, `<p>${esc(s.behind(n, p.level.middle === undefined ? undefined : time(p.level.middle)))} ${esc(s.done(Math.round(p.done), Math.round(p.booked)))}${worse ? ` ${esc(s.worst(Math.round(p.worst.behind), time(p.worst.t)))}` : ''}</p>`));
  }
  out.push(part(s.first, h.tasks.length ? `<ol>${h.tasks.map((t) => `<li>${esc(s.task(t, time))}</li>`).join('')}</ol>` : `<p>${esc(s.nothing)}</p>`));
  if (h.doors.length)
    out.push(
      part(
        s.doors,
        table(
          [head.door, head.now, head.truck, head.loads, head.leaveBy, head.next],
          h.doors.map((d) => [d.id, { html: esc(`${s.doorStatus[d.status]}${d.reason === undefined ? '' : ` (${d.reason})`}`), bad: d.status === 'blocked' || d.status === 'down' }, d.truck ?? '–', d.total ? `${d.done}/${d.total}` : '–', { html: `${at(d.leaveBy)}${d.late ? ` ${esc(head.late)}` : ''}`, bad: d.late }, d.next ? `${d.next.truck}, ${time(d.next.at)}` : '–']),
        ),
      ),
    );
  if (h.trucks.length)
    out.push(
      part(
        s.trucks(time(h.until)),
        table(
          [head.truck, head.now, head.booked, head.leaveBy, head.leaves, right(head.late)],
          trucks.map((t) => [t.id, `${s.truckNow[t.now]}${t.door === undefined ? '' : ` (${t.door})`}`, { html: at(t.booked) }, { html: at(t.leaveBy) }, { html: at(t.leaves.middle) }, { html: t.late ? esc(percent(t.late.share)) : '–', right: true, bad: !!t.late && t.late.share >= 0.2 }]),
        ) + (h.trucks.length > trucks.length ? `<p class="note">${esc(s.moreTrucks(h.trucks.length - trucks.length))}</p>` : ''),
      ),
    );
  if (h.orders.length) out.push(part(s.orders, table([head.service, ...ORDER_STAGES.map((k) => right(s.stages[k])), right(head.total), right(head.late)], h.orders.map((o) => [String(o.group), ...ORDER_STAGES.map((k) => o.now[k]), o.total, { html: String(o.late), right: true, bad: o.late > 0 }]))));
  if (h.lateOrders.length)
    out.push(
      part(
        s.lateOrders,
        table(
          [head.order, head.service, head.shipBy, head.stage, head.truck],
          h.lateOrders.slice(0, most).map((o) => [o.id, o.service, { html: at(o.shipBy) }, s.stages[o.stage], o.truck ?? '–']),
        ) + (h.lateOrders.length > most ? `<p class="note">${esc(s.more(h.lateOrders.length - most))}</p>` : ''),
      ),
    );
  const hours = h.teams[0]?.hours ?? [];
  if (hours.length)
    out.push(
      part(
        s.ahead,
        table(
          [head.team, ...hours.map((x) => right(time(x.from)))],
          h.teams.map((t) => [t.id, ...t.hours.map((x) => ({ html: `${esc(x.needed.toFixed(1))} / ${esc(x.possible.toFixed(1))}${x.short.share > 0.5 ? `<br>${esc(s.short)}` : ''}`, right: true, bad: x.short.share > 0.5 }))]),
        ),
      ),
    );
  if (h.out.length) out.push(part(s.out, table([head.what, head.from, head.to, head.reason], h.out.map((o) => [o.what, { html: at(o.from) }, { html: at(o.to, esc(s.always)) }, o.reason ?? '–']))));
  out.push(part(s.notes, '<div class="box"></div>'));
  const title = `${s.title} ${s.at(time(h.now))}${h.name === undefined ? '' : `: ${h.name}`}`;
  return `<!doctype html><html lang="${esc(s.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body><h1>${esc(title)}</h1><p class="note">${esc(s.note)}</p>${out.join('')}</body></html>\n`;
}
