// A site kept up by a warehouse event feed: the invented forklift site of
// examples/operations/forklift-dock.json, with four hours of invented events
// from its yard, warehouse and labour systems (examples/live-site, made by
// make-feed.mjs) replayed into a LiveSite. The door board and truck lists show
// the site as the feed tells it, and every half hour of the day the trucks'
// forecast is run again from that state.
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LiveSite, type TrucksForecast, type WmsMap, WmsReplay, parseWmsRecording } from '../../src/operations/index.js';
import { DoorBoard, TruckLists, hourMinute } from '../../src/operations/react/index.js';
import map from '../live-site/forklift-dock-map.json';
import feed from '../live-site/forklift-dock-feed.jsonl';
import scenario from '../operations/forklift-dock.json';
import operations from '../operations/forklift-dock-operations.json';

const records = parseWmsRecording(feed);
const END = 14400;
const SPEEDS = [60, 240, 960];
const make = () => {
  const live = new LiveSite(scenario, operations, { map: map as WmsMap });
  return { live, replay: new WmsReplay(live, records) };
};

function App() {
  const [{ live, replay }, setSite] = useState(make);
  const [, setNow] = useState(0);
  const [speed, setSpeed] = useState(240);
  const [playing, setPlaying] = useState(true);
  const [forecast, setForecast] = useState<TrucksForecast | null>(null);

  // The site's clock runs at `speed` times real time; the replay feeds what came by then.
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      const t = Math.min(END, live.now + speed / 5);
      replay.to(t);
      setNow(t);
      if (t >= END) setPlaying(false);
    }, 200);
    return () => clearInterval(id);
  }, [playing, speed, live, replay]);

  // Every half hour of the day, the forecast again from the site as it is (a few runs, on this page).
  const half = Math.floor(live.now / 1800);
  useEffect(() => {
    if (half === 0) return;
    const id = setTimeout(() => setForecast(live.forecastTrucks({ seeds: [1, 2, 3] })), 0);
    return () => clearTimeout(id);
  }, [half, live]);

  const s = live.stats;
  const shown = live.snapshot();
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <b style={{ font: '600 16px ui-monospace, monospace' }}>{hourMinute(live.now)}</b>
        <button type="button" onClick={() => setPlaying(!playing)}>
          {playing ? 'Pause' : 'Play'}
        </button>
        {SPEEDS.map((x) => (
          <button key={x} type="button" aria-pressed={speed === x} onClick={() => setSpeed(x)}>
            {x}×
          </button>
        ))}
        <button type="button" onClick={() => (setSite(make()), setForecast(null), setNow(0), setPlaying(true))}>
          From the start
        </button>
        <span>
          Events: {s.applied} applied, {s.duplicate} duplicate, {s.late} late, {s.invalid} malformed, {s.unknown} unknown, {s.conflict} impossible. Tasks under way: {shown.tasks.length}; pallets put away: {Object.values(shown.stock).reduce((n, x) => n + (x['PALLET-IN'] ?? 0), 0)}.
        </span>
      </div>
      <p style={{ margin: 0, color: '#5b6673' }}>
        An invented site and invented systems: the door board and the truck lists show what the replayed feed says has happened.{' '}
        {forecast ? `The chance of leaving late is from a forecast run at ${hourMinute(forecast.now)}, from the site as it was then.` : 'The first forecast runs at 0:30.'}
      </p>
      <DoorBoard site={() => live.site} />
      <TruckLists site={() => live.site} forecast={forecast?.trucks} />
      {live.problems.length ? (
        <section aria-label="Events refused">
          <b>Events refused</b>
          <ul style={{ margin: 0 }}>
            {live.problems.map((p, i) => (
              <li key={i}>
                {hourMinute(p.t)}: {p.result}, {p.reason}
                {p.source ? ` (${p.source} ${p.seq ?? ''})` : ''}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
