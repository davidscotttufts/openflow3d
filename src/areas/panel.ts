/**
 * A panel of each area's figures for a page: value, unit, status, age, and a
 * small chart of its history. Plain DOM, so it works with any framework (in
 * React, give it a ref's element).
 */
import type { LiveAreas } from './live.js';

const STATUS_TEXT = { good: 'Good', warning: 'Warning', bad: 'Bad', none: '' } as const;
const STATUS_COLOR = { good: '#1f9e74', warning: '#b7860b', bad: '#d23f3f', none: '#6b7586' } as const;

/** An SVG line of a figure's history (newest right), as markup. */
export function sparkline(points: readonly { t: number; value: number }[], opts: { width?: number; height?: number; color?: string } = {}): string {
  const w = opts.width ?? 80;
  const h = opts.height ?? 20;
  if (points.length < 2) return `<svg width="${w}" height="${h}" aria-hidden="true"></svg>`;
  const t0 = points[0]!.t;
  const t1 = points[points.length - 1]!.t;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of points) {
    lo = Math.min(lo, p.value);
    hi = Math.max(hi, p.value);
  }
  const span = hi - lo || 1;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${(((p.t - t0) / (t1 - t0 || 1)) * (w - 2) + 1).toFixed(1)},${(h - 1 - ((p.value - lo) / span) * (h - 2)).toFixed(1)}`).join('');
  return `<svg width="${w}" height="${h}" aria-hidden="true"><path d="${d}" fill="none" stroke="${opts.color ?? '#2a6fdb'}" stroke-width="1.5"/></svg>`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ageText = (s: number) => (s < 60 ? `${Math.round(s)} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${(s / 3600).toFixed(1)} h ago`);

/** Show the areas' figures in an element, updated as values come. `now` gives the site time for ages (default the latest value's). Returns a function that stops it. */
export function areaPanel(container: HTMLElement, live: LiveAreas, opts: { now?: () => number; digits?: number } = {}): () => void {
  const doc = container.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'of3d-area-panel';
  root.style.cssText = 'font:13px system-ui,sans-serif;display:grid;gap:8px';
  container.append(root);
  const render = () => {
    const now = opts.now?.() ?? live.now;
    root.innerHTML = live.file.list
      .map((a) => {
        const rows = live
          .figures(now)
          .filter((f) => f.area === a.id)
          .map((f) => {
            const v = f.value === undefined ? '–' : `${f.value.toFixed(opts.digits ?? 1)}${f.unit ? ` ${esc(f.unit)}` : ''}`;
            const st = f.stale ? 'Out of date' : STATUS_TEXT[f.status];
            const color = f.stale ? '#6b7586' : STATUS_COLOR[f.status];
            return `<tr data-figure="${esc(f.figure)}"><th scope="row" style="text-align:left;font-weight:500">${esc(f.label)}</th><td>${v}</td><td style="color:${color}">${st}</td><td>${sparkline(live.history(a.id, f.figure), { color })}</td><td style="color:#6b7586">${f.age === undefined ? '' : ageText(f.age)}</td></tr>`;
          })
          .join('');
        return `<section data-area="${esc(a.id)}"><h3 style="margin:0 0 4px;font-size:14px">${esc(a.name ?? a.id)}</h3>${rows ? `<table style="border-collapse:collapse;width:100%"><tbody>${rows}</tbody></table>` : '<p style="margin:0;color:#6b7586">No figures</p>'}</section>`;
      })
      .join('');
  };
  render();
  const off = live.onUpdate(render);
  return () => {
    off();
    root.remove();
  };
}
