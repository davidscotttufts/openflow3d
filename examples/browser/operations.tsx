// Operations screens (openflow3d/operations, openflow3d/operations/react),
// on three of the repository's invented sites:
// - Doors and trucks (truck-yard): the door board and truck lists follow the
//   3D view; plan against actual and the shift handover run in a worker.
// - Waves (ship-waves): wave progress beside the door board.
// - Staffing (person-to-goods): drag someone's hours; the site runs as it is
//   and with the change, in a worker.
// `npm run demo` builds it into site/operations.html, with the worker
// (operations-worker.ts) bundled into the page as text.
import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { type Change, type PlanAgainstActual, operationsTimeline, staffingInWorker } from '../../src/operations/index.js';
import { DoorBoard, OrderProgressChart, PlanChart, StaffingChart, TruckLists } from '../../src/operations/react/index.js';
import { doorMarkers, pickAreaRenderer } from '../../src/operations/three.js';
import { ControlBar, type ViewLike } from '../../src/react/index.js';
import { FlowView } from '../../src/three/index.js';
import p2gOps from '../operations/person-to-goods-operations.json';
import p2g from '../operations/person-to-goods.json';
import wavesOps from '../operations/ship-waves-operations.json';
import waves from '../operations/ship-waves.json';
import yardOps from '../operations/truck-yard-operations.json';
import yard from '../operations/truck-yard.json';

/** The worker script, bundled by scripts/build-demo.mjs. */
declare const OPERATIONS_WORKER: string;
const workerUrl = URL.createObjectURL(new Blob([OPERATIONS_WORKER], { type: 'text/javascript' }));
const makeWorker = () => new Worker(workerUrl, { type: 'module' });

// FlowView is a ViewLike at run time; its typed `on` overloads don't line up with ViewLike's (the library casts the same way).
const like = (v: FlowView) => v as unknown as ViewLike;
const hm = (t: number) => `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}`;

/** Plan against actual and the handover, asked of one worker. */
const asks = (() => {
  const w = makeWorker();
  let n = 0;
  return <T,>(msg: Record<string, unknown>): Promise<T> =>
    new Promise((resolve, reject) => {
      const id = ++n;
      const on = (e: MessageEvent) => {
        if (e.data?.id !== id) return;
        w.removeEventListener('message', on);
        if (e.data.error) reject(new Error(e.data.error));
        else resolve(e.data as T);
      };
      w.addEventListener('message', on);
      w.postMessage({ ...msg, id });
    });
})();

type Tab = 'yard' | 'waves' | 'staffing';
const TABS: [Tab, string][] = [['yard', 'Doors and trucks'], ['waves', 'Waves'], ['staffing', 'Staffing']];
const SITES = { yard: [yard, yardOps], waves: [waves, wavesOps], staffing: [p2g, p2gOps] } as const;

/** The 3D view of a site, and its timeline (whose context is the built site at the view's time). */
function useSiteView(tab: Tab) {
  const [state, setState] = useState<{ view: FlowView; timeline: ReturnType<typeof operationsTimeline> } | null>(null);
  useEffect(() => {
    if (tab === 'staffing') return;
    const [scenario, operations] = SITES[tab];
    const timeline = operationsTimeline(scenario, operations);
    const view = new FlowView({ container: document.getElementById('view')!, source: timeline, renderers: [pickAreaRenderer], speed: 30 });
    view.setMarkers(doorMarkers(() => timeline.context));
    // Start where something is going on: 2:30 at the yard, 2:00 for the waves.
    view.seek(tab === 'yard' ? 9000 : 7200);
    Object.assign(globalThis, { view });
    setState({ view, timeline });
    return () => {
      setState(null);
      view.dispose();
    };
  }, [tab]);
  return state;
}

function Yard({ view, site }: { view: FlowView; site: () => ReturnType<typeof operationsTimeline>['context'] }) {
  const [plan, setPlan] = useState<PlanAgainstActual | string>('Working out plan against actual in a worker (some seconds)…');
  const [handover, setHandover] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    asks<{ plan: PlanAgainstActual }>({ demo: 'plan', scenario: yard, operations: yardOps, now: 9000 }).then((r) => setPlan(r.plan), (e: Error) => setPlan(`Could not work it out: ${e.message}`));
  }, []);
  const makeHandover = () => {
    setBusy(true);
    asks<{ html: string }>({ demo: 'handover', scenario: yard, operations: yardOps, now: 6 * 3600, ahead: 4 * 3600 }).then(
      (r) => (setHandover(r.html), setBusy(false)),
      (e: Error) => (setHandover(`<p>Could not make it: ${e.message.replace(/</g, '&lt;')}</p>`), setBusy(false)),
    );
  };
  return (
    <>
      <p className="note">Thirty booked trucks share three doors; some come late, some never; door 2 closes for an hour. The board and lists follow the view's time: move it with the bar above.</p>
      <h2>Door board</h2>
      <DoorBoard site={site} view={like(view)} formatTime={hm} />
      <h2>Trucks</h2>
      <TruckLists site={site} view={like(view)} keep={3600} formatTime={hm} />
      <h2>Plan against actual at 2:30</h2>
      {typeof plan === 'string' ? <p className="note">{plan}</p> : <PlanChart plan={plan} formatTime={hm} width={Math.max(320, document.getElementById('side')!.clientWidth - 60)} />}
      <h2>Shift handover at 6:00</h2>
      <p>One page to print for the next shift: where the site stands, what to do first, each door, the trucks of the next four hours, who and what is out.</p>
      <p>
        <button type="button" onClick={makeHandover} disabled={busy}>
          {busy ? 'Making it in a worker (some seconds)…' : handover ? 'Make it again' : 'Make the handover page'}
        </button>{' '}
        {handover && (
          <a href={URL.createObjectURL(new Blob([handover], { type: 'text/html' }))} target="_blank" rel="noopener">
            Open it on its own to print
          </a>
        )}
      </p>
      {handover && <iframe title="Shift handover" sandbox="" srcDoc={handover} />}
    </>
  );
}

function Waves({ view, site }: { view: FlowView; site: () => ReturnType<typeof operationsTimeline>['context'] }) {
  const [by, setBy] = useState<'wave' | 'service' | 'truck'>('wave');
  return (
    <>
      <p className="note">Pickers pick orders in waves released every half hour, for express and standard service, and the orders go out on trucks at two doors.</p>
      <h2>
        Order progress by{' '}
        <select value={by} onChange={(e) => setBy(e.target.value as typeof by)} aria-label="Group orders by">
          <option value="wave">wave</option>
          <option value="service">service level</option>
          <option value="truck">truck</option>
        </select>
      </h2>
      <OrderProgressChart site={site} view={like(view)} by={by} formatTime={hm} />
      <h2>Door board</h2>
      <DoorBoard site={site} view={like(view)} formatTime={hm} />
    </>
  );
}

function Staffing() {
  const staff = useMemo(() => staffingInWorker(makeWorker, { seeds: [1, 2, 3] }), []);
  useEffect(() => () => staff.dispose(), [staff]);
  const [changes, setChanges] = useState<Change[]>([]);
  return (
    <>
      <p>Pickers walk five rack aisles with pick lists. The chart shows the work by the hour against what the crew can do, and a bar for each person's hours. <b>Drag a bar or one of its ends</b> (or use the arrow keys): the site runs as it is and with the change, over three seeds in a worker, and each figure is listed with the difference and how sure that is.</p>
      <StaffingChart scenario={p2g} operations={p2gOps} compare={staff.compare} onChanges={setChanges} />
      <p className="note">{changes.length ? `Changes so far: ${changes.length}. applyChanges(scenario, operations, changes) would make the new files.` : 'No change yet.'}</p>
    </>
  );
}

function App() {
  const [tab, setTab] = useState<Tab>('yard');
  const site = useSiteView(tab);
  const tabs = useRef(document.getElementById('tabs')!);
  useEffect(() => {
    document.body.classList.toggle('wide', tab === 'staffing');
    tabs.current.replaceChildren(
      ...TABS.map(([id, label]) => {
        const b = document.createElement('button');
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(id === tab));
        b.textContent = label;
        b.onclick = () => setTab(id);
        return b;
      }),
    );
  }, [tab]);
  if (tab === 'staffing') return <Staffing />;
  if (!site) return <p className="note">Building the site…</p>;
  const ctx = () => site.timeline.context;
  const [scenario] = SITES[tab];
  return (
    <>
      <ControlBar view={like(site.view)} speeds={[10, 30, 120, 600]} duration={scenario.duration} views={[]} heat={false} />
      {tab === 'yard' ? <Yard view={site.view} site={ctx} /> : <Waves view={site.view} site={ctx} />}
    </>
  );
}

createRoot(document.getElementById('side')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
