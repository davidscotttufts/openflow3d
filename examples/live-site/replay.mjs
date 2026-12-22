// Replays the example warehouse event feed into a LiveSite and prints, every
// hour of the day, the doors and trucks as the feed tells them, then a
// forecast of the trucks still to leave from the site as it is at 2:00.
// An invented site and invented systems (see make-feed.mjs).
//
//   npm run build && node examples/live-site/replay.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiveSite, WmsReplay, parseWmsRecording } from '../../dist/operations/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const json = (f) => JSON.parse(readFileSync(join(here, f), 'utf8'));
const live = new LiveSite(json('../operations/forklift-dock.json'), json('../operations/forklift-dock-operations.json'), { map: json('forklift-dock-map.json') });
const replay = new WmsReplay(live, parseWmsRecording(readFileSync(join(here, 'forklift-dock-feed.jsonl'), 'utf8')));
const clock = (t) => `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}`;

for (let t = 3600; t <= 14400; t += 3600) {
  replay.to(t);
  const s = live.snapshot();
  console.log(`\n${clock(t)}`);
  for (const d of s.doors) console.log(`  ${d.id}: ${d.status}${d.truck ? ` ${d.truck}` : ''}${d.total ? `, ${d.done} of ${d.total} pallets` : ''}`);
  const by = {};
  for (const x of s.trucks) by[x.status] = [...(by[x.status] ?? []), x.id];
  console.log(`  trucks: ${Object.entries(by).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ')}`);
  console.log(`  tasks under way ${s.tasks.length}, finished ${s.finished}; pallets put away ${(s.stock.reserve?.['PALLET-IN'] ?? 0) + (s.stock.overflow?.['PALLET-IN'] ?? 0)}`);
  if (t === 7200) {
    const f = live.forecastTrucks({ seeds: [1, 2, 3, 4, 5, 6, 7, 8] });
    console.log('  forecast from now:');
    for (const x of f.trucks.filter((x) => x.now !== 'left' && x.now !== 'missing'))
      console.log(`    ${x.id} (${x.now}): leaves about ${x.leaves.middle === undefined ? 'after the runs end' : clock(x.leaves.middle)}, ${Math.round((x.late?.share ?? 0) * 100)}% chance of leaving late`);
  }
}
console.log('\nevents:', live.stats);
for (const p of live.problems) console.log(`  ${clock(p.t)} ${p.result}: ${p.reason}`);
