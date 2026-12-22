// Stream a pretty-printed OCEL 1.0 file (too big for one string: BPIC19.jsonocel
// is 1.5 GB, over Node's string limit) into an event-log CSV that readEventLog
// reads: case (the event's "cID" value, the purchase-order item in BPIC19),
// activity, timestamp, resource. Also writes a small valid OCEL 1.0 sample of
// the first N events and their objects.
// Usage: node ocel1-to-csv.mjs IN.jsonocel OUT.csv SAMPLE.jsonocel N
import { createReadStream, createWriteStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [src, outCsv, outSample, nArg] = process.argv.slice(2);
const nSample = Number(nArg ?? 20000);
const KV = /^\s*"([^"]+)":\s*(.*?),?\s*$/;
const q = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const out = createWriteStream(outCsv);
out.write('case,activity,timestamp,resource\n');
const sample = [];
const need = new Set();
const objs = {};
let section = null, ev = null, inOmap = false, cur = null, count = 0;
for await (const line of createInterface({ input: createReadStream(src, 'utf8'), crlfDelay: Infinity })) {
  const s = line.trim();
  if (s.startsWith('"ocel:events"')) { section = 'events'; continue; }
  if (s.startsWith('"ocel:objects"')) { section = 'objects'; continue; }
  const m = KV.exec(line);
  const top = m && line.startsWith('    "') && !line.startsWith('     ') && m[2] === '{';
  if (section === 'objects') {
    if (top) cur = m[1];
    else if (m && m[1] === 'ocel:type' && need.has(cur)) objs[cur] = JSON.parse(m[2]);
    continue;
  }
  if (section !== 'events') continue;
  if (inOmap) { if (s.startsWith(']')) inOmap = false; else ev.omap.push(JSON.parse(s.replace(/,$/, ''))); continue; }
  if (top) { ev = { id: m[1], omap: [] }; continue; }
  if (!ev) continue;
  if (m) {
    const [, k, v] = m;
    if (k === 'ocel:timestamp') ev.ts = JSON.parse(v);
    else if (k === 'ocel:activity') ev.act = JSON.parse(v);
    else if (k === 'cID') ev.case = String(JSON.parse(v));
    else if (k === 'resource') ev.res = String(JSON.parse(v));
    else if (k === 'ocel:omap' && !v.startsWith('[]')) inOmap = true;
    continue;
  }
  if ((s === '},' || s === '}') && line.startsWith('    }') && ev.act !== undefined) {
    if (!out.write(`${q(ev.case ?? '')},${q(ev.act)},${q(ev.ts)},${q(ev.res ?? '')}\n`)) await new Promise((r) => out.once('drain', r));
    count++;
    if (sample.length < nSample) { sample.push(ev); for (const o of ev.omap) need.add(o); }
    ev = null;
  }
}
await new Promise((r) => out.end(r));
writeFileSync(outSample, JSON.stringify({
  'ocel:global-log': { 'ocel:version': '1.0', 'ocel:object-types': [...new Set(Object.values(objs))].sort() },
  'ocel:events': Object.fromEntries(sample.map((e) => [e.id, { 'ocel:activity': e.act, 'ocel:timestamp': e.ts, 'ocel:omap': e.omap, 'ocel:vmap': {} }])),
  'ocel:objects': Object.fromEntries(Object.entries(objs).map(([k, v]) => [k, { 'ocel:type': v, 'ocel:ovmap': {} }])),
}));
console.error(`events ${count}, sample ${sample.length}, sample objects ${Object.keys(objs).length}`);
