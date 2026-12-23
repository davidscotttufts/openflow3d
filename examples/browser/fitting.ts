// Fitting distributions to an event log (openflow3d/data): an invented
// packing line's log, made here from a seeded generator, read as CSV, cut into
// samples and fitted with every family. The batched choice logs some arrivals
// at the same second, so many gaps are exactly 0: the fit warns about that.
// `npm run demo` builds it into site/fitting.html.
import { Rng, type AnyDist, sample } from '../../src/core/index.js';
import { type AnyFit, durations, fitDistribution, interarrivals, readEventLog } from '../../src/data/index.js';
import { COLOURS, fillTable, legendList, lineChart } from './mini-chart.js';

/** The invented log: arrivals with lognormal gaps (some logged in batches), then gamma packing times. */
function makeLog(n: number, batched: boolean): string {
  const rng = new Rng(11);
  const rows = ['case,activity,timestamp,resource'];
  const start = Date.UTC(2026, 2, 2, 6, 0, 0);
  const at = (s: number) => new Date(start + Math.round(s * 1000)).toISOString().replace('.000Z', 'Z');
  let t = 0;
  let free = 0;
  for (let i = 0; i < n; i++) {
    // A batch: a few totes scanned in the same second.
    if (!(batched && i % 4 !== 0)) t += Math.max(1, Math.round(sample({ lognormal: [40, 30] }, rng)));
    const id = `T${String(i + 1).padStart(5, '0')}`;
    rows.push(`${id},arrive,${at(t)},pack-1`);
    const begin = Math.max(t, free);
    const end = begin + Math.round(sample({ gamma: [4, 7] }, rng) * 10) / 10;
    free = end;
    rows.push(`${id},start packing,${at(begin)},pack-1`, `${id},packed,${at(end)},pack-1`);
  }
  return rows.join('\n');
}

const fmt = (d: AnyDist): string => {
  if (typeof d === 'number') return String(d);
  const [k, v] = Object.entries(d)[0]!;
  if (k === 'empirical') return `empirical (${(v as number[]).length} values)`;
  return `${k} [${(Array.isArray(v) ? v : [v]).map((x: number) => (Math.abs(x) >= 100 ? x.toFixed(0) : x.toPrecision(3))).join(', ')}]`;
};

/** Density of a fitted distribution, estimated from draws (the library's own sampler), on the histogram's bins. */
function densityOf(d: AnyDist, edges: number[]): number[] {
  const rng = new Rng(5);
  const counts = new Array(edges.length - 1).fill(0);
  const N = 20000;
  const w = edges[1]! - edges[0]!;
  for (let i = 0; i < N; i++) {
    const x = sample(d, rng);
    const k = Math.floor((x - edges[0]!) / w);
    if (k >= 0 && k < counts.length) counts[k]++;
  }
  return counts.map((c) => c / N / w);
}

const what = document.getElementById('what') as HTMLSelectElement;
const count = document.getElementById('n') as HTMLSelectElement;

function show(): void {
  const choice = what.value;
  const text = makeLog(Number(count.value), choice === 'gaps-batched');
  document.getElementById('csv')!.textContent = text.split('\n').slice(0, 12).join('\n') + `\n… ${text.split('\n').length - 1} events in all`;
  const events = readEventLog(text);
  const samples = choice === 'pack' ? durations(events, { event: 'start packing' }, { event: 'packed' }) : interarrivals(events, { event: 'arrive' });
  const fit: AnyFit = fitDistribution(samples, { families: 'all' });

  const warn = document.getElementById('warnings')!;
  warn.replaceChildren(
    ...(fit.warnings.length ? fit.warnings : [`${fit.n} samples, mean ${fit.mean.toFixed(1)} s, sd ${fit.sd.toFixed(1)} s. Best fit: ${fmt(fit.dist)}.`]).map((w) => {
      const p = document.createElement('p');
      p.className = fit.warnings.length ? 'warn' : 'ok';
      p.textContent = w;
      return p;
    }),
  );

  fillTable(document.getElementById('fits') as HTMLTableElement, [
    ['Family and parameters', 'AIC', 'KS D', 'p'],
    ...fit.candidates.map((c) => [fmt(c.dist), Number.isFinite(c.aic) ? c.aic.toFixed(1) : '–', c.ks.toFixed(3), c.p < 0.001 ? '< 0.001' : c.p.toFixed(3)]),
  ]);
  document.querySelector('#fits tbody tr')?.classList.add('best');

  // Histogram of the samples (as a density), with the two best fits over it.
  const max = Math.max(...samples);
  const bins = Math.min(40, Math.max(8, Math.round(Math.sqrt(samples.length))));
  const w = max / bins || 1;
  const edges = Array.from({ length: bins + 1 }, (_, i) => i * w);
  const hist = new Array(bins).fill(0);
  for (const s of samples) hist[Math.min(bins - 1, Math.floor(s / w))]++;
  const mid = (i: number) => (edges[i]! + edges[i + 1]!) / 2;
  const steps: [number, number][] = hist.flatMap((c, i) => [[edges[i]!, c / samples.length / w], [edges[i + 1]!, c / samples.length / w]] as [number, number][]);
  const top = fit.candidates.filter((c) => !('empirical' in (c.dist as object))).slice(0, 2);
  const legend = lineChart(
    document.getElementById('hist') as unknown as SVGSVGElement,
    [
      { name: 'samples (histogram)', points: steps, colour: '#9aa3ad' },
      ...top.map((c, k) => ({ name: `${k ? 'second' : 'best'}: ${fmt(c.dist)}`, points: densityOf(c.dist, edges).map((d, i) => [mid(i), d] as [number, number]), colour: COLOURS[k === 0 ? 0 : 1], dashed: k > 0 })),
    ],
    { xLabel: 'seconds', yLabel: 'density' },
  );
  legendList(document.getElementById('legend')!, legend);
}

what.onchange = show;
count.onchange = show;
show();
