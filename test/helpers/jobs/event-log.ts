// A 500 000-row event log read back, for test/grade-data.test.ts to run in a child process
// (test/helpers/child.ts): building and parsing it is seconds of solid work under load.
import { readEventLog } from '../../../src/data/index.js';

export function read500k() {
  const lines = ['case,activity,timestamp,resource'];
  for (let i = 0; i < 500_000; i++) lines.push(`${i},arrive,${new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString()},in`);
  const ev = readEventLog(lines.join('\n'));
  return { length: ev.length, first: ev[0]!.t, last: ev[499_999]!.t };
}

/** 300 000 OCEL events read back: their count. */
export function readOcel300k() {
  const events = Array.from({ length: 300_000 }, (_, i) => ({ id: `e${i}`, type: 'a', time: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), attributes: [], relationships: [{ objectId: `load-${i}`, qualifier: 'load' }] }));
  return readEventLog(JSON.stringify({ objectTypes: [], eventTypes: [], objects: [], events })).length;
}
