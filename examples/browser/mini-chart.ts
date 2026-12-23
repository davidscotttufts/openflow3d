// Small SVG charts for the example pages (no library): lines over a shared x,
// an optional band between two lines, and dashed reference lines. Each chart
// has a <desc> and a table for screen readers is up to the page.
const NS = 'http://www.w3.org/2000/svg';

export const COLOURS = ['#1f6feb', '#d1242f', '#1a7f37', '#9a6700', '#8250df', '#0a7480', '#bf3989', '#57606a'];

export interface Series {
  name: string;
  points: readonly (readonly [number, number])[];
  colour?: string;
  dashed?: boolean;
  /** Draw dots at the points; hollow ones where `hollow(i)` is true. */
  dots?: boolean | ((i: number) => 'full' | 'hollow');
  /** A tooltip for each point. */
  title?: (i: number) => string;
}

export interface ChartOptions {
  xLabel: string;
  yLabel: string;
  /** A shaded band: low and high y for each x. */
  band?: { points: readonly (readonly [number, number, number])[]; colour?: string; name: string };
  /** Lowest y shown. Default 0. */
  yMin?: number;
  /** Format an x tick. */
  xTick?: (x: number) => string;
  width?: number;
  height?: number;
}

function el(parent: Element, tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  parent.appendChild(e);
  return e;
}

const tick = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : Math.abs(v) >= 1 ? v.toFixed(2) : String(Number(v.toPrecision(2))));

/** Draw lines (and a band) into `svg`, replacing what was there. Returns the legend items. */
export function lineChart(svg: SVGSVGElement, series: readonly Series[], o: ChartOptions): { name: string; colour: string }[] {
  const W = o.width ?? 520;
  const H = o.height ?? 280;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  for (const n of [...svg.childNodes]) if ((n as Element).tagName !== 'desc' && (n as Element).tagName !== 'title') n.remove();
  const xs = [...series.flatMap((s) => s.points.map((p) => p[0])), ...(o.band?.points.map((p) => p[0]) ?? [])];
  const ys = [...series.flatMap((s) => s.points.map((p) => p[1])), ...(o.band?.points.flatMap((p) => [p[1], p[2]]) ?? [])];
  if (!xs.length) return [];
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs) === x0 ? x0 + 1 : Math.max(...xs);
  const y0 = o.yMin ?? Math.min(0, ...ys);
  const y1 = Math.max(...ys) * 1.08 || 1;
  const L = 56;
  const R = W - 14;
  const T = 14;
  const B = H - 40;
  const X = (x: number) => L + ((x - x0) / (x1 - x0)) * (R - L);
  const Y = (y: number) => B - ((y - y0) / (y1 - y0)) * (B - T);
  el(svg, 'line', { x1: L, y1: B, x2: R, y2: B, stroke: '#888' });
  el(svg, 'line', { x1: L, y1: T, x2: L, y2: B, stroke: '#888' });
  for (let i = 0; i <= 4; i++) {
    const xv = x0 + ((x1 - x0) * i) / 4;
    const yv = y0 + ((y1 - y0) * i) / 4;
    el(svg, 'text', { x: X(xv), y: B + 14, 'text-anchor': 'middle' }, o.xTick ? o.xTick(xv) : tick(xv));
    el(svg, 'text', { x: L - 6, y: Y(yv) + 4, 'text-anchor': 'end' }, tick(yv));
    if (i) el(svg, 'line', { x1: L, y1: Y(yv), x2: R, y2: Y(yv), stroke: '#e6e9ed' });
  }
  el(svg, 'text', { x: (L + R) / 2, y: H - 6, 'text-anchor': 'middle' }, o.xLabel);
  el(svg, 'text', { x: 12, y: (T + B) / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${(T + B) / 2})` }, o.yLabel);
  const legend: { name: string; colour: string }[] = [];
  if (o.band?.points.length) {
    const b = o.band.points;
    const colour = o.band.colour ?? '#1f6feb';
    const d = [...b.map((p) => `${X(p[0])},${Y(p[2])}`), ...[...b].reverse().map((p) => `${X(p[0])},${Y(p[1])}`)].join(' ');
    el(svg, 'polygon', { points: d, fill: colour, 'fill-opacity': 0.15, stroke: 'none' });
    legend.push({ name: o.band.name, colour: `${colour}40` });
  }
  series.forEach((s, k) => {
    const colour = s.colour ?? COLOURS[k % COLOURS.length]!;
    el(svg, 'polyline', { points: s.points.map((p) => `${X(p[0])},${Y(p[1])}`).join(' '), fill: 'none', stroke: colour, 'stroke-width': 2, ...(s.dashed && { 'stroke-dasharray': '5 4' }) });
    if (s.dots)
      s.points.forEach((p, i) => {
        const hollow = typeof s.dots === 'function' && s.dots(i) === 'hollow';
        const c = el(svg, 'circle', { cx: X(p[0]), cy: Y(p[1]), r: hollow ? 3 : 4, fill: hollow ? '#fff' : colour, stroke: colour, 'stroke-width': 1.5 });
        if (s.title) el(c, 'title', {}, s.title(i));
      });
    legend.push({ name: s.name, colour });
  });
  return legend;
}

/** A legend list for `lineChart`'s items. */
export function legendList(ul: HTMLElement, items: readonly { name: string; colour: string }[]): void {
  ul.replaceChildren(
    ...items.map((it) => {
      const li = document.createElement('li');
      const sw = document.createElement('span');
      sw.style.background = it.colour;
      li.append(sw, it.name);
      return li;
    }),
  );
}

/** A table from rows of cells (strings); the first row is the header. */
export function fillTable(table: HTMLTableElement, rows: readonly (readonly (string | number)[])[]): void {
  const [head, ...body] = rows;
  const thead = document.createElement('thead');
  const tr = document.createElement('tr');
  for (const h of head ?? []) {
    const th = document.createElement('th');
    th.textContent = String(h);
    tr.append(th);
  }
  thead.append(tr);
  const tbody = document.createElement('tbody');
  for (const r of body) {
    const row = document.createElement('tr');
    for (const c of r) {
      const td = document.createElement('td');
      td.textContent = String(c);
      row.append(td);
    }
    tbody.append(row);
  }
  table.replaceChildren(thead, tbody);
}

/** Let the page draw before the next long step. */
export const yieldToPage = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
