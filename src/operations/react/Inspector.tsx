import type { CSSProperties, JSX, ReactNode } from 'react';
import { button, muted, panel, v } from '../../react/styles.js';
import type { ActivityRow } from '../activities.js';
import { LATE_COLOR } from '../door-look.js';
import { type Details, type Inspected, type OrderDetails, type TruckDetails, type WorkerDetails, inspect } from '../inspect.js';
import { defaultTruckListsStrings } from './TruckLists.js';
import { type SiteProps, css, hourMinute, useSite, useStrings } from './common.js';

export interface InspectorStrings {
  truck: string;
  order: string;
  person: string;
  vehicle: string;
  /** Shown when there is no such thing at this time. */
  missing: (name: string) => string;
  close: string;
  late: string;
  truckStatus: Record<TruckDetails['status'], string>;
  truckSteps: Record<TruckDetails['steps'][number]['step'], string>;
  orderSteps: Record<OrderDetails['steps'][number]['step'], string>;
  workerStatus: Record<WorkerDetails['status'], string>;
  tasks: string;
  /** What a task was: kind, place and, for a vehicle, where to. */
  task: (kind: ActivityRow['kind'], place: string | undefined, to: string | undefined, work?: ActivityRow['work']) => string;
  facts: Record<'at' | 'status' | 'booked' | 'leaveBy' | 'unloaded' | 'loaded' | 'orders' | 'leftBehind' | 'items' | 'service' | 'truck' | 'moved' | 'walked' | 'charge' | 'driver' | 'carries' | 'share' | 'done', string>;
  share: (travel: number, handling: number) => string;
  /** So many more than are shown. */
  more: (n: number) => string;
}

const percent = (x: number) => `${Math.round(x * 100)}%`;

const WORK = { store: 'Store in', retrieve: 'Retrieve from', relocate: 'Move within', stack: 'Stack at', unstack: 'Unstack at', pick: 'Pick at', load: 'Load at', unload: 'Unload at' } as const;

export const defaultInspectorStrings: InspectorStrings = {
  truck: 'Truck',
  order: 'Order',
  person: 'Person',
  vehicle: 'Vehicle',
  missing: (name) => `There is no ${name} at this time.`,
  close: 'Close',
  late: 'Late',
  truckStatus: defaultTruckListsStrings.status,
  truckSteps: { arrived: 'Arrived', called: 'Called to its door', docked: 'At the door', emptied: 'Unloaded', left: 'Left' },
  orderSteps: { placed: 'Placed', released: 'Released for picking', picked: 'Picked', staged: 'At the door', loaded: 'On the truck', left: 'Left' },
  workerStatus: { idle: 'Free', walking: 'Walking', working: 'Working', break: 'On a break', off: 'Off shift', away: 'Away', charging: 'Charging', down: 'Out of order', toPickup: 'On the way to collect', loading: 'Collecting', toDropoff: 'Taking a load', unloading: 'Setting down', parking: 'Moving out of the way' },
  tasks: 'What was done',
  task: (kind, place, to, work) => (work !== undefined && work !== 'ride' ? `${WORK[work]} ${place ?? ''}` : kind === 'move' ? `Move ${place ?? ''} → ${to ?? '…'}` : kind === 'process' ? `Work at ${place ?? ''}` : `Task for ${place ?? ''}`),
  facts: { at: 'Booked at', status: 'Now', booked: 'Booked', leaveBy: 'Has to leave by', unloaded: 'Unloaded', loaded: 'Loaded', orders: 'Orders', leftBehind: 'Orders it left without', items: 'Items', service: 'Service', truck: 'Truck', moved: 'Moved to a later truck', walked: 'Walked', charge: 'Charge', driver: 'Driver', carries: 'Carries load', share: 'Time so far', done: 'Tasks done' },
  share: (travel, handling) => `${percent(travel)} on the way, ${percent(handling)} working`,
  more: (n) => `and ${n} more`,
};

export interface InspectorProps extends SiteProps {
  /** What to show; null shows nothing. */
  what: Inspected | null;
  /** Called when a truck, order, person or vehicle named in it is clicked, or with null when it is closed. Without it the names are text. */
  onWhat?: (what: Inspected | null) => void;
  /** Names listed at most, and tasks. Default 8. */
  most?: number;
  formatTime?: (t: number) => string;
  strings?: Partial<InspectorStrings>;
  className?: string;
  style?: CSSProperties;
}

/**
 * All about one truck, order, person or vehicle: what it does now, what
 * happened to it and when, and what it has to do with the others. Tasks are
 * listed if the site was built with `activities: true`.
 */
export function Inspector(props: InspectorProps): JSX.Element | null {
  const t = useStrings('Inspector', defaultInspectorStrings, props.strings);
  const most = props.most ?? 8;
  const { what, onWhat } = props;
  const d = useSite<Details | null>('Inspector', props, (s) => (what ? (inspect(s, what, { tasks: most }) ?? null) : null));
  if (!what) return null;
  const clock = props.formatTime ?? hourMinute;
  const name = 'truck' in what ? what.truck : 'order' in what ? what.order : what.worker;
  const link = (to: Inspected, text: string) =>
    onWhat ? (
      <button key={text} type="button" onClick={() => onWhat(to)} style={{ ...button(), padding: '0 6px', margin: '0 4px 2px 0' }}>
        {text}
      </button>
    ) : (
      <span key={text} style={{ marginRight: 8 }}>
        {text}
      </span>
    );
  const orders = (list: readonly string[]) => (
    <>
      {list.length} {list.length ? <br /> : null}
      {list.slice(0, most).map((k) => link({ order: k }, k))}
      {list.length > most ? <span style={muted}>{t.more(list.length - most)}</span> : null}
    </>
  );
  const facts: [keyof InspectorStrings['facts'], ReactNode][] = [];
  let title = t.truck;
  let steps: readonly { step: string; t?: number }[] = [];
  let names: Record<string, string> = {};
  let tasks: readonly ActivityRow[] | undefined;
  let late = false;
  if (d?.kind === 'truck') {
    steps = d.steps;
    names = t.truckSteps;
    late = d.late;
    facts.push(['status', t.truckStatus[d.status]], ['at', d.door !== undefined && d.door !== d.at ? `${d.at} (${d.door})` : d.at], ['booked', clock(d.booked)]);
    if (d.leaveBy !== undefined) facts.push(['leaveBy', clock(d.leaveBy)]);
    if (d.direction !== 'outbound') facts.push(['unloaded', d.unloaded]);
    if (d.direction !== 'inbound') facts.push(['loaded', d.loaded]);
    if (d.orders.length) facts.push(['orders', orders(d.orders)]);
    if (d.leftBehind.length) facts.push(['leftBehind', orders(d.leftBehind)]);
  } else if (d?.kind === 'order') {
    title = t.order;
    steps = d.steps;
    names = t.orderSteps;
    late = d.late;
    tasks = d.tasks?.slice(-most);
    if (d.service !== undefined) facts.push(['service', d.service]);
    if (d.shipBy !== undefined) facts.push(['leaveBy', clock(d.shipBy)]);
    if (d.truck !== undefined) facts.push(['truck', link({ truck: d.truck }, d.truck)]);
    if (d.moved) facts.push(['moved', d.moved]);
    if (d.skus.length) facts.push(['items', `${d.skus.slice(0, most).join(', ')}${d.skus.length > most ? ` ${t.more(d.skus.length - most)}` : ''}`]);
  } else if (d?.kind === 'worker') {
    title = d.worker === 'person' ? t.person : t.vehicle;
    tasks = d.tasks;
    facts.push(['status', t.workerStatus[d.status]]);
    if (d.driver !== undefined) facts.push(['driver', link({ worker: d.driver }, d.driver)]);
    if (d.load !== undefined) facts.push(['carries', d.load]);
    if (d.charge !== undefined) facts.push(['charge', percent(d.charge)]);
    if (d.walked !== undefined) facts.push(['walked', `${Math.round(d.walked)} m`]);
    if (d.share) facts.push(['share', t.share(d.share.travel, d.share.handling)]);
    if (d.done !== undefined) facts.push(['done', d.done]);
  } else title = '';
  const row: CSSProperties = { display: 'grid', gridTemplateColumns: '48px 1fr', gap: 8 };
  return (
    <section aria-label={`${title} ${d ? ('id' in d ? d.id : name) : name}`.trim()} className={props.className} style={props.className ? props.style : { ...panel, width: 320, fontVariantNumeric: 'tabular-nums', ...props.style }}>
      <header style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>
          {title} {d ? d.id : name}
        </h3>
        {late ? <b style={{ color: css(LATE_COLOR) }}>⚠ {t.late}</b> : null}
        {onWhat ? (
          <button type="button" onClick={() => onWhat(null)} aria-label={t.close} style={{ ...button(), padding: '1px 8px', marginLeft: 'auto' }}>
            ×
          </button>
        ) : null}
      </header>
      {d ? null : <p style={{ margin: '6px 0 0' }}>{t.missing(name)}</p>}
      <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 12px', margin: '6px 0' }}>
        {facts.map(([k, x]) => [
          <dt key={`k${k}`} style={muted}>
            {t.facts[k]}
          </dt>,
          <dd key={`v${k}`} style={{ margin: 0 }}>
            {x}
          </dd>,
        ])}
      </dl>
      {steps.length ? (
        <ol style={{ listStyle: 'none', margin: 0, padding: '6px 0 0', borderTop: `1px solid ${v.line}` }}>
          {steps.map((s) => (
            <li key={s.step} style={{ ...row, ...(s.t === undefined ? muted : {}) }}>
              <span>{s.t === undefined ? '–' : clock(s.t)}</span>
              {names[s.step]}
            </li>
          ))}
        </ol>
      ) : null}
      {tasks?.length ? (
        <>
          <h4 style={{ margin: '8px 0 2px', fontSize: 13 }}>{t.tasks}</h4>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {tasks.map((a) => (
              <li key={a.id} style={row}>
                <span>{clock(a.start)}</span>
                <span>
                  {t.task(a.kind, a.place, a.to, a.work)}
                  {a.sku !== undefined ? ` · ${a.sku}` : ''} {d?.kind === 'worker' ? a.orders.slice(0, 3).map((k) => link({ order: k }, k)) : /\/(person|vehicle)\/\d+$/.test(a.actor) ? link({ worker: a.actor }, a.actor) : null}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}
